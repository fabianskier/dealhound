// Reads configuration from environment variables (loaded from .env by `node --env-file`).
// We validate with Zod so a typo in .env fails loudly at startup instead of
// producing a confusing network error three calls later.
import { z } from 'zod';

const EnvSchema = z.object({
  OLLAMA_BASE_URL: z.url().default('http://localhost:11434'),
  OLLAMA_MODEL: z.string().min(1).default('qwen3:14b'),
  OLLAMA_EMBED_MODEL: z.string().min(1).default('nomic-embed-text'),
  OLLAMA_NUM_CTX: z.coerce.number().int().positive().default(16384),
  OLLAMA_THINK: z.stringbool().default(false),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid configuration in .env:\n' + z.prettifyError(parsed.error));
  process.exit(1);
}

export const config = {
  ollamaBaseUrl: parsed.data.OLLAMA_BASE_URL,
  model: parsed.data.OLLAMA_MODEL,
  embedModel: parsed.data.OLLAMA_EMBED_MODEL,
  numCtx: parsed.data.OLLAMA_NUM_CTX,
  think: parsed.data.OLLAMA_THINK,
} as const;
