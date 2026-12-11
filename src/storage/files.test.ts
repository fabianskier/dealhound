// Unit tests for the storage layer. Each test gets its own temp folder:
// the real `data/` folder is never touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { appendJsonLine, dataPath, readJson, readJsonLines, readText, writeJson } from './files.ts';

const tempDir = () => mkdtemp(join(tmpdir(), 'dealhound-files-'));
const Item = z.object({ name: z.string().min(1), qty: z.number().int().positive() });

test('dataPath refuses names that escape the data directory', async () => {
  const dir = await tempDir();
  assert.equal(dataPath(dir, 'cards.json'), join(dir, 'cards.json'));
  assert.equal(dataPath(dir, 'cache/promos.json'), join(dir, 'cache', 'promos.json'));
  for (const bad of ['../.env', '../../etc/passwd', '/etc/passwd', '.', 'cache/../../x']) {
    assert.throws(() => dataPath(dir, bad), /outside the data directory/, bad);
  }
});

test('missing files are not errors: readText → null, readJson → fallback', async () => {
  const dir = await tempDir();
  assert.equal(await readText(dir, 'nope.md'), null);
  assert.deepEqual(await readJson(dir, 'nope.json', z.array(Item), []), []);
});

test('writeJson validates before writing and round-trips', async () => {
  const dir = await tempDir();
  await writeJson(dir, 'list.json', z.array(Item), [{ name: 'arroz', qty: 2 }]);
  assert.deepEqual(await readJson(dir, 'list.json', z.array(Item), []), [{ name: 'arroz', qty: 2 }]);

  await assert.rejects(
    writeJson(dir, 'list.json', z.array(Item), [{ name: '', qty: 0 }]),
    /Refusing to write list\.json/,
  );
  // The bad write left the previous content intact, and no temp files behind.
  assert.deepEqual(await readJson(dir, 'list.json', z.array(Item), []), [{ name: 'arroz', qty: 2 }]);
  assert.deepEqual(await readdir(dir), ['list.json']);
});

test('readJson reports broken JSON and wrong shapes with the file name', async () => {
  const dir = await tempDir();
  await writeFile(join(dir, 'broken.json'), '{ not json');
  await assert.rejects(readJson(dir, 'broken.json', Item, { name: 'x', qty: 1 }), /broken\.json is not valid JSON/);
  await writeFile(join(dir, 'shape.json'), '{"name": "arroz"}');
  await assert.rejects(readJson(dir, 'shape.json', Item, { name: 'x', qty: 1 }), /shape\.json has an invalid shape/);
});

test('JSON Lines: appends, and a broken last line is skipped, not fatal', async () => {
  const dir = await tempDir();
  await appendJsonLine(dir, 'log.jsonl', Item, { name: 'arroz', qty: 1 });
  await appendJsonLine(dir, 'log.jsonl', Item, { name: 'leche', qty: 3 });
  await appendFile(join(dir, 'log.jsonl'), '{"name": "pan", "qt'); // simulated crash mid-append

  const { entries, skipped } = await readJsonLines(dir, 'log.jsonl', Item);
  assert.deepEqual(entries.map((e) => e.name), ['arroz', 'leche']);
  assert.equal(skipped, 1);
});
