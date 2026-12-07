# DealHound progress

## Current lesson
03 Single-turn evals: done (waiting to start lesson 04)

## Done
- Setup: the Air reaches Ollama on the Pro (Ollama 0.40.21, qwen3:14b at ~20 tok/s).
- Stack: Node 26 (native TS type stripping, `--env-file`), `ai` 7.1.1, `ai-sdk-ollama` 4.7.0, Zod 4, TypeScript 7 (typecheck only).
- Config validated with Zod (`src/config.ts`), single provider entry point (`src/model.ts`), smoke test (`npm run hello`).
- My cards in `data/cards.json`.
- Lesson 01: system prompt builder (`src/prompts/system.ts`, pure function + Zod-validated cards) and interactive chat with hand-owned history (`npm run chat`, `/reset`, `/prompt`, `/exit`).
- Lesson 02: tools over fake sample promos (`data/sample/promotions.json`): `getCardPromotions` and `calculateFinalPrice` (pure functions + Zod schemas), tool menu without `execute` + our own dispatcher (`src/tools/index.ts`), one round of tool calling in the chat, and `npm run raw` to see Ollama's raw `/api/chat` JSON.
- Lesson 03: unit tests for the tool functions (`npm test`) and single-turn evals of the model's first decision (`npm run eval`): 11 cases with frozen dates (`src/evals/cases.ts`), a pure-code grader (`checks.ts`) and a runner that saves each run to `evals/results/` (git-ignored).

## Pending
- Lesson 04: the hand-written agent loop (call → run tools → append → repeat, with a max step limit).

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
