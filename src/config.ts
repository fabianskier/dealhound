// Reads configuration from environment variables (loaded from .env by `node --env-file`).
// We validate with Zod so a typo in .env fails loudly at startup instead of
// producing a confusing network error three calls later.
import { z } from 'zod';

const EnvSchema = z.object({
  OLLAMA_BASE_URL: z.url().default('http://localhost:11434'),
  OLLAMA_MODEL: z.string().min(1).default('qwen3:14b'),
  OLLAMA_EMBED_MODEL: z.string().min(1).default('nomic-embed-text'),
  // Model that grades answers in the agent evals. Empty = same as OLLAMA_MODEL.
  // A different family (e.g. gemma3:12b) is a more independent judge.
  OLLAMA_JUDGE_MODEL: z.string().optional(),
  OLLAMA_NUM_CTX: z.coerce.number().int().positive().default(16384),
  OLLAMA_THINK: z.stringbool().default(false),
  // Max model calls per user message in the agent loop. Local models sometimes
  // get stuck calling tools forever; this is the hard stop. A normal DealHound
  // question needs 2-4 steps (search promos → compute price(s) → answer).
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(20).default(6),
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
  judgeModel: parsed.data.OLLAMA_JUDGE_MODEL || parsed.data.OLLAMA_MODEL,
  numCtx: parsed.data.OLLAMA_NUM_CTX,
  think: parsed.data.OLLAMA_THINK,
  maxSteps: parsed.data.AGENT_MAX_STEPS,
} as const;
