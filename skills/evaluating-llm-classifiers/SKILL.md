---
name: evaluating-llm-classifiers
description: Evaluates LLM classifiers that put text into fixed categories, such as ticket routing, content moderation, intent detection or safety filters. Checks the labelled test set, compares models with a cheap baseline, reports costly mistakes, latency and cost, and writes a report with a recommendation. Use when someone wants to test, score, compare or choose a model or prompt for a classification task, build a labelled test set for one, or decide whether a classifier is ready to ship.
---

# Evaluating LLM classifiers

Copy this checklist and work through it in order:

```
- [ ] 1. Decide what is being judged
- [ ] 2. Freeze a cheap baseline, before reading the test examples
- [ ] 3. Check the test set
- [ ] 4. Get predictions (ask before paying)
- [ ] 5. Score
- [ ] 6. Read the mistakes
- [ ] 7. Write the report
```

Script paths are relative to this Skill's folder. Run the scripts, don't read them; `--help` lists every option. They need Python 3.8 or newer and nothing else, and they never call a model.

## 1. Decide what is being judged

Write down, from the project's files where possible:

- the allowed labels, with one line on what each means
- what the product does with each label, and which mistakes are expensive, **in both directions** (harmful item let through, harmless item blocked)
- how many items a day, and how fast an answer is needed
- who or what wrote the test examples

If you have to assume any of these, say so in the report.

## 2. Freeze a cheap baseline

A model's score means little until you know what simple rules get. Actually build and score one; do not just recommend it.

Write keyword rules using only the label definitions, the prompt and the development examples. Do this **before opening the test examples**: rules written after reading them score too well. If you have already seen them, say so in the report. Save the rules' output like any other model's, then leave the rules alone.

If the project already has a rule-based version, use that.

## 3. Check the test set

```bash
python3 scripts/validate_dataset.py test.jsonl --labels billing,bug,how_to --dev dev.jsonl --prompt prompt.txt
```

Pass `--prompt` whenever the prompt is available. Examples copied into a prompt are the leak that is easiest to miss.

- **Never edit the original file.** Put the usable rows in a new file. Leave out rows with a missing or unknown label, repeats, and copies of development or prompt examples. List what you left out and why.
- Score both versions if rows were left out, and say whether the conclusion changes.
- Report clean checks too, for example "no repeated examples, no unknown labels".

If there is no test set, or it is too small or lopsided to answer the question, read [reference/dataset-design.md](reference/dataset-design.md).

## 4. Get predictions

Use saved predictions if they exist. Otherwise, **stop and ask before any paid run**. Give the number of calls, the estimated cost in dollars for each model, and what data will be sent where. Being offered an API key is not approval to spend.

Without predictions there are no model scores. Report the data checks and the baseline, and say plainly that the model has not been measured.

Save one row per example, including failed calls: `id`, `predicted` (`"error"` if the call failed), `latency_ms`, `input_tokens`, `output_tokens`, and cache tokens if used.

## 5. Score

```bash
python3 scripts/score.py --labels clean.jsonl --prices prices.json \
  --pred rules=rules.jsonl --pred small=small.jsonl --pred large=large.jsonl --baseline rules \
  --costly "missed incident: security_incident -> !security_incident" \
  --costly "false alarm: billing,bug,how_to -> security_incident"
```

- Define at least one `--costly` rule for each expensive direction.
- If the product acts on the label, judge the action by adding `@field`. Count a weaker action as a miss: when the right action is `block`, use `-> !block @action`, so that warnings count as well as items let through. In the other direction, use `-> !allow @action`.
- Failed calls count as wrong. Do not drop them.
- Use the paired comparison to judge whether one model beats another. Overlapping intervals do not show that two models are equal.
- Cost per call reflects the test run. If prompt caching was on, also work out the price without it: a quiet production service may rarely hit the cache.

## 6. Read the mistakes

Read every costly mistake and a sample of the rest. Look for a pattern, a wrong label, or an ambiguous definition. If a label is wrong, report it and rescore; do not quietly fix it.

Do not change the prompt, rules or thresholds to fix mistakes seen here and then quote the new score. Tune on development data and confirm on examples nobody has looked at.

## 7. Write the report

Follow [reference/report-template.md](reference/report-template.md). The recommendation must:

- weigh quality, latency and cost together, with numbers, and start from the costly mistakes instead of accuracy. If one of them does not matter here, say why
- be allowed to say "not ready" or "not enough data"
- say when scores may be flattering. If the test examples were written by the same model family being tested, the model may find them easier than real ones. Say this near the results, not only at the end.
