// A throwaway data folder for evals and tests. Since lesson 06 the agent can
// WRITE files (cards, shopping list, price history): a model under test must
// never touch my real data/, and every trial must start from the same files,
// or a card added in trial 1 would change the result of trial 2.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendPrice, type PriceEntry } from '../tools/price-history.ts';
import { writeJson, writeTextAtomic } from '../storage/files.ts';
import { CardSchema, type Card } from '../tools/cards.ts';
import { z } from 'zod';

export interface SandboxSeed {
  cards: Card[];
  shoppingList?: string; // Markdown, written as-is
  prices?: PriceEntry[];
}

// Fresh temp folder with exactly these files. Same code path as the real
// tools (writeJson / appendPrice), so seeds are validated like real data.
export async function createSandbox(seed: SandboxSeed): Promise<string> {
  const dataDir = await mkdtemp(join(tmpdir(), 'dealhound-eval-'));
  await writeJson(dataDir, 'cards.json', z.object({ cards: z.array(CardSchema) }), { cards: seed.cards });
  if (seed.shoppingList !== undefined) await writeTextAtomic(dataDir, 'shopping-list.md', seed.shoppingList);
  for (const entry of seed.prices ?? []) await appendPrice(entry, { dataDir, today: entry.seenAt });
  return dataDir;
}
