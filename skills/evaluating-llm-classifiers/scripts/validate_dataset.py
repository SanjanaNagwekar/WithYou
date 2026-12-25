#!/usr/bin/env python3
"""Check a labelled test set before scoring a classifier on it.

    python3 validate_dataset.py test.jsonl --labels billing,bug,how_to \\
        --dev dev.jsonl --prompt prompt.txt

Reads .jsonl, .json or .csv with id, label and text fields. Finds repeated examples,
missing or unknown labels, weak class balance, and test examples that also appear in the
development data or in the classifier's prompt.

Exit code: 0 no errors (warnings are possible), 1 errors found, 2 unusable input.
Standard library only.
"""

import argparse
import csv
import io
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

# With 20 examples in a class, one mistake already moves its recall by 5 points.
MIN_PER_CLASS = 20
# Above this ratio, always answering with the largest class starts to look accurate.
MAX_IMBALANCE = 10
# Share of distinct words two texts have in common before they count as near-copies.
NEAR_DUPLICATE = 0.8
# Five words in a row rarely match by chance, and still catch lightly reworded copies.
PROMPT_RUN = 5
# Comparing every pair gets slow beyond this many texts.
MAX_NEAR_DUPLICATE_ROWS = 5000
# IDs printed per finding. The full count is always printed.
SHOWN = 20


class InputError(Exception):
    """The input cannot be used. The message says what to fix."""


def read_text(path):
    try:
        return Path(path).read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        raise InputError(f"{path}: file not found")
    except UnicodeDecodeError:
        raise InputError(f"{path}: not UTF-8 text")
    except OSError as error:
        raise InputError(f"{path}: cannot be read ({error.strerror})")


def load_rows(path):
    """Return a list of dicts from a .jsonl, .json or .csv file."""
    text = read_text(path)
    kind = Path(path).suffix.lower()
    if kind == ".jsonl":
        rows = []
        for number, line in enumerate(text.split("\n"), 1):
            if line.strip():
                try:
                    rows.append(json.loads(line))
                except json.JSONDecodeError as error:
                    raise InputError(f"{path}, line {number}: invalid JSON ({error.msg})")
    elif kind == ".json":
        try:
            rows = json.loads(text)
        except json.JSONDecodeError as error:
            raise InputError(f"{path}, line {error.lineno}: invalid JSON ({error.msg})")
        if isinstance(rows, dict):  # for example {"predictions": [...]}
            lists = [key for key, value in rows.items() if isinstance(value, list)]
            if len(lists) != 1:
                raise InputError(f"{path}: expected a list of rows, or an object with exactly one list in it")
            rows = rows[lists[0]]
    elif kind == ".csv":
        rows = list(csv.DictReader(io.StringIO(text, newline="")))
        for number, row in enumerate(rows, 1):
            if None in row or None in row.values():
                raise InputError(f"{path}, data row {number}: different number of columns than the header")
    else:
        raise InputError(f"{path}: unsupported file type '{kind}', use .jsonl, .json or .csv")
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise InputError(f"{path}: every row must be an object with named fields")
    if not rows:
        raise InputError(f"{path}: no rows found")
    return rows


def require_field(rows, field, path, option):
    if not any(field in row for row in rows):
        found = ", ".join(sorted(rows[0]))
        raise InputError(f"{path}: no '{field}' field (found: {found}). Set {option} to the right one")


def clean(value):
    return "" if value is None else str(value).strip()


def words(text):
    """Lower-cased words without punctuation, so small edits do not hide a copy."""
    text = unicodedata.normalize("NFKC", clean(text)).casefold().replace("\u2019", "'")
    return re.findall(r"\w+(?:'\w+)*", text)


def listed(ids):
    ids = list(ids)
    extra = f" and {len(ids) - SHOWN} more" if len(ids) > SHOWN else ""
    return ", ".join(ids[:SHOWN]) + extra


def similar(a, b):
    """True when two sets of words are near-copies (Jaccard similarity)."""
    small, large = sorted((len(a), len(b)))
    if not small or small / large < NEAR_DUPLICATE:
        return False
    return len(a & b) / len(a | b) >= NEAR_DUPLICATE


def find_copies(rows, others=None):
    """Match each (id, words) row with an earlier row, or with a row from `others`.

    Returns two lists of id pairs: exact copies and near-copies. Each row is reported once.
    """
    exact, near = [], []
    earlier = [] if others is None else [(key, tokens, set(tokens)) for key, tokens in others]
    first_seen = {}
    for key, tokens, _ in earlier:
        first_seen.setdefault(tuple(tokens), key)
    check_near = max(len(rows), len(earlier)) <= MAX_NEAR_DUPLICATE_ROWS
    for key, tokens in rows:
        if not tokens:
            continue
        token_set = set(tokens)
        if tuple(tokens) in first_seen:
            exact.append((key, first_seen[tuple(tokens)]))
        elif check_near:
            match = next((other for other, _, other_set in earlier if similar(token_set, other_set)), None)
            if match is not None:
                near.append((key, match))
        if others is None:
            first_seen.setdefault(tuple(tokens), key)
            earlier.append((key, tokens, token_set))
    return exact, near


def runs_of(tokens, size):
    return [tuple(tokens[start : start + size]) for start in range(len(tokens) - size + 1)]


def validate(
    rows,
    allowed=None,
    dev=None,
    prompt=None,
    id_field="id",
    label_field="label",
    text_field="text",
    source_field="source",
    min_per_class=MIN_PER_CLASS,
):
    """Return a report with the counts, a list of errors and a list of warnings."""
    errors, warnings = [], []
    keys = [clean(row.get(id_field)) or f"row {number}" for number, row in enumerate(rows, 1)]
    labels = [clean(row.get(label_field)) for row in rows]
    texts = [(key, words(row.get(text_field))) for key, row in zip(keys, rows)]

    repeated_ids = [key for key, count in Counter(keys).items() if count > 1]
    if repeated_ids:
        errors.append(f"Repeated ids ({len(repeated_ids)}): {listed(repeated_ids)}")
    no_text = [key for key, row in zip(keys, rows) if not clean(row.get(text_field))]
    if no_text:
        errors.append(f"Missing text ({len(no_text)}): {listed(no_text)}")
    no_label = [key for key, label in zip(keys, labels) if not label]
    if no_label:
        errors.append(f"Missing label ({len(no_label)}): {listed(no_label)}")

    counts = Counter(label for label in labels if label)
    if allowed:
        unknown = [f"{key} ({label})" for key, label in zip(keys, labels) if label and label not in allowed]
        if unknown:
            errors.append(f"Unknown label ({len(unknown)}): {listed(unknown)}. Allowed: {', '.join(allowed)}")
        absent = [label for label in allowed if not counts[label]]
        if absent:
            errors.append(f"No examples for: {', '.join(absent)}")
    else:
        warnings.append("No --labels list given, so misspelled or unknown labels were not checked")

    label_of = dict(zip(keys, labels))
    exact, near = find_copies(texts)

    def describe(pairs, sign):
        return listed(
            f"{a} {sign} {b}" + ("" if label_of[a] == label_of[b] else " (labels differ)") for a, b in pairs
        )

    if exact:
        errors.append(
            f"Repeated examples, ignoring case and punctuation ({len(exact)}): {describe(exact, '=')}"
        )
    if near:
        warnings.append(f"Near-copies to review ({len(near)}): {describe(near, '~')}")
    if max(len(rows), len(dev or [])) > MAX_NEAR_DUPLICATE_ROWS:
        warnings.append(
            f"More than {MAX_NEAR_DUPLICATE_ROWS} rows: only exact copies were checked, not near-copies"
        )

    known = {label: count for label, count in counts.items() if not allowed or label in allowed}
    small = [
        f"{label} ({count})"
        for label, count in sorted(known.items(), key=lambda item: item[1])
        if count < min_per_class
    ]
    if small:
        warnings.append(
            f"Fewer than {min_per_class} examples: {', '.join(small)}. Scores for these classes will be rough"
        )
    if known and max(known.values()) > MAX_IMBALANCE * min(known.values()):
        warnings.append(
            f"The largest class is over {MAX_IMBALANCE} times the smallest. Do not rely on accuracy alone"
        )

    if dev is None:
        warnings.append("No --dev file given, so overlap with development data was not checked")
    else:
        dev_keys = [clean(row.get(id_field)) or f"row {number}" for number, row in enumerate(dev, 1)]
        exact, near = find_copies(
            texts, [(key, words(row.get(text_field))) for key, row in zip(dev_keys, dev)]
        )
        if exact:
            errors.append(
                f"Test examples also in the development data ({len(exact)}): "
                + listed(f"{a} = dev {b}" for a, b in exact)
            )
        if near:
            warnings.append(
                f"Test examples close to development data ({len(near)}): "
                + listed(f"{a} ~ dev {b}" for a, b in near)
            )

    if prompt is None:
        warnings.append("No --prompt file given, so overlap with examples in the prompt was not checked")
    else:
        prompt_runs = set(runs_of(words(prompt), PROMPT_RUN))
        found = []
        for key, tokens in texts:
            shared = next((run for run in runs_of(tokens, PROMPT_RUN) if run in prompt_runs), None)
            if shared:
                found.append(f'{key} ("{" ".join(shared)}")')
        if found:
            warnings.append(
                f"Test examples sharing {PROMPT_RUN} or more words in a row with the prompt "
                f"({len(found)}): {listed(found)}"
            )

    sources = Counter(clean(row.get(source_field)) or "not recorded" for row in rows)
    if set(sources) == {"not recorded"}:
        warnings.append(
            f"No '{source_field}' field. Find out who or what wrote the examples, and say so in the report"
        )
    return {
        "rows": len(rows),
        "labels": dict(counts.most_common()),
        "sources": dict(sources),
        "errors": errors,
        "warnings": warnings,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("test", help="labelled test set")
    parser.add_argument("--labels", help="comma-separated list of allowed labels")
    parser.add_argument("--dev", help="examples used while building the classifier")
    parser.add_argument("--prompt", help="text file with the classifier's prompt")
    parser.add_argument("--id-field", default="id")
    parser.add_argument("--label-field", default="label")
    parser.add_argument("--text-field", default="text")
    parser.add_argument("--source-field", default="source", help="field saying who wrote each example")
    parser.add_argument("--min-per-class", type=int, default=MIN_PER_CLASS)
    parser.add_argument("--json", action="store_true", help="print JSON instead of text")
    args = parser.parse_args(argv)
    try:
        rows = load_rows(args.test)
        require_field(rows, args.label_field, args.test, "--label-field")
        require_field(rows, args.text_field, args.test, "--text-field")
        dev = load_rows(args.dev) if args.dev else None
        if dev:
            require_field(dev, args.text_field, args.dev, "--text-field")
        prompt = read_text(args.prompt) if args.prompt else None
    except InputError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    allowed = [label.strip() for label in args.labels.split(",") if label.strip()] if args.labels else None
    report = validate(
        rows,
        allowed,
        dev,
        prompt,
        args.id_field,
        args.label_field,
        args.text_field,
        args.source_field,
        args.min_per_class,
    )
    if args.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print(f"{report['rows']} rows")
        print("Labels: " + ", ".join(f"{name} {count}" for name, count in report["labels"].items()))
        print("Written by: " + ", ".join(f"{name} {count}" for name, count in report["sources"].items()))
        for title, action, findings in (
            ("ERRORS", "fix before scoring", report["errors"]),
            ("WARNINGS", "review, and report what stays", report["warnings"]),
        ):
            print(f"\n{title}: {action}" if findings else f"\n{title}: none")
            for finding in findings:
                print(f"- {finding}")
    return 1 if report["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
