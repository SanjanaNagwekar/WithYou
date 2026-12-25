# Report template

Keep the headings and order. Paste tables from `score.py` instead of retyping numbers. Delete lines that do not apply, except in **Limitations**: there, say why a point does not apply.

```markdown
# [Classifier] evaluation, [date]

## Recommendation

[Ship X / ship X with conditions / not ready.] [One or two sentences on why, starting with the costly
mistakes, then latency and cost at the expected volume.]
[What would change this recommendation.]

## Results

[Comparison table from score.py, with the baseline and majority class.]

[If the test examples were written by the same model family being tested, say here that scores may be
flattering.]

### Costly mistakes

[Table from score.py. One sentence per kind: what happens to the user when it occurs.]

### Is the difference real?

[Paired comparison: how many examples only one model got right, and the p value.]

### Speed and cost

[p50 and p95. Cost per call and per month at the expected volume, with and without prompt caching if it
was used. Date and source of the prices.]

## Errors

[Failed calls. Patterns in the mistakes, with example ids. Labels that look wrong. Link to the full list.]

## Method

- Test set: [rows, rows per class, where it came from, who wrote and labelled it]
- Checks: [repeats, missing or unknown labels, overlap with development data and with the prompt,
  including checks that came back clean]
- Left out: [ids and reasons, and whether the conclusion changes with them included]
- Baseline: [how it was made, and whether the test examples had been seen first]
- Models and settings: [exact model ids, prompt version, date of the run]

## Limitations

- Who wrote the examples: [ ]
- Small classes: [ ]
- Held-out data: [was anything tuned on these examples?]
- Not tested: [languages, real traffic, repeat runs, attacks]

## Next steps

[The one or two that would most reduce the uncertainty.]
```

## Before sending

- Every number matches the script's output.
- The costly mistakes appear in the recommendation.
- Anything that went badly, including failed calls and skipped steps, is easy to find.
- Nothing unmeasured is written as if it were measured.
