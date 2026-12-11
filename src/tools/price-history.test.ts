// Unit tests for the price history, on a temp folder with a fixed "today".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendPrice, getPriceHistory, recordPrice, RecordPriceInput } from './price-history.ts';

const today = '2026-12-07';

async function seeded() {
  const dataDir = await mkdtemp(join(tmpdir(), 'dealhound-prices-'));
  const ctx = { dataDir, today };
  const seen = (product: string, store: string, priceGs: number, seenAt: string) =>
    appendPrice({ product, store, priceGs, seenAt, source: 'user' }, ctx);
  await seen('Aire acondicionado 12.000 BTU', 'Gonzalez Gimenez', 3_900_000, '2026-10-01');
  await seen('Aire acondicionado 12.000 BTU', 'Bristol', 3_650_000, '2026-12-01');
  await seen('Aire acondicionado 18.000 BTU', 'Bristol', 5_200_000, '2026-12-01');
  await seen('Arroz 5 kg', 'Stock', 32_500, '2026-12-05');
  return ctx;
}

test('recordPrice stamps today and source "user" (the model sends neither) and appends', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dealhound-prices-'));
  const r = await recordPrice({ product: 'yerba 1 kg', store: 'Tupi', priceGs: 28_000 }, { dataDir, today });
  assert.deepEqual(r.entry, {
    product: 'yerba 1 kg', store: 'Tupi', priceGs: 28_000, seenAt: today, source: 'user', price: '₲ 28.000',
  });
  await recordPrice({ product: 'yerba 1 kg', store: 'Stock', priceGs: 27_000 }, { dataDir, today });
  const lines = (await readFile(join(dataDir, 'price-history.jsonl'), 'utf8')).trim().split('\n');
  assert.equal(lines.length, 2);
});

test('the input schema rejects "1.250.000" misread as 1.25 or as a string', () => {
  assert.equal(RecordPriceInput.safeParse({ product: 'tv', store: 'x', priceGs: 1.25 }).success, false);
  assert.equal(RecordPriceInput.safeParse({ product: 'tv', store: 'x', priceGs: '1.250.000' }).success, false);
  assert.equal(RecordPriceInput.safeParse({ product: 'tv', store: 'x', priceGs: 1_250_000 }).success, true);
});

test('search matches all query words, "12000" = "12.000", newest first, cheapest by code', async () => {
  const ctx = await seeded();
  const r = await getPriceHistory({ product: 'aire 12000 btu' }, ctx);
  assert.equal(r.count, 2); // not the 18.000 BTU one
  assert.deepEqual(r.entries.map((e) => e.store), ['Bristol', 'Gonzalez Gimenez']);
  assert.equal(r.cheapest?.price, '₲ 3.650.000');
});

test('old prices are flagged stale with their age in days', async () => {
  const ctx = await seeded();
  const r = await getPriceHistory({ product: 'aire 12.000', store: 'gonzalez gimenez' }, ctx);
  assert.equal(r.count, 1);
  assert.equal(r.entries[0]?.ageDays, 67);
  assert.equal(r.entries[0]?.stale, true);
});

test('no match → count 0, no cheapest; broken lines are skipped and reported', async () => {
  const ctx = await seeded();
  await appendFile(join(ctx.dataDir, 'price-history.jsonl'), '{"product": "tv", "sto');
  const r = await getPriceHistory({ product: 'heladera' }, ctx);
  assert.equal(r.count, 0);
  assert.equal(r.cheapest, undefined);
  assert.equal(r.skippedBrokenLines, 1);
});
