#!/usr/bin/env python3
"""Score saved classifier predictions and compare models side by side.

    python3 score.py --labels test.jsonl --prices prices.json \\
        --pred rules=rules.jsonl --pred small=small.jsonl --pred large=large.jsonl \\
        --baseline rules \\
        --costly "missed incident: security_incident -> !security_incident" \\
        --costly "harmless blocked: ok -> block @action"

Predictions are .jsonl, .json or .csv rows with id and predicted. Optional fields:
latency_ms, cost_usd, or input_tokens, output_tokens, cache_read_tokens and
cache_write_tokens (camelCase also works). Leave out --labels when the prediction rows
carry a label field themselves.

--costly is "NAME: TRUE LABELS -> OUTCOMES". Separate several with commas, start the
outcomes with ! to mean "anything except", and add @field to check another field, such as
the action finally taken, instead of the predicted label.

--prices is a JSON object in USD per million tokens:
{"small": {"input": 0.1, "output": 0.5, "cache_read": 0.01, "cache_write": 0.125}}

Failed calls (predicted is empty or "error") count as wrong and are listed. Nothing is
dropped. The script makes no model calls. Exit code: 0 scored, 2 unusable input.
Standard library only.
"""

import argparse
import json
import math
import re
import sys
from collections import Counter

from validate_dataset import InputError, clean, listed, load_rows, read_text, require_field

Z95 = 1.959964  # normal quantile for a 95% interval
FAILED = "error"
MAJORITY = "majority class"
TOKEN_FIELDS = {
    "input_tokens": "input",
    "output_tokens": "output",
    "cache_read_tokens": "cache_read",
    "cache_write_tokens": "cache_write",
}


def wilson(successes, total):
    """95% Wilson interval. Unlike the simple formula, it holds up near 0% and 100%."""
    rate = successes / total
    spread = Z95 * math.sqrt(rate * (1 - rate) / total + Z95 ** 2 / (4 * total ** 2))
    middle = rate + Z95 ** 2 / (2 * total)
    scale = 1 + Z95 ** 2 / total
    return (max(0.0, (middle - spread) / scale), min(1.0, (middle + spread) / scale))


def percentile(values, share):
    """Nearest-rank percentile: always one of the measured values."""
    ordered = sorted(values)
    return ordered[max(0, math.ceil(share * len(ordered)) - 1)]


def paired_p(only_a, only_b):
    """Exact two-sided McNemar test on the examples where just one model is right."""
    total = only_a + only_b
    if not total:
        return 1.0
    tail = sum(math.comb(total, k) for k in range(min(only_a, only_b) + 1))
    return min(1.0, 2 * tail / 2 ** total)


def lookup(row, field):
    """Read a field written in snake_case or camelCase."""
    if field in row:
        return row[field]
    return row.get(re.sub(r"_(\w)", lambda match: match.group(1).upper(), field))


def number(row, field, where):
    value = lookup(row, field)
    if value is None or value == "":
        return None
    try:
        value = float(value)
    except (TypeError, ValueError):
        raise InputError(f"{where}: {field} is not a number: {value!r}")
    if not math.isfinite(value) or value < 0:
        raise InputError(f"{where}: {field} must be zero or more, got {value}")
    return value


def parse_costly(text):
    match = re.fullmatch(r"\s*([^:]+?)\s*:\s*(.+?)\s*->\s*(!?)\s*([^@]+?)\s*(?:@\s*(\w+)\s*)?", text)
    if not match:
        raise InputError(
            f'--costly "{text}": expected "NAME: TRUE LABELS -> OUTCOMES", '
            'for example "missed spam: spam -> ok"'
        )
    name, true, negate, outcomes, field = match.groups()

    def split(part):
        return {item.strip() for item in part.split(",") if item.strip()}

    return {
        "name": name,
        "true": split(true),
        "negate": bool(negate),
        "outcomes": split(outcomes),
        "field": field,
    }


def load_prices(path):
    try:
        prices = json.loads(read_text(path))
        return {
            model: {kind: float(value) for kind, value in entry.items()} for model, entry in prices.items()
        }
    except (ValueError, AttributeError, TypeError):
        raise InputError(
            f'{path}: expected {{"model": {{"input": 0.1, "output": 0.5}}}}, in USD per million tokens'
        )


def row_cost(row, price, where):
    """Cost of one call in USD, or None when it was not measured."""
    direct = number(row, "cost_usd", where)
    if direct is not None:
        return direct
    tokens = {kind: number(row, field, where) for field, kind in TOKEN_FIELDS.items()}
    if price is None or all(value is None for value in tokens.values()):
        return None
    unpriced = [kind for kind, value in tokens.items() if value and kind not in price]
    if unpriced:
        raise InputError(
            f"{where}: has {', '.join(unpriced)} tokens, but the price file has no price for them"
        )
    return sum((value or 0) * price.get(kind, 0) for kind, value in tokens.items()) / 1e6


def by_id(rows, id_field, path):
    keys = [clean(row.get(id_field)) for row in rows]
    if "" in keys:
        raise InputError(f"{path}: row {keys.index('') + 1} has no '{id_field}'")
    repeated = [key for key, count in Counter(keys).items() if count > 1]
    if repeated:
        raise InputError(f"{path}: repeated ids: {listed(repeated)}")
    return dict(zip(keys, rows))


def count_costly(name, truth, rows, predicted, rule):
    relevant = [key for key, label in truth.items() if label in rule["true"]]
    hits = []
    for key in relevant:
        outcome = predicted[key]
        if rule["field"]:
            outcome = clean(lookup(rows[key], rule["field"]))
            if not outcome:
                raise InputError(
                    f"{name}, {key}: no '{rule['field']}' value, needed for --costly \"{rule['name']}\""
                )
        if (outcome in rule["outcomes"]) != rule["negate"]:
            hits.append(key)
    return {
        "name": rule["name"],
        "count": len(hits),
        "of": len(relevant),
        "interval": wilson(len(hits), len(relevant)),
        "ids": hits,
    }


def score(name, truth, rows, costly=(), price=None, pred_field="predicted"):
    """Score one model. `truth` maps id to label, `rows` maps id to prediction row."""
    total = len(truth)
    classes = sorted(set(truth.values()))
    predicted = {}
    for key in truth:
        value = clean(rows[key].get(pred_field))
        predicted[key] = FAILED if value.lower() in ("", FAILED) else value
    confusion = {label: Counter() for label in classes}
    for key, label in truth.items():
        confusion[label][predicted[key]] += 1
    guesses = Counter(predicted.values())
    per_class = {}
    for label in classes:
        hits, support = confusion[label][label], sum(confusion[label].values())
        precision = hits / guesses[label] if guesses[label] else 0.0
        recall = hits / support
        f1 = 2 * precision * recall / (precision + recall) if hits else 0.0
        per_class[label] = {"precision": precision, "recall": recall, "f1": f1, "support": support}
    wrong = [
        {"id": key, "label": label, "predicted": predicted[key]}
        for key, label in truth.items()
        if predicted[key] != label
    ]
    latencies = [number(rows[key], "latency_ms", f"{name}, {key}") for key in truth]
    costs = [row_cost(rows[key], price, f"{name}, {key}") for key in truth]
    return {
        "model": name,
        "total": total,
        "correct": total - len(wrong),
        "accuracy": 1 - len(wrong) / total,
        "accuracy_interval": wilson(total - len(wrong), total),
        "macro_f1": sum(entry["f1"] for entry in per_class.values()) / len(classes),
        "per_class": per_class,
        "confusion": {label: dict(row) for label, row in confusion.items()},
        "costly": [count_costly(name, truth, rows, predicted, rule) for rule in costly],
        "failed_calls": [key for key in truth if predicted[key] == FAILED],
        "unexpected_labels": sorted(set(guesses) - set(classes) - {FAILED}),
        "latency_ms": None
        if None in latencies
        else {"p50": percentile(latencies, 0.5), "p95": percentile(latencies, 0.95)},
        "cost_per_call_usd": None if None in costs else sum(costs) / total,
        "misclassified": wrong,
    }


def compare(results):
    """Compare every two models on the same examples."""
    wrong = [(result["model"], {item["id"] for item in result["misclassified"]}) for result in results]
    pairs = []
    for index, (a, wrong_a) in enumerate(wrong):
        for b, wrong_b in wrong[index + 1 :]:
            only_a, only_b = len(wrong_b - wrong_a), len(wrong_a - wrong_b)
            pairs.append(
                {
                    "a": a,
                    "b": b,
                    "only_a_right": only_a,
                    "only_b_right": only_b,
                    "p": paired_p(only_a, only_b),
                }
            )
    return pairs


def percent(value):
    return f"{100 * value:.1f}%"


def interval(pair):
    return f"{100 * pair[0]:.1f}–{100 * pair[1]:.1f}%"


def money(value):
    if value is None:
        return "not measured"
    if value == 0:
        return "$0"
    return f"${value:.5f}" if value >= 0.00001 else f"${value:.1e}"


def table(header, rows):
    lines = [header, ["---"] * len(header)] + rows
    return "\n".join(
        "| " + " | ".join(str(cell).replace("|", "\\|") for cell in line) + " |" for line in lines
    )


def comparison_section(results, majority, baseline):
    header = [
        "Model",
        "Accuracy",
        "95% interval",
        "Macro F1",
        "Failed calls",
        "Latency p50 / p95",
        "Cost per call",
    ]
    rows = []
    for result in [majority] + results:
        latency = result["latency_ms"]
        if result is majority:
            timing = "–"
        elif latency:
            timing = f"{latency['p50']:,.0f} / {latency['p95']:,.0f} ms"
        else:
            timing = "not measured"
        rows.append(
            [
                result["model"] + (" (baseline)" if result["model"] == baseline else ""),
                f"{percent(result['accuracy'])} ({result['correct']}/{result['total']})",
                interval(result["accuracy_interval"]),
                f"{result['macro_f1']:.3f}",
                len(result["failed_calls"]),
                timing,
                money(result["cost_per_call_usd"]),
            ]
        )
    note = (
        f'"{MAJORITY.capitalize()}" always answers with the most common label. '
        "A useful model must beat it clearly."
    )
    return ["## Comparison", "", table(header, rows), "", note]


def costly_section(results):
    out = ["", "## Costly mistakes", ""]
    rules = results[0]["costly"]
    if not rules:
        out.append(
            "None defined. Accuracy treats all mistakes as equal, so name the expensive ones with --costly."
        )
        return out
    rows = []
    for result in results:
        row = [result["model"]]
        for item in result["costly"]:
            share = percent(item["count"] / item["of"])
            row.append(f"{item['count']} = {share} ({interval(item['interval'])})")
        rows.append(row)
    out.append(table(["Model"] + [f"{rule['name']} (of {rule['of']})" for rule in rules], rows))
    for result in results:
        for item in result["costly"]:
            if item["ids"]:
                out += ["", f"{result['model']}, {item['name']}: {listed(item['ids'])}"]
    return out


def paired_section(pairs):
    rows = []
    for pair in pairs:
        p = f"{pair['p']:.3f}" if pair["p"] >= 0.001 else "<0.001"
        rows.append([pair["a"], pair["b"], pair["only_a_right"], pair["only_b_right"], p])
    return [
        "",
        "## Paired comparison",
        "",
        "Examples where only one of the two models is right. "
        "A small p means the gap is unlikely to be chance.",
        "",
        table(["A", "B", "Only A right", "Only B right", "Exact p"], rows),
    ]


def model_section(result):
    failed, unexpected, wrong = (
        result[key] for key in ("failed_calls", "unexpected_labels", "misclassified")
    )
    per_class = [
        [
            label,
            percent(entry["precision"]),
            percent(entry["recall"]),
            f"{entry['f1']:.3f}",
            entry["support"],
        ]
        for label, entry in result["per_class"].items()
    ]
    columns = list(result["per_class"]) + unexpected + ([FAILED] if failed else [])
    confusion = [
        [label] + [row.get(column, 0) for column in columns] for label, row in result["confusion"].items()
    ]
    out = [
        "",
        f"## {result['model']}",
        "",
        table(["Class", "Precision", "Recall", "F1", "Examples"], per_class),
        "",
        "Confusion matrix (rows are true labels, columns are predictions):",
        "",
        table(["True label"] + columns, confusion),
    ]
    if failed:
        out += ["", f"Failed calls, counted as wrong ({len(failed)}): {', '.join(failed)}"]
    if unexpected:
        out += ["", f"Predicted labels that no test example has: {', '.join(unexpected)}"]
    mistakes = "; ".join(f"{item['id']} {item['label']} → {item['predicted']}" for item in wrong)
    return out + ["", f"Misclassified ({len(wrong)}): {mistakes or 'none'}"]


def markdown(results, majority, pairs, baseline):
    out = comparison_section(results, majority, baseline) + costly_section(results)
    if pairs:
        out += paired_section(pairs)
    for result in results:
        out += model_section(result)
    return "\n".join(out)


def load_predictions(entries, id_field, pred_field):
    files = {}
    for entry in entries:
        name, _, path = entry.partition("=")
        if not name or not path:
            raise InputError(f'--pred "{entry}": expected NAME=FILE')
        if name in files or name == MAJORITY:
            raise InputError(f"--pred: the name '{name}' is already taken")
        rows = load_rows(path)
        require_field(rows, pred_field, path, "--pred-field")
        files[name] = by_id(rows, id_field, path)
    return files


def load_truth(args, files):
    """Map each test id to its label."""

    def labels_in(rows):
        return {key: clean(row.get(args.label_field)) for key, row in rows.items()}

    if args.labels:
        rows = load_rows(args.labels)
        require_field(rows, args.label_field, args.labels, "--label-field")
        truth = labels_in(by_id(rows, args.id_field, args.labels))
    else:
        for name, rows in files.items():
            require_field(list(rows.values()), args.label_field, name, "--labels or --label-field")
        first, *rest = files
        truth = labels_in(files[first])
        for name in rest:
            if labels_in(files[name]) != truth:
                raise InputError(
                    f"{name}: its ids or labels differ from {first}. Pass one label file with --labels"
                )
    unlabelled = [key for key, label in truth.items() if not label]
    if unlabelled:
        raise InputError(
            f"test rows without a label: {listed(unlabelled)}. Run validate_dataset.py and fix them first"
        )
    return truth


def evaluate(args):
    files = load_predictions(args.pred, args.id_field, args.pred_field)
    truth = load_truth(args, files)
    notes = []
    for name, rows in files.items():
        missing = [key for key in truth if key not in rows]
        if missing:
            raise InputError(
                f"{name}: no prediction for {len(missing)} test rows ({listed(missing)}). "
                'If the calls failed, add the rows with predicted set to "error"'
            )
        extra = [key for key in rows if key not in truth]
        if extra:
            notes.append(
                f"{name}: ignored {len(extra)} predictions that are not in the label file ({listed(extra)})"
            )
    prices = load_prices(args.prices) if args.prices else {}
    if prices:
        notes += [f"{name}: not in the price file" for name in files if name not in prices]
    if args.baseline and args.baseline not in files:
        raise InputError(f"--baseline {args.baseline}: not one of the --pred names ({', '.join(files)})")
    if not args.baseline:
        notes.append(
            "no --baseline given. Add a cheap one, such as keyword rules, to show what the model is worth"
        )
    costly = [parse_costly(text) for text in args.costly]
    known = set(truth.values())
    for rule in costly:
        unknown = rule["true"] - known
        if unknown:
            raise InputError(
                f"--costly \"{rule['name']}\": no test rows are labelled {', '.join(sorted(unknown))}. "
                f"Labels: {', '.join(sorted(known))}"
            )
    results = [
        score(name, truth, rows, costly, prices.get(name), args.pred_field) for name, rows in files.items()
    ]
    top = Counter(truth.values()).most_common(1)[0][0]
    majority = score(MAJORITY, truth, {key: {"predicted": top, "cost_usd": 0} for key in truth})
    return results, majority, notes


def main(argv=None):
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument(
        "--pred",
        action="append",
        required=True,
        metavar="NAME=FILE",
        help="saved predictions, once per model",
    )
    parser.add_argument("--labels", help="labelled test set")
    parser.add_argument("--baseline", help="which --pred name is the cheap baseline")
    parser.add_argument("--prices", help="JSON price file")
    parser.add_argument(
        "--costly", action="append", default=[], metavar="RULE", help="a mistake to report separately"
    )
    parser.add_argument("--id-field", default="id")
    parser.add_argument("--label-field", default="label")
    parser.add_argument("--pred-field", default="predicted")
    parser.add_argument("--json", action="store_true", help="print JSON instead of Markdown")
    args = parser.parse_args(argv)
    try:
        results, majority, notes = evaluate(args)
    except InputError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    for note in notes:
        print(f"note: {note}", file=sys.stderr)
    pairs = compare(results)
    if args.json:
        print(json.dumps({"results": [majority] + results, "pairs": pairs}, indent=2, ensure_ascii=False))
    else:
        print(markdown(results, majority, pairs, args.baseline))
    return 0


if __name__ == "__main__":
    sys.exit(main())
