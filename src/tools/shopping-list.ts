// My shopping list: data/shopping-list.md, a plain Markdown checklist that I
// can also open and edit by hand:
//
//   # Shopping list
//   - [ ] Aire acondicionado 12.000 BTU
//   - [ ] Arroz 5 kg
//   - [x] Leche            ← checked by hand: bought
//
// Markdown, not JSON, because a HUMAN edits this file too. That has two
// consequences for the code:
//   1. Parsing is tolerant: "- item", "* item", "- [ ] item", "- [x] item" all
//      count; any other line (titles, notes) is ignored, never an error.
//   2. Edits are SURGICAL: we add or delete item lines and keep every other
//      line exactly as I wrote it. Regenerating the file would erase my notes.
//
// The logic is pure (text in → text out) and the tools are thin async wrappers.
import { z } from 'zod';
import { normalize } from './promotions.ts';
import { readText, writeTextAtomic } from '../storage/files.ts';
import type { StorageContext } from './cards.ts';

const LIST_FILE = 'shopping-list.md';
const NEW_FILE = '# Shopping list\n\n';

// --- Tool inputs ------------------------------------------------------------------

const ItemText = z.string().trim().min(1).max(100);

// One tool for both directions: "agregá arroz y sacá la leche" is ONE call.
// Arrays are capped so a confused model can't dump 500 items in one go.
export const UpdateShoppingListInput = z.object({
  add: z.array(ItemText).max(20).optional()
    .describe('Items to add, in the user\'s words, one product per entry (e.g. ["arroz 5 kg", "aire 12.000 BTU"]).'),
  remove: z.array(ItemText).max(20).optional()
    .describe('Items to remove (bought or no longer wanted). A short name is enough, e.g. "arroz".'),
});
export type UpdateShoppingListInput = z.infer<typeof UpdateShoppingListInput>;

export const GetShoppingListInput = z.object({});

// --- Pure logic ---------------------------------------------------------------

export interface ListItem {
  text: string;
  done: boolean;
  line: number; // index in the file's lines, so edits can touch only that line
}

// "- [ ] Arroz", "* [x] Leche", "- Pan" → items. Everything else is ignored.
const ITEM_LINE = /^\s*[-*]\s+(?:\[( |x|X)\]\s+)?(.+?)\s*$/;

export function parseList(markdown: string): ListItem[] {
  const items: ListItem[] = [];
  markdown.split('\n').forEach((raw, line) => {
    const match = ITEM_LINE.exec(raw);
    if (match) items.push({ text: match[2]!, done: (match[1] ?? ' ').toLowerCase() === 'x', line });
  });
  return items;
}

// Which item does "arroz" mean? First an exact match (accents and case
// ignored), then a UNIQUE partial match ("arroz" → "Arroz 5 kg"). Two partial
// matches ("leche" → "Leche entera", "Leche descremada") is ambiguous: we
// delete nothing and report both, so the model can ask which one.
function findItem(items: ListItem[], query: string): ListItem[] {
  const q = normalize(query);
  const exact = items.filter((item) => normalize(item.text) === q);
  if (exact.length > 0) return exact.slice(0, 1);
  return items.filter((item) => normalize(item.text).includes(q));
}

export function applyChanges(markdown: string, input: UpdateShoppingListInput) {
  const lines = markdown.split('\n');
  const items = parseList(markdown);
  const report = {
    added: [] as string[],
    alreadyOnList: [] as string[],
    removed: [] as string[],
    notFound: [] as string[],
    ambiguous: [] as { query: string; matches: string[] }[],
  };

  // Removals first, by line number. Lines are blanked now and dropped at the
  // end, so the line numbers of the other items stay valid meanwhile.
  const dropped = new Set<number>();
  for (const query of input.remove ?? []) {
    const matches = findItem(items.filter((item) => !dropped.has(item.line)), query);
    if (matches.length === 0) report.notFound.push(query);
    else if (matches.length > 1) report.ambiguous.push({ query, matches: matches.map((m) => m.text) });
    else {
      dropped.add(matches[0]!.line);
      report.removed.push(matches[0]!.text);
    }
  }

  // IDEMPOTENT adds: an item already pending (exact match) is not duplicated.
  const pending = items.filter((item) => !item.done && !dropped.has(item.line)).map((item) => normalize(item.text));
  const newLines: string[] = [];
  for (const text of input.add ?? []) {
    if (pending.includes(normalize(text))) {
      report.alreadyOnList.push(text);
      continue;
    }
    pending.push(normalize(text));
    newLines.push(`- [ ] ${text}`);
    report.added.push(text);
  }

  // New items go right after the last item (or at the end of the file), so a
  // note I wrote BELOW the list stays below it.
  let kept = lines.filter((_, i) => !dropped.has(i));
  const lastItemLine = parseList(kept.join('\n')).at(-1)?.line;
  if (lastItemLine !== undefined) {
    kept.splice(lastItemLine + 1, 0, ...newLines);
  } else if (newLines.length > 0) {
    // No items yet: append after the existing text (title, notes), separated
    // by one blank line, as Markdown expects.
    const text = withoutTrailingBlankLines(kept);
    kept = [...text, ...(text.length > 0 ? [''] : []), ...newLines];
  }

  return { markdown: ensureTrailingNewline(kept.join('\n')), report };
}

function withoutTrailingBlankLines(lines: string[]): string[] {
  let end = lines.length;
  while (end > 0 && lines[end - 1]!.trim() === '') end--;
  return lines.slice(0, end);
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith('\n') ? text : `${text}\n`;
}

// What the model sees: only text + done. Line numbers are an internal detail.
function view(markdown: string) {
  const items = parseList(markdown);
  return {
    pending: items.filter((item) => !item.done).map((item) => item.text),
    done: items.filter((item) => item.done).map((item) => item.text),
  };
}

// --- Tools ------------------------------------------------------------------------

export async function getShoppingList(ctx: StorageContext) {
  const markdown = (await readText(ctx.dataDir, LIST_FILE)) ?? '';
  return { file: LIST_FILE, ...view(markdown) };
}

export async function updateShoppingList(input: UpdateShoppingListInput, ctx: StorageContext) {
  const before = (await readText(ctx.dataDir, LIST_FILE)) ?? NEW_FILE;
  const { markdown, report } = applyChanges(before, input);
  // Nothing changed (only repeats / not found): don't touch the file at all.
  if (markdown !== ensureTrailingNewline(before)) {
    await writeTextAtomic(ctx.dataDir, LIST_FILE, markdown);
  }
  return { ...report, list: view(markdown) };
}
