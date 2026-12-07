// The ONLY place that knows we talk to Ollama. Everything else just receives a
// `LanguageModel`. Swapping host (Pro vs Air) is a .env change; swapping provider
// is a change in this file only.
import { createOllama } from 'ai-sdk-ollama';
import { config } from './config.ts';

const ollama = createOllama({ baseURL: config.ollamaBaseUrl });

export const model = ollama(config.model, {
  think: config.think,
  options: {
    // Ollama's own default context window is small; prompts longer than it are
    // silently truncated from the start (you lose the system prompt first!).
    num_ctx: config.numCtx,
  },
});

// The eval judge (lesson 05). Its own model so it can be a different family.
// No thinking: a yes/no verdict with a one-line reason doesn't need it, and it
// keeps judging fast.
export const judgeModel = ollama(config.judgeModel, {
  think: false,
  options: { num_ctx: config.numCtx },
});

// Sampling settings shared by the chat AND the evals: evals must measure the
// exact configuration the app runs with. Low temperature: we want consistent,
// factual answers, not creativity.
export const callSettings = { temperature: 0.2 } as const;
