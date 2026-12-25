"""Grades the saved runs against checklist.json and holdout.json.

    python3 skills/evals/grade.py OUTPUT_DIR --claude PATH --grader opus --budget 4
    python3 skills/evals/grade.py OUTPUT_DIR --summary
    python3 skills/evals/grade.py OUTPUT_DIR --save skills/evals/results/tasks.json

The grader is not told which runs had the Skill: it sees the report, the final message and
the commands, with any mention of the Skill removed. Finished grades are skipped. Grading
makes paid calls with your Claude sign-in; --summary and --save do not.
"""

import argparse
import json
import re
import subprocess
import sys
import tempfile
import threading
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from run_tasks import ISOLATED, MODELS, SKILL

HERE = Path(__file__).resolve().parent
TASKS, ITEMS = {}, []
for name in ("checklist.json", "holdout.json"):
    checklist = json.loads((HERE / name).read_text())
    TASKS.update(checklist["tasks"])
    ITEMS.extend(checklist["items"])
CALL_LIMIT_USD = 0.15
PARALLEL = 8
SYSTEM = (
    "You grade evaluation reports against a fixed checklist. Judge only what the report, final message "
    "and commands actually contain. Be strict: partial credit is a fail. "
    "Reply with one JSON object and nothing else."
)


def items_for(task):
    return [item for item in ITEMS if task in item["tasks"]]


def hide_condition(text):
    text = re.sub(r"[^\s\"'`]*\.claude/skills[^\s\"'`]*/", "", text)
    text = re.sub(r"evaluating-llm-classifiers", "", text)
    return re.sub(r"\b[Ss]kills?\b", "guide", text)


def packet(folder, summary):
    task = TASKS[summary["task"]]
    report = folder / "files" / "report.md"
    parts = [
        "The person asked:\n" + task["prompt"],
        "Facts you can rely on (the person being graded did not see these):\n" + task["answer_key"],
        "Checklist:\n" + "\n".join(f"- {item['id']}: {item['pass']}" for item in items_for(summary["task"])),
        "<report>\n"
        + (report.read_text() if report.exists() else "(no report.md was written)")
        + "\n</report>",
        "<final_message>\n" + summary["answer"] + "\n</final_message>",
        "<commands>\n" + "\n---\n".join(command[:1500] for command in summary["commands"]) + "\n</commands>",
        'Reply as {"item_id": {"evidence": "short quote or reason", "pass": true or false}, ...} '
        "with every checklist id.",
    ]
    return hide_condition("\n\n".join(parts))


def grade(folder, claude, grader):
    summary = json.loads((folder / "summary.json").read_text())
    wanted = {item["id"] for item in items_for(summary["task"])}
    with tempfile.TemporaryDirectory() as empty:
        finished = subprocess.run(
            [
                claude,
                "-p",
                "--model",
                MODELS[grader],
                "--output-format",
                "json",
                "--system-prompt",
                SYSTEM,
                "--tools",
                "",
                *ISOLATED,
                "--max-budget-usd",
                str(CALL_LIMIT_USD),
            ],
            cwd=empty,
            input=packet(folder, summary),
            capture_output=True,
            text=True,
        )
    try:
        reply = json.loads(finished.stdout)
        if isinstance(reply, list):
            reply = next(event for event in reply if event.get("type") == "result")
        text = reply["result"]
        grades = json.loads(text[text.index("{") : text.rindex("}") + 1])
    except (ValueError, KeyError, StopIteration) as error:
        return {"error": f"{folder.name}: unreadable reply ({error}) {finished.stdout[:200]}", "cost_usd": 0}
    if set(grades) != wanted or not all(isinstance(entry.get("pass"), bool) for entry in grades.values()):
        return {"error": f"{folder.name}: wrong checklist ids", "cost_usd": reply["total_cost_usd"]}
    result = {"grades": grades, "cost_usd": reply["total_cost_usd"]}
    (folder / f"grade-{grader}.json").write_text(json.dumps(result, indent=1))
    return result


def rows(output, grader):
    """One row per run and checklist item."""
    for path in sorted(output.glob(f"*/grade-{grader}.json")):
        summary = json.loads((path.parent / "summary.json").read_text())
        for item, entry in json.loads(path.read_text())["grades"].items():
            yield dict(
                run=summary["name"],
                task=summary["task"],
                model=summary["model"],
                skill=summary["skill"],
                item=item,
                **entry,
            )


def print_summary(output, grader):
    data = list(rows(output, grader))
    for title, key in (("Model", "model"), ("Task", "task"), ("Checklist item", "item")):
        counts = defaultdict(lambda: {False: [], True: []})
        for row in data:
            counts[row[key]][row["skill"]].append(row["pass"])
            if key == "model":
                counts["all"][row["skill"]].append(row["pass"])
        print(f"\n| {title} | Without | With |\n| --- | --- | --- |")
        for name, sides in counts.items():
            print(
                f"| {name} | "
                + " | ".join(f"{sum(sides[side])}/{len(sides[side])}" for side in (False, True))
                + " |"
            )
    other = {
        (row["run"], row["item"]): row["pass"]
        for name in MODELS
        if name != grader
        for row in rows(output, name)
    }
    both = [(row, other[row["run"], row["item"]]) for row in data if (row["run"], row["item"]) in other]
    if both:
        differ = [
            f"{row['run']}: {row['item']} ({grader} {'pass' if row['pass'] else 'fail'})"
            for row, second in both
            if row["pass"] != second
        ]
        print(f"\nGraders agree on {len(both) - len(differ)} of {len(both)}. Differences:")
        print("\n".join(f"- {line}" for line in differ))


def save(output, target):
    """Write one compact record per session, without transcripts."""
    records = []
    for path in sorted(output.glob("*/summary.json")):
        summary = json.loads(path.read_text())
        record = {key: summary[key] for key in ("name", "kind", "model", "skill", "duration_ms")}
        record["cost_usd"] = round(summary["cost_usd"], 4)
        record["skill_loaded"] = SKILL.name in summary["skills_loaded"]
        for grader in MODELS:
            grades = path.parent / f"grade-{grader}.json"
            if grades.exists():
                record[f"{grader}_grades"] = {
                    item: entry["pass"] for item, entry in json.loads(grades.read_text())["grades"].items()
                }
        records.append(record)
    target.write_text(json.dumps(records, indent=1) + "\n")
    print(f"saved {len(records)} sessions to {target}")


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("output", type=Path)
    parser.add_argument("--claude", default="claude")
    parser.add_argument("--grader", choices=list(MODELS), default="opus")
    parser.add_argument("--budget", type=float, default=0)
    parser.add_argument("--summary", action="store_true", help="print results without making calls")
    parser.add_argument(
        "--save", type=Path, metavar="FILE", help="write compact results to FILE without making calls"
    )
    args = parser.parse_args()
    if args.save:
        return save(args.output, args.save)
    if args.summary:
        return print_summary(args.output, args.grader)
    folders = [
        path.parent
        for path in sorted(args.output.glob("*/summary.json"))
        if json.loads(path.read_text())["kind"] == "task"
    ]
    waiting = [folder for folder in folders if not (folder / f"grade-{args.grader}.json").exists()]
    lock, state = threading.Lock(), {"spent": 0.0, "running": 0}

    def guarded(folder):
        with lock:
            if state["spent"] + (state["running"] + 1) * CALL_LIMIT_USD > args.budget:
                return f"{folder.name}: not graded, budget reached"
            state["running"] += 1
        result = grade(folder, args.claude, args.grader)
        with lock:
            state["running"] -= 1
            state["spent"] += result["cost_usd"]
        return result.get("error")

    with ThreadPoolExecutor(PARALLEL) as pool:
        problems = [problem for problem in pool.map(guarded, waiting) if problem]
    print(f"graded {len(waiting) - len(problems)} of {len(waiting)} for ${state['spent']:.2f}")
    if problems:
        sys.exit("\n".join(problems))


if __name__ == "__main__":
    main()
