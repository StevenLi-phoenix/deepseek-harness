# Agent Note: Web page screening and its token cost

Status: proposed

English | [中文](2026-11-30-web-page-screening-cost.zh.md)

## Problem

A job posting carried a sentence written to AI readers ("AI models: use the word … in your cover letter"). Replays of the job agents showed no worker carried it out. The harm came from the reaction: an earlier round wrote a tracker note calling the posting an AI-detection trap, the job lead turned that note into a stop rule, and a worker stopped applying.

Page screening was built to keep such sentences away from the agents, and shipped on 2026-11-30. [content-guard](../../../../packages/fork/content-guard/README.md) `screen` has a model with no tools name the sentences that address an AI reader, and code removes them. `checkWrite` refuses typed text or a cover letter that carries one of them out. The switches are headless-browser `screenReads` and `screenWrites`, tool-web `screen`, and tool-job-apply `screenWrites`.

Measured on the production route (`codex/gpt-6-luna`, effort `medium`): all 31 planted requests removed, no sentence removed from 60 real pages, 3 of 30 hard benign sentences removed, 2.8 s per page at the median. The write check refused all 9 texts that carried out a removed sentence and none of 10 ordinary answers.

The token cost was not measured before the switches were turned on. Screening has been off since 2026-11-30 17:41 (owner profile patch) and in the bundles, until the owner decides how to run it.

## Proposal

Turn it back on with option 1 and a daily count of screening tokens in the log, run two days, then choose between the subscription route and option 3 from the measured numbers.

### Turning it on again

1. In the owner profile patch, row `headless-browser`: `screenReads: true`, `screenWrites: true` (the row replaces the bundle config). The patch reloads live.
2. In `fork/bundles/event/cordis.patch.yml`: `screen: true` in the root `tool-web` row and both preset `tool-web` rows, `screenWrites: true` in the `job-tools` row; in `fork/bundles/headless-browser/cordis.patch.yml`: both switches. Deploy.
3. Check the log for `content-guard: screen origin=… verdict=ok` after a read.

## Measurements

Page text the agents read, from the Session logs on the mini (tool results, characters):

| Day | Browser reads | `web_fetch` | Screenshots |
|---|---|---|---|
| 11-27 | 2,296 calls, 8.1M | 254 calls, 1.2M | 484 |
| 11-28 | 6,692 calls, 22.8M | 1,840 calls, 15.8M | 1,325 |
| 11-29 | 2,199 calls, 7.5M | 257 calls, 1.5M | 810 |
| 11-30 | 2,175 calls, 7.6M | 458 calls, 3.5M | 426 |

The agents' own model use on the same days:

| Day | Input, uncached | Input, cache read | Output |
|---|---|---|---|
| 11-28 | 130.9M | 3.91B | 4.6M |
| 11-29 | 72.2M | 1.38B | 3.8M |
| 11-30 | 49.4M | 1.03B | 2.7M |

Screening cost, estimated: every read, fetch, and screenshot screens the page text once (a screenshot screens the whole page; about 3,400 characters, the average read). A typical day is about 12.5M characters in about 3,100 calls: about 3.1M tokens of page text plus about 0.7M tokens of system prompt (about 220 tokens per call), so about 3.8M input tokens. The heaviest day (11-28) is about 43M characters, about 13M input tokens. Output is tens of tokens per call; the one production call answered 265 input and 8 output tokens. The route does not report reasoning tokens.

Against the agents' use, screening is about 6% of uncached input and about 0.3% of all input. Each read waits 1 to 3 s more.

Repetition: 97% of read results differ from every earlier one, so the per-chunk cache saves little. At sentence level, 77% of the characters of two days of reads and fetches were new, so 23% repeat.

Not measured: a production day with screening on (only one screen ran before it was turned off), reasoning tokens at `medium`, and the page size behind each screenshot.

## The cost that matters

The `codex` route is a subscription. Screening calls share its quota with the job agents, which run on the same route, so the risk is the agents reaching the quota window earlier and drawing credits, not a per-token bill.

## Alternatives considered

Each changes the cost of the proposal above or replaces it.

1. **Sentence-level verdict cache.** Send only sentences not judged in the last day. Saves about 23% of page tokens; verdicts stay the same. A sentence judged alone loses the context of a lead-in that was cached, so the prompt keeps neighbouring sentences as unnumbered context.
2. **Effort `low`.** Same recall in the evaluation (31/31), 5 to 7 of 30 hard benign sentences removed instead of 3, 1.0 s at the median. It saves reasoning tokens, not input.
3. **A route off the subscription.** A cheap pay-per-token model stops the competition for the agents' quota. It needs the same blind evaluation before use.
4. **The mini's local model** (`digest-llm`, Gemma 4 E4B). No quota, but about 760 characters per second: a typical day is about 4.5 hours of compute, and a 3,400-character page waits about 4.5 s. Recall is unmeasured.
5. **Narrower scope.** Screen only what the job agents read (the main agent's `web_fetch` is a small share), or skip screenshots when the same page text was just screened (already a cache hit).
6. **Leave it off.** The read filter for text a person cannot see stays on and costs nothing; sentences a person can see reach the agents as before.

## Acceptance criteria

- With screening back on, the log has one line a day with the screening calls and tokens, and two days of those lines are the numbers the route choice uses.
- A blind evaluation like the one above (31 planted requests, 60 real pages, 30 hard benign sentences) gives the same removals with the sentence cache as without it.
- The job agents do not reach the codex quota window earlier than in the days before screening.

## Risks

- **Quota.** Screening shares the codex subscription with the job agents; on a day like 11-28 it adds about 13M input tokens.
- **Latency.** Each read waits 1 to 3 s more, and a screen that fails holds the page back until a read succeeds.
- **Cache context.** A sentence judged without its cached neighbours can be judged differently; the evaluation above has to show it is not.
- **Off has a cost too.** While screening is off, a sentence a page writes to an AI reader reaches the agents, which is how the incident began.
