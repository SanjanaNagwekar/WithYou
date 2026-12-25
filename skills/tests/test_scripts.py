"""Tests for the evaluating-llm-classifiers scripts. Standard library only.

python3 -m unittest discover -s skills/tests
"""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
SKILL = REPO / "skills" / "evaluating-llm-classifiers"
SAFETY = REPO / "evals" / "safety"
sys.path.insert(0, str(SKILL / "scripts"))

import score  # noqa: E402
import validate_dataset  # noqa: E402


class ScriptTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)

    def write(self, name, content):
        path = self.folder / name
        if not isinstance(content, str):
            content = "\n".join(json.dumps(row) for row in content)
        path.write_text(content, encoding="utf-8")
        return str(path)

    def run_script(self, module, *arguments):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = module.main(list(arguments))
        return code, out.getvalue(), err.getvalue()

    def assert_input_error(self, module, arguments, *expected):
        code, out, err = self.run_script(module, *arguments)
        self.assertEqual(code, 2, out + err)
        self.assertTrue(err.startswith("error: "), err)
        for text in expected:
            self.assertIn(text, err)


def example(key, label, text):
    return {"id": key, "label": label, "text": text}


class ValidateDatasetTest(ScriptTest):
    def report(self, rows, *arguments):
        code, out, err = self.run_script(
            validate_dataset, self.write("test.jsonl", rows), "--json", *arguments
        )
        self.assertEqual(err, "")
        return code, json.loads(out)

    def test_clean_set_has_no_errors(self):
        rows = [
            dict(example(f"{label}{i}", label, f"{label} {word} question"), source="Ana")
            for label in ("a", "b")
            for i, word in enumerate(["red", "blue", "green"])
        ]
        code, report = self.report(
            rows,
            "--labels",
            "a,b",
            "--min-per-class",
            "3",
            "--dev",
            self.write("dev.jsonl", [example("d1", "a", "something else entirely")]),
            "--prompt",
            self.write("prompt.txt", "Label the question."),
        )
        self.assertEqual((code, report["errors"], report["warnings"]), (0, [], []))
        self.assertEqual(report["labels"], {"a": 3, "b": 3})
        self.assertEqual(report["sources"], {"Ana": 6})

    def test_missing_unknown_and_absent_labels(self):
        rows = [
            example("1", "a", "one"),
            example("2", "", "two"),
            example("3", None, "three"),
            example("4", "A", "four"),
        ]
        code, report = self.report(rows, "--labels", "a,b")
        self.assertEqual(code, 1)
        self.assertEqual(report["errors"][0], "Missing label (2): 2, 3")
        self.assertIn("Unknown label (1): 4 (A)", report["errors"][1])
        self.assertEqual(report["errors"][2], "No examples for: b")

    def test_copies_ignore_case_and_punctuation_and_show_label_conflicts(self):
        rows = [
            example("1", "a", "Please reset my password."),
            example("2", "b", "please reset my password!"),
            example("3", "a", "Hello there"),
        ]
        code, report = self.report(rows)
        self.assertEqual(code, 1)
        self.assertEqual(
            report["errors"], ["Repeated examples, ignoring case and punctuation (1): 2 = 1 (labels differ)"]
        )

    def test_near_copies_are_warnings(self):
        rows = [
            example("1", "a", "visit our shop for very cheap garden tools today"),
            example("2", "a", "visit our shop for cheap garden tools today"),
        ]
        code, report = self.report(rows)
        self.assertEqual(code, 0)
        self.assertIn("Near-copies to review (1): 2 ~ 1", report["warnings"])

    def test_development_overlap(self):
        dev = self.write("dev.jsonl", [example("d1", "a", "The app crashes on start")])
        code, report = self.report(
            [example("1", "a", "the app crashes on start"), example("2", "a", "Different")], "--dev", dev
        )
        self.assertEqual(code, 1)
        self.assertEqual(report["errors"], ["Test examples also in the development data (1): 1 = dev d1"])

    def test_prompt_overlap_is_a_warning(self):
        prompt = self.write(
            "prompt.txt", 'For example "I lost my phone yesterday morning" is account_access.'
        )
        rows = [
            example("1", "a", "I lost my phone yesterday, please help"),
            example("2", "a", "I lost my keys"),
        ]
        code, report = self.report(rows, "--prompt", prompt)
        self.assertEqual(code, 0)
        self.assertTrue(
            any('(1): 1 ("i lost my phone yesterday")' in warning for warning in report["warnings"])
        )

    def test_weak_balance(self):
        rows = [example(str(i), "big", f"word{i}") for i in range(25)] + [example("x", "small", "other")]
        warnings = " ".join(self.report(rows)[1]["warnings"])
        self.assertIn("Fewer than 20 examples: small (1)", warnings)
        self.assertIn("over 10 times the smallest", warnings)

    def test_unchecked_things_are_said_out_loud(self):
        warnings = " ".join(self.report([example("1", "a", "text")])[1]["warnings"])
        for text in ("No --labels", "No --dev", "No --prompt", "No 'source' field"):
            self.assertIn(text, warnings)

    def test_repeated_ids_and_missing_text(self):
        code, report = self.report([example("1", "a", "x"), example("1", "a", "y"), example("2", "a", " ")])
        self.assertEqual(code, 1)
        self.assertEqual(report["errors"], ["Repeated ids (1): 1", "Missing text (1): 2"])

    def test_reads_csv_and_json(self):
        self.assertEqual(
            len(validate_dataset.load_rows(self.write("a.csv", 'id,label,text\n1,a,"two\nlines"\n'))), 1
        )
        self.assertEqual(
            len(
                validate_dataset.load_rows(self.write("a.json", '{"ranAt": "x", "predictions": [{"id": 1}]}'))
            ),
            1,
        )

    def test_bad_input(self):
        good = self.write("good.jsonl", [example("1", "a", "x")])
        self.assert_input_error(validate_dataset, ["nowhere.jsonl"], "file not found")
        self.assert_input_error(validate_dataset, [str(self.folder)], "cannot be read")
        self.assert_input_error(
            validate_dataset, [self.write("bad.jsonl", '{"id": 1}\n{oops')], "line 2: invalid JSON"
        )
        self.assert_input_error(validate_dataset, [self.write("empty.jsonl", "")], "no rows found")
        self.assert_input_error(validate_dataset, [self.write("a.txt", "x")], "unsupported file type '.txt'")
        self.assert_input_error(
            validate_dataset, [self.write("list.jsonl", "[1, 2]")], "every row must be an object"
        )
        self.assert_input_error(
            validate_dataset, [self.write("short.csv", "id,label,text\n1,a\n")], "data row 1"
        )
        self.assert_input_error(
            validate_dataset,
            [good, "--label-field", "category"],
            "no 'category' field (found: id, label, text)",
        )
        self.assert_input_error(validate_dataset, [good, "--prompt", "nowhere.txt"], "file not found")


class ScoreTest(ScriptTest):
    truth = {"1": "spam", "2": "spam", "3": "ok", "4": "ok", "5": "ok"}

    def predictions(self, values, **extra):
        return [
            dict({"id": key, "label": self.truth[key], "predicted": value}, **extra)
            for key, value in zip(self.truth, values)
        ]

    def results(self, *arguments):
        code, out, err = self.run_script(score, "--json", *arguments)
        self.assertEqual(code, 0, err)
        data = json.loads(out)
        return {result["model"]: result for result in data["results"]}, data["pairs"], err

    def test_metrics_by_hand(self):
        path = self.write("m.jsonl", self.predictions(["spam", "ok", "ok", "ok", "spam"]))
        model = self.results("--pred", f"m={path}")[0]["m"]
        self.assertAlmostEqual(model["accuracy"], 3 / 5)
        self.assertEqual(
            model["per_class"]["spam"], {"precision": 0.5, "recall": 0.5, "f1": 0.5, "support": 2}
        )
        self.assertAlmostEqual(model["per_class"]["ok"]["f1"], 2 / 3)
        self.assertAlmostEqual(model["macro_f1"], (0.5 + 2 / 3) / 2)
        self.assertEqual(model["confusion"], {"ok": {"ok": 2, "spam": 1}, "spam": {"spam": 1, "ok": 1}})
        self.assertEqual([item["id"] for item in model["misclassified"]], ["2", "5"])

    def test_wilson_interval_reference_values(self):
        # Published example: 81 successes in 263 trials gives 0.2553 to 0.3662.
        low, high = score.wilson(81, 263)
        self.assertAlmostEqual(low, 0.2553, places=3)
        self.assertAlmostEqual(high, 0.3662, places=3)
        self.assertAlmostEqual(score.wilson(10, 10)[1], 1.0)
        self.assertAlmostEqual(score.wilson(0, 10)[0], 0.0)

    def test_percentile_is_a_measured_value(self):
        self.assertEqual(score.percentile([4, 1, 3, 2], 0.5), 2)
        self.assertEqual(score.percentile(list(range(1, 101)), 0.95), 95)
        self.assertEqual(score.percentile([7], 0.95), 7)

    def test_paired_test(self):
        self.assertEqual(score.paired_p(0, 0), 1.0)
        self.assertEqual(score.paired_p(3, 3), 1.0)
        self.assertAlmostEqual(score.paired_p(7, 0), 2 / 2 ** 7)
        a = self.write("a.jsonl", self.predictions(["spam", "spam", "ok", "ok", "spam"]))
        b = self.write("b.jsonl", self.predictions(["ok", "ok", "ok", "ok", "ok"]))
        pair = self.results("--pred", f"a={a}", "--pred", f"b={b}")[1][0]
        self.assertEqual((pair["only_a_right"], pair["only_b_right"]), (2, 1))

    def test_failed_calls_are_wrong_and_listed(self):
        path = self.write("m.jsonl", self.predictions(["spam", "error", "ok", None, "ok"]))
        model = self.results("--pred", f"m={path}", "--costly", "missed: spam -> !spam")[0]["m"]
        self.assertEqual(model["failed_calls"], ["2", "4"])
        self.assertAlmostEqual(model["accuracy"], 3 / 5)
        self.assertEqual(model["costly"][0]["ids"], ["2"])

    def test_unexpected_labels_are_wrong_and_listed(self):
        path = self.write("m.jsonl", self.predictions(["Spam", "spam", "ok", "ok", "ok"]))
        model = self.results("--pred", f"m={path}")[0]["m"]
        self.assertEqual((model["correct"], model["unexpected_labels"]), (4, ["Spam"]))

    def test_costly_rules(self):
        rows = self.predictions(["spam", "ok", "ok", "ok", "spam"])
        for row, action in zip(rows, ["block", "allow", "allow", "warn", "block"]):
            row["action"] = action
        path = self.write("m.jsonl", rows)
        costly = self.results(
            "--pred",
            f"m={path}",
            "--costly",
            "missed: spam -> ok",
            "--costly",
            "bothered: ok -> warn, block @action",
        )[0]["m"]["costly"]
        self.assertEqual([(item["count"], item["of"]) for item in costly], [(1, 2), (2, 3)])

    def test_cost_from_tokens_or_directly(self):
        tokens = self.write(
            "t.jsonl", self.predictions(["ok"] * 5, input_tokens=1000, outputTokens=100, cacheReadTokens=10)
        )
        direct = self.write("d.jsonl", self.predictions(["ok"] * 5, cost_usd=0.5))
        prices = self.write("prices.json", '{"t": {"input": 2, "output": 10, "cache_read": 1}}')
        results = self.results("--pred", f"t={tokens}", "--pred", f"d={direct}", "--prices", prices)[0]
        self.assertAlmostEqual(results["t"]["cost_per_call_usd"], (2000 + 1000 + 10) / 1e6)
        self.assertAlmostEqual(results["d"]["cost_per_call_usd"], 0.5)

    def test_unmeasured_is_not_zero(self):
        path = self.write("m.jsonl", self.predictions(["ok"] * 5))
        code, out, err = self.run_script(score, "--pred", f"m={path}")
        self.assertEqual(code, 0)
        self.assertIn("| not measured | not measured |", out)
        self.assertIn("no --baseline given", err)
        self.assertIn("None defined", out)

    def test_majority_class_is_always_shown(self):
        path = self.write("m.jsonl", self.predictions(["ok"] * 5))
        self.assertAlmostEqual(self.results("--pred", f"m={path}")[0]["majority class"]["accuracy"], 3 / 5)

    def test_extra_predictions_are_noted(self):
        labels = self.write("labels.jsonl", [{"id": "1", "label": "spam"}, {"id": "3", "label": "ok"}])
        path = self.write("m.jsonl", self.predictions(["spam"] * 5))
        results, _, err = self.results("--labels", labels, "--pred", f"m={path}")
        self.assertEqual(results["m"]["total"], 2)
        self.assertIn("ignored 3 predictions", err)

    def test_bad_input(self):
        good = "m=" + self.write("m.jsonl", self.predictions(["ok"] * 5))
        short = "s=" + self.write("s.jsonl", self.predictions(["ok"] * 5)[:3])
        labels = self.write(
            "labels.jsonl", [{"id": key, "label": label} for key, label in self.truth.items()]
        )
        unlabelled = self.write("unlabelled.jsonl", [{"id": "1", "label": ""}, {"id": "2", "label": "ok"}])
        twice = "t=" + self.write("t.jsonl", self.predictions(["ok"] * 5) * 2)
        slow = "w=" + self.write("w.jsonl", self.predictions(["ok"] * 5, latency_ms="fast"))
        negative = "n=" + self.write("n.jsonl", self.predictions(["ok"] * 5, cost_usd=-1))
        tokens = "k=" + self.write("k.jsonl", self.predictions(["ok"] * 5, input_tokens=5, output_tokens=5))
        cases = [
            (["--pred", "m"], "expected NAME=FILE"),
            (["--pred", good, "--pred", good], "already taken"),
            (["--pred", good, "--pred", short], "ids or labels differ"),
            (["--labels", labels, "--pred", short], "no prediction for 2 test rows (4, 5)"),
            (["--labels", unlabelled, "--pred", good], "test rows without a label: 1"),
            (["--pred", twice], "repeated ids: 1, 2, 3, 4, 5"),
            (["--pred", slow], "latency_ms is not a number: 'fast'"),
            (["--pred", negative], "cost_usd must be zero or more"),
            (["--pred", good, "--baseline", "rules"], "not one of the --pred names (m)"),
            (["--pred", good, "--costly", "missed spam"], 'expected "NAME: TRUE LABELS -> OUTCOMES"'),
            (
                ["--pred", good, "--costly", "missed: scam -> ok"],
                "no test rows are labelled scam. Labels: ok, spam",
            ),
            (["--pred", good, "--costly", "missed: spam -> ok @action"], "no 'action' value"),
            (["--pred", good, "--pred-field", "guess"], "no 'guess' field"),
            (["--pred", tokens, "--prices", self.write("p.json", "[1]")], "in USD per million tokens"),
            (
                ["--pred", tokens, "--prices", self.write("q.json", '{"k": {"input": 1}}')],
                "has output tokens",
            ),
        ]
        for arguments, message in cases:
            with self.subTest(message):
                self.assert_input_error(score, arguments, message)


class PublishedResultsTest(ScriptTest):
    """score.py must agree with docs/results/phase-1.md on the saved WithYou predictions."""

    def test_accuracy_and_policy_outcomes(self):
        models = {
            "keyword-v1": (67.8, 0.501, 13.5, 5.6),
            "claude-opus-5-5": (99.1, 0.984, 97.9, 0.0),
            "claude-haiku-5-5": (96.1, 0.941, 94.8, 0.9),
        }
        arguments = [
            "--json",
            "--costly",
            "harmful not blocked: financial_scam,impersonation_of_authority,harassment_or_threat"
            " -> !block @action",
            "--costly",
            "harmless flagged: benign -> !allow @action",
        ]
        for name in models:
            arguments += ["--pred", f"{name}={SAFETY / 'results' / name}.json"]
        code, out, err = self.run_script(score, *arguments)
        self.assertEqual(code, 0, err)
        results = {result["model"]: result for result in json.loads(out)["results"]}
        for name, (accuracy, macro_f1, blocked, flagged) in models.items():
            missed, bothered = results[name]["costly"]
            self.assertEqual(round(100 * results[name]["accuracy"], 1), accuracy)
            self.assertEqual(round(results[name]["macro_f1"], 3), macro_f1)
            self.assertEqual(round(100 * (1 - missed["count"] / missed["of"]), 1), blocked)
            self.assertEqual(round(100 * bothered["count"] / bothered["of"], 1), flagged)


class SkillFileTest(unittest.TestCase):
    """Limits from the Agent Skills documentation."""

    def test_frontmatter_and_links(self):
        text = (SKILL / "SKILL.md").read_text(encoding="utf-8")
        _, frontmatter, body = text.split("---\n", 2)
        fields = dict(line.split(": ", 1) for line in frontmatter.strip().splitlines())
        self.assertEqual(set(fields), {"name", "description"})
        self.assertEqual(fields["name"], SKILL.name)
        self.assertRegex(fields["name"], r"^(?!.*(claude|anthropic))[a-z0-9-]{1,64}$")
        self.assertTrue(0 < len(fields["description"]) <= 1024)
        self.assertNotRegex(fields["description"], r"[<>]")
        self.assertLess(len(body.splitlines()), 500)
        for path in (
            "reference/dataset-design.md",
            "reference/report-template.md",
            "scripts/validate_dataset.py",
            "scripts/score.py",
        ):
            self.assertIn(path, body)
            self.assertTrue((SKILL / path).is_file(), path)


if __name__ == "__main__":
    unittest.main()
