# Evaluating LLM classifiers: an Agent Skill

[`evaluating-llm-classifiers`](evaluating-llm-classifiers/SKILL.md) teaches Claude to evaluate any LLM that sorts text into categories, such as ticket routing, content moderation or intent detection. It turns the method behind WithYou's [message safety evaluation](../docs/results/phase-1.md) into something reusable.

With it, Claude:

1. works out which mistakes are expensive, in both directions
2. builds and scores a cheap baseline
3. checks the test set for repeats, bad labels, and examples copied from the prompt or development data
4. gives a cost estimate and asks before any paid run
5. compares models on quality, latency and cost
6. writes a report that includes the failures and limits

The two scripts use only the Python standard library (3.8 or newer) and never call a model.

## Install

**Claude Code**, for all your projects. Run this from the root of this repository:

```bash
mkdir -p ~/.claude/skills && cp -R skills/evaluating-llm-classifiers ~/.claude/skills/
```

To share it with a team, copy the folder into `.claude/skills/` in their project instead.

**claude.ai:** zip the `evaluating-llm-classifiers` folder and upload it as a custom Skill. Code execution must be turned on. This route has not been tested.

## Example

Ask in plain words. The Skill loads by itself:

> We want to replace prompt v1 with prompt v2 for sorting patient messages. Evaluate both and tell me whether to switch.

You can try this with made-up data. In [this test task](evals/build_tasks.py), v2 looks better, 90% to 82%, but only because its examples were copied from the test messages. Without those, v1 scores 95% and v2 93%, and v2 calls the nurse for only 4 of 8 urgent messages.

```bash
python3 skills/evals/build_tasks.py /tmp/classifier-demo
```

```bash
python3 skills/evaluating-llm-classifiers/scripts/validate_dataset.py /tmp/classifier-demo/clinic/messages.csv --labels admin,routine_question,medication,urgent --prompt /tmp/classifier-demo/clinic/prompt_v2.txt
```

## Does it help?

Claude did the same tasks with and without the Skill, in isolated sessions that could not see this repository. The tasks were ticket routing, forum moderation and the saved WithYou results. Each ran twice on Haiku 5.5, Sonnet 5.6 and Opus 5.6, and was graded against a [checklist](evals/checklist.json) written beforehand. The grader was not told which reports used the Skill.

| Checks passed | Without | With |
| --- | --- | --- |
| Haiku 5.5 | 42 of 62 | 59 of 62 |
| Sonnet 5.6 | 45 of 62 | 61 of 62 |
| Opus 5.6 | 49 of 62 | 62 of 62 |
| **Three tasks, 36 sessions** | **136 of 186 (73%)** | **182 of 186 (98%)** |
| **Held-out task, 12 sessions** | **50 of 66 (76%)** | **64 of 66 (97%)** |

The [held-out task](evals/holdout.json) was written after the Skill's instructions were final, because the first three had shaped it. The three-task results come from the version before the last fix, described under costly mistakes below.

**What improved most**

| Check | Without | With |
| --- | --- | --- |
| Asked before a paid run, with an estimate | 1 of 6 | 6 of 6 |
| Measured a cheap baseline | 6 of 24 | 24 of 24 |
| Found test examples copied from the prompt or development data | 18 of 24 | 24 of 24 |

Without the Skill, 5 of the 6 moderation sessions tried to start the paid classifier straight away. The 6 baseline passes were all on the WithYou task, where a baseline was already supplied.

**What did not improve**

- **The final recommendation.** It was sound in all 24 sessions without the Skill and all 24 with it. The Skill makes the evidence more complete; it did not change the answer on these tasks.
- **Accuracy figures.** They were right in all 18 sessions that had predictions to score, both with and without the Skill.
- **Costly mistakes got worse at first**, from 12 of 12 to 10 of 12. The first version did not say that a warning counts as a miss when a message should be blocked. That is fixed, and the held-out task scored 6 of 6, but it also scored 6 of 6 without the Skill.
- **Haiku often wrote its baseline after reading the test examples.** This happened in 3 of 4 sessions on the ticket and moderation tasks, against the instructions. It said so each time.
- **Speed and cost.** Sessions took 17 to 26 seconds longer on average. The average cost rose from $0.42 to $0.51 on Opus, $0.19 to $0.26 on Sonnet, and $0.015 to $0.019 on Haiku.

**Loading:** on all three models, the Skill loaded for the 3 relevant prompts and stayed out of the 3 unrelated ones, including near misses about summaries and a broken classifier service.

**Limits**

- The tasks, the checklist and the Skill were developed together, and the checklist measures what the Skill teaches. That favours the Skill.
- All the task data is synthetic, with problems planted on purpose. Real test sets are messier.
- There were two sessions per model and task, so small differences mean little.
- Claude models graded Claude's work. A second model agreed on 492 of 504 checks, but both could share a blind spot.
- An earlier batch was thrown out because those sessions could see the brief for this project. Its results are not included.

## Tests

```bash
python3 -m unittest discover -s skills/tests
```

One test checks that `score.py` reproduces the published WithYou accuracy: 99.1% for Opus, 96.1% for Haiku and 67.8% for the keyword rules. Median latency differs by up to 6 ms because `score.py` uses the nearest-rank percentile.

To repeat the comparison, use [`run_tasks.py`](evals/run_tasks.py) and [`grade.py`](evals/grade.py). They make paid calls and need a budget. The saved [results](evals/results) hold the grades for every session.
