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
