// Unit tests for the card tools. Each test copies data/cards.json into its own
// temp folder: my real cards file is never modified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_DATA_DIR } from '../storage/files.ts';
import { addCard, loadCards, removeCard } from './cards.ts';

async function tempDataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dealhound-cards-'));
  await copyFile(join(DEFAULT_DATA_DIR, 'cards.json'), join(dir, 'cards.json'));
  return dir;
}

test('addCard saves a new card with a generated id and a canonical tier', async () => {
  const dataDir = await tempDataDir();
  const r = await addCard({ bank: 'Continental', brand: 'Visa', tier: 'platinum', type: 'credit' }, { dataDir });
  assert.equal(r.added, true);
  assert.deepEqual(r.card, {
    id: 'continental-visa-platinum-credit', bank: 'Continental', brand: 'Visa', tier: 'Platinum', type: 'credit',
  });
  assert.deepEqual((await loadCards(dataDir)).map((c) => c.id), ['itau-mc-black', 'continental-visa-platinum-credit']);
});

test('addCard is idempotent: same card again (other accents/case) changes nothing', async () => {
  const dataDir = await tempDataDir();
  const r = await addCard({ bank: 'itau', brand: 'Mastercard', tier: 'BLACK', type: 'credit' }, { dataDir });
  assert.equal(r.added, false);
  assert.match(r.reason ?? '', /itau-mc-black/);
  assert.equal((await loadCards(dataDir)).length, 1);
});

test('removeCard removes by id, and an unknown id is reported, not thrown', async () => {
  const dataDir = await tempDataDir();
  const missing = await removeCard({ cardId: 'itau-black' }, { dataDir });
  assert.equal(missing.removed, false);
  assert.equal(missing.cards.length, 1);

  const r = await removeCard({ cardId: 'itau-mc-black' }, { dataDir });
  assert.equal(r.removed, true);
  assert.deepEqual(await loadCards(dataDir), []);
});

test('rewriting the file keeps the _comment note', async () => {
  const dataDir = await tempDataDir();
  await addCard({ bank: 'ueno', brand: 'Visa', tier: 'Classic', type: 'debit' }, { dataDir });
  const raw = JSON.parse(await readFile(join(dataDir, 'cards.json'), 'utf8'));
  assert.equal(typeof raw._comment, 'string');
});

test('a missing cards file means no cards yet (first run)', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dealhound-cards-'));
  assert.deepEqual(await loadCards(dataDir), []);
});
