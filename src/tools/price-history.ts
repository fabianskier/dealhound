// Price history: every price I've seen, in data/price-history.jsonl.
// JSON Lines (one JSON object per line) instead of one big JSON array:
//   - Recording a price APPENDS a line; old lines are never rewritten, so a
//     bug or a crash can't destroy the history (at worst: one broken last
//     line, which the reader skips and counts).
//   - History only grows; nothing here edits or deletes past prices.
//
// Golden rule of the domain: every price has a SOURCE and a DATE. The model
// only says what was seen (product, store, price); the code stamps when
// (today, from the context) and where it came from ("user" for now; in
// lesson 07 a web tool will append entries with the page URL).
import { z } from 'zod';
import { formatGs } from './price.ts';
import { normalize } from './promotions.ts';
import { appendJsonLine, readJsonLines } from '../storage/files.ts';

const HISTORY_FILE = 'price-history.jsonl';

// Prices older than this are reported as stale: still useful as a reference,
// but the agent must say they may have changed.
export const STALE_AFTER_DAYS = 30;
// Cap on entries returned per search: the history grows forever, the
// model's context window doesn't.
const MAX_ENTRIES = 10;

// --- Data shape ---------------------------------------------------------------

export const PriceEntrySchema = z.object({
  product: z.string().min(1),
  store: z.string().min(1),
  priceGs: z.number().int().positive(),
  seenAt: z.iso.date(),
  source: z.string().min(1), // "user" or a URL
});
export type PriceEntry = z.infer<typeof PriceEntrySchema>;

export interface HistoryContext {
  dataDir: string;
  today: string; // "YYYY-MM-DD" in Paraguay
}

// --- Tool inputs ------------------------------------------------------------------

export const RecordPriceInput = z.object({
  product: z.string().trim().min(1).max(100)
    .describe('Product as the user named it, with the useful details (e.g. "aire acondicionado 12.000 BTU").'),
  store: z.string().trim().min(1).max(60).describe('Store where the price was seen, e.g. "Stock", "Tupi".'),
  // Paraguayan "1.250.000" uses dots as thousands separators; a model may read
  // it as 1.25. Integer + a realistic minimum (₲ 100) rejects that mistake
  // with an error the model can read and fix.
  priceGs: z.number().int().min(100)
    .describe('Price in guaraníes as a plain integer without separators: "₲ 1.250.000" → 1250000.'),
});
export type RecordPriceInput = z.infer<typeof RecordPriceInput>;

export const GetPriceHistoryInput = z.object({
  product: z.string().trim().min(1).max(100)
    .describe('Product to look up; a few key words are enough (e.g. "aire 12000 BTU").'),
  store: z.string().trim().min(1).max(60).optional().describe('Only this store. Omit to compare all stores.'),
});
export type GetPriceHistoryInput = z.infer<typeof GetPriceHistoryInput>;

// --- Matching ---------------------------------------------------------------------

// "Aire Acondicionado 12.000 BTU" → ["aire", "acondicionado", "12000", "btu"].
// Thousands dots are dropped so "12.000" and "12000" are the same word.
function words(text: string): string[] {
  return normalize(text)
    .replace(/(\d)\.(?=\d{3}\b)/g, '$1')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Every word of the query must appear in the product: "aire 12000" matches
// "Aire acondicionado 12.000 BTU", but not "Aire acondicionado 18.000 BTU".
function productMatches(product: string, query: string): boolean {
  const have = new Set(words(product));
  return words(query).every((word) => have.has(word));
}

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}

// --- Tools ------------------------------------------------------------------------

// Internal: any code that saw a price records it here (the tool below today,
// the web search tool in lesson 07). Validation happens in appendJsonLine.
export function appendPrice(entry: PriceEntry, ctx: HistoryContext) {
  return appendJsonLine(ctx.dataDir, HISTORY_FILE, PriceEntrySchema, entry);
}

export async function recordPrice(input: RecordPriceInput, ctx: HistoryContext) {
  const saved = await appendPrice({ ...input, seenAt: ctx.today, source: 'user' }, ctx);
  return { recorded: true, entry: { ...saved, price: formatGs(saved.priceGs) } };
}

export async function getPriceHistory(input: GetPriceHistoryInput, ctx: HistoryContext) {
  const { entries, skipped } = await readJsonLines(ctx.dataDir, HISTORY_FILE, PriceEntrySchema);
  const matches = entries
    .filter((entry) => productMatches(entry.product, input.product))
    .filter((entry) => input.store === undefined || normalize(entry.store) === normalize(input.store))
    // Newest first; ISO dates sort correctly as strings.
    .sort((a, b) => b.seenAt.localeCompare(a.seenAt));

  // Computed by code, like promo status: date math and "which is cheapest"
  // are exactly what a 14B model gets subtly wrong.
  const describe = (entry: PriceEntry) => {
    const ageDays = daysBetween(entry.seenAt, ctx.today);
    return { ...entry, price: formatGs(entry.priceGs), ageDays, stale: ageDays > STALE_AFTER_DAYS };
  };
  const cheapest = matches.reduce<PriceEntry | undefined>(
    (best, entry) => (best === undefined || entry.priceGs < best.priceGs ? entry : best),
    undefined,
  );

  return {
    today: ctx.today,
    query: input,
    count: matches.length,
    // Absent when there's nothing to compare (JSON drops undefined).
    cheapest: cheapest && describe(cheapest),
    entries: matches.slice(0, MAX_ENTRIES).map(describe),
    // Tell the model (and me) when the list was cut or the file had bad lines.
    truncated: matches.length > MAX_ENTRIES ? `Showing the newest ${MAX_ENTRIES} of ${matches.length}.` : undefined,
    skippedBrokenLines: skipped > 0 ? skipped : undefined,
    staleAfterDays: STALE_AFTER_DAYS,
  };
}
