// A throwaway data folder for evals and tests. Since lesson 06 the agent can
// WRITE files (cards, shopping list, price history): a model under test must
// never touch my real data/, and every trial must start from the same files,
// or a card added in trial 1 would change the result of trial 2.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { readJsonLines, readText, writeJson, writeTextAtomic } from '../storage/files.ts';
import { CardSchema, loadCards, type Card } from '../tools/cards.ts';
import { appendPrice, PriceEntrySchema, type PriceEntry } from '../tools/price-history.ts';
import { parseList } from '../tools/shopping-list.ts';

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

// --- Snapshots: what the files say after a run ------------------------------------

// For a write tool the real OUTCOME is in the files, not in the answer: "listo,
// lo guardé" proves nothing if nothing was saved. The runner snapshots the
// sandbox before and after each trial, and state rules grade the difference.
export interface DataSnapshot {
  cardIds: string[];
  pending: string[]; // shopping list items not bought yet
  prices: PriceEntry[];
  files: Record<string, string | null>; // raw content, for "unchanged"
}

const FILES = ['cards.json', 'shopping-list.md', 'price-history.jsonl'];

export async function snapshot(dataDir: string): Promise<DataSnapshot> {
  const files: Record<string, string | null> = {};
  for (const name of FILES) files[name] = await readText(dataDir, name);
  return {
    cardIds: (await loadCards(dataDir)).map((card) => card.id),
    pending: parseList(files['shopping-list.md'] ?? '').filter((item) => !item.done).map((item) => item.text),
    prices: (await readJsonLines(dataDir, 'price-history.jsonl', PriceEntrySchema)).entries,
    files,
  };
}
