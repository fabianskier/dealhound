# DealHound progress

## Current lesson
05 Multi-turn evals: done (waiting to start lesson 06)

## Done
- Setup: the Air reaches Ollama on the Pro (Ollama 0.40.21, qwen3:14b at ~20 tok/s).
- Stack: Node 26 (native TS type stripping, `--env-file`), `ai` 7.1.1, `ai-sdk-ollama` 4.7.0, Zod 4, TypeScript 7 (typecheck only).
- Config validated with Zod (`src/config.ts`), single provider entry point (`src/model.ts`), smoke test (`npm run hello`).
- My cards in `data/cards.json`.
- Lesson 01: system prompt builder (`src/prompts/system.ts`, pure function + Zod-validated cards) and interactive chat with hand-owned history (`npm run chat`, `/reset`, `/prompt`, `/exit`).
- Lesson 02: tools over fake sample promos (`data/sample/promotions.json`): `getCardPromotions` and `calculateFinalPrice` (pure functions + Zod schemas), tool menu without `execute` + our own dispatcher (`src/tools/index.ts`), one round of tool calling in the chat, and `npm run raw` to see Ollama's raw `/api/chat` JSON.
- Lesson 03: unit tests for the tool functions (`npm test`) and single-turn evals of the model's first decision (`npm run eval`): 11 cases with frozen dates (`src/evals/cases.ts`), a pure-code grader (`checks.ts`) and a runner that saves each run to `evals/results/` (git-ignored).

- Lesson 04: hand-written agent loop `runAgent` (`src/agent/loop.ts`): call → run tools → append → repeat until no tool calls; `AGENT_MAX_STEPS` (default 6) with a forced last step WITHOUT tools; repeated identical calls are not re-run (they get a "use the result above" error); never mutates the caller's history (returns only new messages); reports events + a tool-call trajectory. The chat uses it. Unit tests with a scripted `MockLanguageModelV4` (`src/agent/loop.test.ts`).

- Lesson 05: multi-turn agent evals (`npm run eval:agent`): 10 cases that run the full loop, one or more turns (`src/evals/agent-cases.ts`); a pure-code grader for the trajectory (tools, args, order, steps, stop reason, repeats) and the answer (contains / notContains / every ₲ amount grounded in a tool result or the user's message) with unit tests (`agent-checks.ts`); a local LLM judge for fuzzy statements, one statement per call, structured output, reason before verdict, temperature 0 (`judge.ts`, model via `OLLAMA_JUDGE_MODEL`); a two-phase runner (agent, then judge) that can re-judge a saved run (`run-agent.ts --rejudge`).

## Pending
- Lesson 06: file system tools.

## Notes / decisions
- Provider: `ai-sdk-ollama` (official Ollama client, native `num_ctx`/`think`). Alternative: `ollama-ai-provider-v2`.
- AI SDK 7: system prompt goes in `instructions`, not `system`; `{role:'system'}` in `messages` is rejected by default.
- `OLLAMA_THINK=false` by default (speed). Revisit in lessons 02/04 for tool-calling quality.
- Versioning: 0.x while learning; each finished lesson bumps the minor version (lesson 01 → 0.1.0) and gets a `lesson-NN` tag.
- Lesson 02 hard mode: chose AI SDK + a raw peek script (`src/raw-peek.ts`) instead of a full fetch implementation.
- Lesson 02 findings: qwen3:14b picks the right tools/arguments, but skips "small" rules (sample-data warning, citing the source). With only one tool round it cannot chain getCardPromotions → calculateFinalPrice and does the math itself (₲ 450.000 instead of ₲ 500.000): motivates the lesson 04 loop.
- Tags: only `vX.Y.Z` from lesson 02 on (a `lesson-NN` tag clashes with the `lesson-NN` branch).
- Lesson 03 baseline (qwen3:14b, think=false, temp 0.2): 33/33 (100%). The 3 trials per case were identical at this temperature.
- Known lenient case: `promo-question-in-english` passes although the model adds `day: "monday"` nobody asked for (no `day: absent` rule). Left as an optional exercise.
- Learning preference: skip the optional exercises for now; just mention them.
- Lesson 04 choice: normal mode (AI SDK `generateText` per step), no hard mode.
- Lesson 04: tools run sequentially inside a step (fast pure functions, deterministic traces). Revisit with `Promise.all` + rate limits for network tools in lesson 07.
- Lesson 04 findings (qwen3:14b): "¿cuánto pago en el súper?" → promos → calculateFinalPrice → ₲ 500.000 in 3 steps (~28 s). But asked "¿qué día me conviene?" it filtered `day: monday` (today) instead of comparing days, and skipped the sample-data warning. With `AGENT_MAX_STEPS=2` the forced answer did the math itself again → ₲ 450.000 (wrong): the forced final step can break the golden rule; the price guardrail is lesson 09. Material for lesson 05 trajectory evals.
- v0.4.1 fixes after a manual run: (1) on a forced last step qwen3 wrote `<tool_call>{...}</tool_call>` as plain text → new stopReason `leaked-tool-call`, empty `text` + `rawText`, Spanish fallback in the chat; (2) "un momento..." with no tool call → system prompt rule 9 (never announce a search); (3) one getCardPromotions call per weekday until max-steps → `day` description says "omit it to get all days in ONE call" and the prompt no longer pushes today's weekday as a default filter. Re-run: "¿qué día me conviene?" → 1 call without day, 2 steps. Still open: "¿cuánto pago en el súper?" (no day mentioned) still filters day: monday, and the sample-data warning is still skipped. Lesson 03 evals still 33/33.
- Lesson 05 decision: judge stays 100% local (no Claude/hosted judge for now). Default judge = the agent model; a different family (e.g. gemma3:12b) is the planned upgrade. Results stay as JSON files; SQLite (`node:sqlite`) is a possible Part 3 extension.
- Lesson 05 first baseline (15/30) was partly an EXAM bug: the restaurants case rejected a correct answer and a negative judge statement ("does NOT claim...") confused the judge. Fixed both; lesson: check whether the agent or the eval failed before fixing anything.
- Lesson 05 baseline-v2 (qwen3:14b, think=false, temp 0.2, max 6 steps, judge qwen3:14b): 18/30 trials (60%), 6/10 cases; rules trajectory 92% · answer 93% · judge 81%. File: `evals/results/2026-12-07T21-01-45-agent-baseline-v2.json` (git-ignored, local only).
- Real failures in baseline-v2 (all 3/3, consistent): `ac-4m-installments` never calls calculateFinalPrice (mental math, golden rule broken); `best-day-*` still filters `day: monday` instead of comparing days (the v0.4.1 description fix is not enough); `super-600k-cap` never warns the data are sample data.
- Lesson 05b (mini session, v0.5.1) fixed the 3 baseline failures, preferring CODE over prompts: (1) the sample-data notice is added by `src/answer.ts` (chat + evals grade what the user sees), prompt rule removed; (2) a hint asking to "call again without day" was read and ignored, so getCardPromotions now returns `otherDaysPromotions` when a day filter hides promos; (3) getCardPromotions takes an optional `price` and returns `priceWithPromo` per promo (same calculator code). Side effects caught by the full exam: the new `price` field made the model send `price: 0` and ask for a price on an unrelated question (fixed in the field description), and answers dropped the 12 installments (prompt rule). Prompt also asks to open with the direct answer.
- Lesson 05b exam changes (each after reading a CORRECT answer that failed): `anyOf` trajectory rule so both price paths count; removed `notContains: 'sin tope'` (the Saturday promo really has no cap) and "mentions another day"; `day: absent` → outcome rules.
- After fixes (same settings as baseline-v2): 28/30 trials (93%), 9/10 cases; rules trajectory 100% · answer 100% · judge 93%. The 2 fails are JUDGE errors (`no-price-asks`: the answer asks "¿Cuánto cuesta?" and the judge said it didn't) → validating the judge with another model (gemma3:12b) is worth doing. Lesson 03 evals: 33/33. File: `evals/results/2026-12-07T21-55-49-agent-after-fixes-final.json`.
