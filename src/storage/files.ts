// Safe, boring file access for DealHound's data files (cards, shopping list,
// price history). Every tool that touches the disk goes through here, so the
// safety rules live in ONE place:
//   1. Paths are confined to a data directory: nothing outside it is reachable.
//   2. Reads are validated with Zod: a corrupted file is reported, never guessed.
//   3. Writes are validated BEFORE touching the disk, and are atomic: a crash
//      mid-write leaves the old file intact, never half a file.
// No AI SDK here: the model never sees this module, only the tools built on it.
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

// The real data folder (`<repo>/data`). Tests and evals pass a temp folder
// instead, so they can never modify my real cards or history.
export const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../data/', import.meta.url));

// --- 1. Paths -------------------------------------------------------------------

// Resolve `name` inside `dataDir` and refuse anything that escapes it
// ("../.env", "/etc/passwd"...). Today every file name is a constant in our
// code, so this is defense in depth: it stays correct the day a name comes
// from the model or from a config file.
export function dataPath(dataDir: string, name: string): string {
  const root = resolve(dataDir);
  const full = resolve(root, name);
  const rel = relative(root, full);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`"${name}" is outside the data directory`);
  }
  return full;
}

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

// --- 2. Reads -------------------------------------------------------------------

// Raw text, or `null` if the file doesn't exist yet. A missing file is normal
// (first run: no shopping list yet); any other error is real and propagates.
export async function readText(dataDir: string, name: string): Promise<string | null> {
  try {
    return await readFile(dataPath(dataDir, name), 'utf8');
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

// JSON validated against `schema`. Missing file → `fallback`.
// Broken JSON or wrong shape → throws with the file name and the Zod details:
// the dispatcher turns that into an error result instead of feeding the
// model half-parsed data.
export async function readJson<S extends z.ZodType>(
  dataDir: string,
  name: string,
  schema: S,
  fallback: z.output<S>,
): Promise<z.output<S>> {
  const raw = await readText(dataDir, name);
  if (raw === null) return fallback;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new Error(`${name} has an invalid shape:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

// JSON Lines: one JSON object per line, for append-only logs (price history).
// A crash in the middle of an append can leave a broken LAST line; we skip
// broken lines and report how many, instead of losing the whole history.
export async function readJsonLines<S extends z.ZodType>(
  dataDir: string,
  name: string,
  schema: S,
): Promise<{ entries: z.output<S>[]; skipped: number }> {
  const raw = await readText(dataDir, name);
  const entries: z.output<S>[] = [];
  let skipped = 0;
  for (const line of (raw ?? '').split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = schema.safeParse(JSON.parse(line));
      if (parsed.success) entries.push(parsed.data);
      else skipped++;
    } catch {
      skipped++;
    }
  }
  return { entries, skipped };
}

// --- 3. Writes ------------------------------------------------------------------

// Atomic write: write a temp file next to the target, then rename it over the
// target. On the same disk, rename is all-or-nothing: readers see either the
// old file or the new one, never a half-written mix.
export async function writeTextAtomic(dataDir: string, name: string, text: string): Promise<void> {
  const target = dataPath(dataDir, name);
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

// Validate FIRST, write second: a bad value never reaches the disk, so the
// next read can't fail because of something we wrote ourselves.
export async function writeJson<S extends z.ZodType>(
  dataDir: string,
  name: string,
  schema: S,
  value: z.input<S>,
): Promise<z.output<S>> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Refusing to write ${name}:\n${z.prettifyError(parsed.error)}`);
  }
  await writeTextAtomic(dataDir, name, `${JSON.stringify(parsed.data, null, 2)}\n`);
  return parsed.data;
}

// Append one validated entry to a JSON Lines file. Appending never rewrites
// older lines, so a bug here can't destroy the existing history.
export async function appendJsonLine<S extends z.ZodType>(
  dataDir: string,
  name: string,
  schema: S,
  value: z.input<S>,
): Promise<z.output<S>> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Refusing to append to ${name}:\n${z.prettifyError(parsed.error)}`);
  }
  const target = dataPath(dataDir, name);
  await mkdir(dirname(target), { recursive: true });
  await appendFile(target, `${JSON.stringify(parsed.data)}\n`, 'utf8');
  return parsed.data;
}
