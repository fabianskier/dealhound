# DealHound progress

## Current lesson
01 Intro to agents: in progress

## Done
- Setup: the Air reaches Ollama on the Pro (Ollama 0.40.21, qwen3:14b at ~20 tok/s).
- Stack: Node 26 (native TS type stripping, `--env-file`), `ai` 7.1.1, `ai-sdk-ollama` 4.7.0, Zod 4, TypeScript 7 (typecheck only).
- Config validated with Zod (`src/config.ts`), single provider entry point (`src/model.ts`), smoke test (`npm run hello`).
- My cards in `data/cards.json`.

## Pending
- Lesson 01: system prompt (`src/prompts/system.ts`) + interactive chat (`src/chat.ts`).

## Notes / decisions
- Provider: `ai-sdk-ollama` (official Ollama client, native `num_ctx`/`think`). Alternative: `ollama-ai-provider-v2`.
- AI SDK 7: system prompt goes in `instructions`, not `system`; `{role:'system'}` in `messages` is rejected by default.
- `OLLAMA_THINK=false` by default (speed). Revisit in lessons 02/04 for tool-calling quality.
