# DealHound progress

## Current lesson
01 Intro to agents: done (waiting to start lesson 02)

## Done
- Setup: the Air reaches Ollama on the Pro (Ollama 0.40.21, qwen3:14b at ~20 tok/s).
- Stack: Node 26 (native TS type stripping, `--env-file`), `ai` 7.1.1, `ai-sdk-ollama` 4.7.0, Zod 4, TypeScript 7 (typecheck only).
- Config validated with Zod (`src/config.ts`), single provider entry point (`src/model.ts`), smoke test (`npm run hello`).
- My cards in `data/cards.json`.
- Lesson 01: system prompt builder (`src/prompts/system.ts`, pure function + Zod-validated cards) and interactive chat with hand-owned history (`npm run chat`, `/reset`, `/prompt`, `/exit`).

## Pending
- Lesson 02: tool calling over sample data (`getCardPromotions`, `calculateFinalPrice`). Ask about hard mode first.

## Notes / decisions
- Provider: `ai-sdk-ollama` (official Ollama client, native `num_ctx`/`think`). Alternative: `ollama-ai-provider-v2`.
- AI SDK 7: system prompt goes in `instructions`, not `system`; `{role:'system'}` in `messages` is rejected by default.
- `OLLAMA_THINK=false` by default (speed). Revisit in lessons 02/04 for tool-calling quality.
- Versioning: 0.x while learning; each finished lesson bumps the minor version (lesson 01 → 0.1.0) and gets a `lesson-NN` tag.
