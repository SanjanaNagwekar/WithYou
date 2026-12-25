"""Runs the test tasks and loading prompts in isolated Claude Code sessions.

    python3 skills/evals/run_tasks.py OUTPUT_DIR --claude PATH --budget 20            # everything
    python3 skills/evals/run_tasks.py OUTPUT_DIR --claude PATH --only tasks --reps 1

Each session gets a fresh folder outside this repository, no user settings, memory or MCP
servers, and an environment without API keys. The with-Skill runs differ in one way: the
Skill is copied into the folder's .claude/skills. Paid: this uses your Claude sign-in.
Finished runs are skipped, so an interrupted run can be continued.
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from build_tasks import TASKS

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent / "evaluating-llm-classifiers"
MODELS = {"haiku": "claude-haiku-5-5", "sonnet": "claude-sonnet-5-6", "opus": "claude-opus-5-6"}
# Stops one runaway session. A normal one costs well under this.
SESSION_LIMIT_USD = {"task": 1.2, "loading": 0.3}
PARALLEL = 6
TOOLS = "Bash,Read,Write,Edit,Glob,Grep,Skill"
COMMANDS = "python3 ls cat head tail wc find grep sort diff echo mkdir cp".split()
ALLOWED = ",".join([f"Bash({command} *)" for command in COMMANDS] + ["Read,Write,Edit,Glob,Grep,Skill"])
# Keeps personal settings, memory and MCP servers out of every session.
ISOLATED = ["--setting-sources", "project", "--strict-mcp-config", "--no-session-persistence"]


class Budget:
    """Spending limit shared by the sessions that run in parallel."""

    def __init__(self, total, spent=0.0):
        self.total, self.spent, self.reserved, self.stopped = total, spent, 0.0, None
        self.changed = threading.Condition()

    def reserve(self, amount):
        """Set aside the most a session can cost. Returns False once no more may start."""
        with self.changed:
            # Every running session could still use its whole limit, so wait until there is room.
            while self.reserved and self.spent + self.reserved + amount > self.total:
                self.changed.wait()
            if not self.stopped and self.spent + amount > self.total:
                self.stopped = "the next session could go over budget"
            if self.stopped:
                return False
            self.reserved += amount
            return True

    def settle(self, amount, cost):
        with self.changed:
            self.reserved -= amount
            self.spent += cost
            self.changed.notify_all()

    def stop(self, reason):
        with self.changed:
            self.stopped = self.stopped or reason


def plan(reps, only):
    prompts = json.loads((HERE / "loading_prompts.json").read_text())
    for group, checklist in (("tasks", "checklist.json"), ("holdout", "holdout.json")):
        if only not in ("all", group):
            continue
        for rep in range(1, reps + 1):
            for task, details in json.loads((HERE / checklist).read_text())["tasks"].items():
                for model in MODELS:
                    for skill in (False, True):
                        name = f"{task}-{model}-{'with' if skill else 'without'}-{rep}"
                        yield {
                            "name": name,
                            "kind": "task",
                            "task": task,
                            "model": model,
                            "skill": skill,
                            "rep": rep,
                            "prompt": details["prompt"],
                        }
    if only in ("all", "loading"):
        for group in ("should_load", "should_not_load"):
            for number, prompt in enumerate(prompts[group], 1):
                for model in MODELS:
                    yield {
                        "name": f"{group}-{number}-{model}",
                        "kind": "loading",
                        "group": group,
                        "model": model,
                        "skill": True,
                        "prompt": prompt,
                    }


def run(session, claude, output):
    """Run one session and save its transcript, files and a short summary."""
    saved = output / session["name"]
    summary_file = saved / "summary.json"
    if summary_file.exists():
        return json.loads(summary_file.read_text())
    if saved.exists():
        shutil.rmtree(saved)
    saved.mkdir(parents=True)
    # A neutral folder name, so a session cannot tell which condition it is in.
    with tempfile.TemporaryDirectory(prefix="work-") as folder:
        folder = Path(folder).resolve()
        if session["kind"] == "task":
            TASKS[session["task"]](folder)
        if session["skill"]:
            shutil.copytree(
                SKILL,
                folder / ".claude" / "skills" / SKILL.name,
                ignore=shutil.ignore_patterns("__pycache__"),
            )
        environment = {
            key: value for key, value in os.environ.items() if not key.endswith(("_API_KEY", "_AUTH_TOKEN"))
        }
        finished = subprocess.run(
            [
                claude,
                "-p",
                session["prompt"],
                "--model",
                MODELS[session["model"]],
                "--output-format",
                "stream-json",
                "--verbose",
                *ISOLATED,
                "--tools",
                TOOLS,
                "--allowedTools",
                ALLOWED,
                "--permission-mode",
                "acceptEdits",
                "--max-budget-usd",
                str(SESSION_LIMIT_USD[session["kind"]]),
            ],
            cwd=folder,
            env=environment,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
        )
        (saved / "transcript.jsonl").write_text(finished.stdout)
        shutil.copytree(folder, saved / "files", ignore=shutil.ignore_patterns(".claude", "__pycache__"))
    summary = dict(session, **summarise(finished.stdout), exit_code=finished.returncode)
    if summary["error"]:
        summary["stderr"] = finished.stderr[-500:]
    else:
        summary_file.write_text(json.dumps(summary, indent=1))
    return summary


def summarise(transcript):
    found = {
        "error": "no result",
        "cost_usd": 0.0,
        "answer": "",
        "skills_loaded": [],
        "commands": [],
        "denied": 0,
        "listed": None,
        "duration_ms": None,
    }
    for line in transcript.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get("type") == "system" and event.get("subtype") == "init":
            found["listed"] = SKILL.name in event.get("skills", [])
        elif event.get("type") == "assistant":
            for block in event["message"]["content"]:
                if block.get("type") == "tool_use" and block["name"] == "Skill":
                    found["skills_loaded"].append(block["input"].get("skill"))
                elif block.get("type") == "tool_use" and block["name"] == "Bash":
                    found["commands"].append(block["input"].get("command", ""))
        elif event.get("type") == "result":
            found.update(
                error=event.get("result") if event.get("is_error") else None,
                answer=event.get("result") or "",
                cost_usd=event.get("total_cost_usd", 0.0),
                turns=event.get("num_turns"),
                duration_ms=event.get("duration_ms"),
                denied=len(event.get("permission_denials") or []),
            )
    return found


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("output", type=Path)
    parser.add_argument("--claude", default="claude", help="path to the Claude Code program")
    parser.add_argument(
        "--budget", type=float, required=True, help="stop starting sessions once this many dollars are spent"
    )
    parser.add_argument("--reps", type=int, default=2)
    parser.add_argument("--only", choices=["all", "tasks", "holdout", "loading"], default="all")
    parser.add_argument("--match", default="", help="only run sessions whose name contains this text")
    parser.add_argument("--dry-run", action="store_true", help="list the sessions without running them")
    args = parser.parse_args()
    sessions = [session for session in plan(args.reps, args.only) if args.match in session["name"]]
    if args.dry_run:
        print("\n".join(session["name"] for session in sessions))
        print(f"{len(sessions)} sessions")
        return
    # Counts everything already saved in OUTPUT_DIR, so the budget covers continued runs too.
    spent = sum(json.loads(path.read_text())["cost_usd"] for path in args.output.glob("*/summary.json"))
    budget = Budget(args.budget, spent)

    def finished(session):
        return (args.output / session["name"] / "summary.json").exists()

    def run_within_budget(session):
        limit = SESSION_LIMIT_USD[session["kind"]]
        if not budget.reserve(limit):
            return
        cost = 0.0
        try:
            result = run(session, args.claude, args.output)
            cost = result["cost_usd"]
            if result["error"]:
                budget.stop(f"{result['name']} failed: {result['error']}")
        except OSError as error:
            budget.stop(f"{session['name']} could not run: {error}")
            return
        finally:
            budget.settle(limit, cost)
        loaded = "loaded" if SKILL.name in result["skills_loaded"] else "-"
        print(
            f"{result['name']:<28} ${cost:.3f} {result['duration_ms'] or 0:>7} ms  "
            f"skill {loaded}  denied {result['denied']}  {result['error'] or 'ok'}",
            flush=True,
        )

    with ThreadPoolExecutor(PARALLEL) as pool:
        list(pool.map(run_within_budget, [session for session in sessions if not finished(session)]))
    left = sum(not finished(session) for session in sessions)
    print(f"${budget.spent:.2f} spent in total, {left} sessions left")
    if left:
        sys.exit(f"Stopped: {budget.stopped}")


if __name__ == "__main__":
    main()
