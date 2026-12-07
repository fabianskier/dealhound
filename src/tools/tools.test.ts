// Unit tests for the tool FUNCTIONS (no model involved). These are deterministic:
// they pass every time or fail every time. Model behaviour is measured
// separately, as pass RATES, by the evals in src/evals/.
//
// Run: npm test   (Node's built-in runner finds every *.test.ts file)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Card } from '../prompts/system.ts';
import { executeToolCall, type ToolContext } from './index.ts';
import { calculateFinalPrice, formatGs } from './price.ts';
import { getCardPromotions, loadPromotions } from './promotions.ts';

const myCard: Card = { id: 'itau-mc-black', bank: 'Itaú', brand: 'Mastercard', tier: 'Black', type: 'credit' };
const data = await loadPromotions();
// A fixed date keeps "active"/"expired" stable no matter when the tests run.
const today = '2026-12-07'; // a Monday

// --- calculateFinalPrice ------------------------------------------------------

test('cap applies: 25% of ₲ 600.000 capped at ₲ 100.000 → ₲ 500.000 (not ₲ 450.000)', () => {
  const r = calculateFinalPrice({ price: 600_000, discountPct: 25, cap: 100_000 });
  assert.equal(r.uncappedDiscount, 150_000);
  assert.equal(r.capApplied, true);
  assert.equal(r.discount, 100_000);
  assert.equal(r.finalPrice, 500_000);
  assert.equal(r.effectivePct, 16.7);
});

test('cap not reached: the full percentage applies', () => {
  const r = calculateFinalPrice({ price: 300_000, discountPct: 25, cap: 100_000 });
  assert.equal(r.capApplied, false);
  assert.equal(r.finalPrice, 225_000);
});

test('discount exactly equal to the cap is not "cap applied"', () => {
  const r = calculateFinalPrice({ price: 400_000, discountPct: 25, cap: 100_000 });
  assert.equal(r.capApplied, false);
  assert.equal(r.finalPrice, 300_000);
});

test('no cap (null or omitted) means no limit', () => {
  assert.equal(calculateFinalPrice({ price: 600_000, discountPct: 20, cap: null }).finalPrice, 480_000);
  assert.equal(calculateFinalPrice({ price: 600_000, discountPct: 20 }).finalPrice, 480_000);
});

test('rounds to whole guaraníes', () => {
  assert.equal(calculateFinalPrice({ price: 99_999, discountPct: 15 }).discount, 15_000);
});

test('formats amounts the Paraguayan way', () => {
  assert.equal(formatGs(1_250_000), '₲ 1.250.000');
  assert.equal(calculateFinalPrice({ price: 600_000, discountPct: 25, cap: 100_000 }).formatted.finalPrice, '₲ 500.000');
});

// --- getCardPromotions --------------------------------------------------------

test('bank filter ignores accents and case', () => {
  const r = getCardPromotions({ bank: ' ITAU ', category: 'supermarket' }, { data, cards: [myCard], today });
  assert.deepEqual(r.promotions.map((p) => p.id), ['itau-black-super-mon']);
});

test('a card only qualifies if bank, brand, tier and type all match', () => {
  const r = getCardPromotions({ category: 'supermarket' }, { data, cards: [myCard], today });
  const byId = Object.fromEntries(r.promotions.map((p) => [p.id, p.userCardsThatQualify]));
  assert.deepEqual(byId['itau-black-super-mon'], ['itau-mc-black']);
  assert.deepEqual(byId['continental-super-tue'], []); // Continental Visa: not my card
});

test('validity status is computed from the date', () => {
  const r = getCardPromotions({ category: 'pharmacy' }, { data, cards: [myCard], today });
  assert.equal(r.promotions[0]?.status, 'expired');
});

test('day filter includes promos valid every day', () => {
  const r = getCardPromotions({ day: 'sunday' }, { data, cards: [myCard], today });
  assert.deepEqual(r.promotions.map((p) => p.id).sort(), ['continental-electronics-18x', 'ueno-restaurants-sun']);
});

test('results are flagged as sample data', () => {
  assert.equal(getCardPromotions({}, { data, cards: [], today }).isSampleData, true);
});

// --- executeToolCall (the dispatcher) -----------------------------------------

const ctx: ToolContext = { promotions: data, cards: [myCard], now: new Date('2026-12-07T12:00:00-03:00') };

test('dispatcher turns bad input into an error result instead of throwing', () => {
  const r = executeToolCall({ toolCallId: '1', toolName: 'getCardPromotions', input: { day: 'lunes' } }, ctx);
  assert.equal(r.output.type, 'error-text');
});

test('dispatcher rejects unknown tools with the list of valid ones', () => {
  const r = executeToolCall({ toolCallId: '1', toolName: 'getPrices', input: {} }, ctx);
  assert.equal(r.output.type, 'error-text');
  assert.match(String('value' in r.output ? r.output.value : ''), /calculateFinalPrice/);
});

test('dispatcher passes "today" in Paraguay time to the tools', () => {
  const r = executeToolCall({ toolCallId: '1', toolName: 'getCardPromotions', input: {} }, ctx);
  assert.equal(r.output.type === 'json' && (r.output.value as { today: string }).today, '2026-12-07');
});
