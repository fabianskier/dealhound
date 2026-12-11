// Unit tests for the agent-eval grader: no model, fixed fake runs.
// A grader with a bug gives wrong grades forever, so it gets tests too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModelMessage } from 'ai';
import type { ToolCallRecord } from '../agent/loop.ts';
import { amountsIn, gradeRun, groundedAmounts, type GradedRun } from './agent-checks.ts';
import { is } from './cases.ts';
import type { StateRule } from './agent-cases.ts';
import type { DataSnapshot } from './sandbox.ts';

const call = (step: number, toolName: string, input: unknown, repeated = false): ToolCallRecord =>
  ({ step, toolName, input, isError: repeated, repeated });

// A good run of "600.000 en el súper": search → calculate → answer.
const conversation: ModelMessage[] = [
  { role: 'user', content: 'Voy a gastar 600.000 en el súper' },
  {
    role: 'tool',
    content: [{
      type: 'tool-result', toolCallId: 'c2', toolName: 'calculateFinalPrice',
      output: { type: 'json', value: { finalPrice: 500000, discount: 100000, formatted: { finalPrice: '₲ 500.000' } } },
    }],
  },
];
const goodRun: GradedRun = {
  last: {
    text: 'Pagás ₲ 500.000 en vez de ₲ 600.000 (descuento de ₲ 100.000).',
    steps: 3,
    stopReason: 'answer',
    toolCalls: [
      call(1, 'getCardPromotions', { category: 'supermarket' }),
      call(2, 'calculateFinalPrice', { price: 600000, discountPct: 25, cap: 100000 }),
    ],
  },
  conversation,
};

test('amountsIn reads Paraguayan amounts and ignores percentages and years', () => {
  assert.deepEqual(amountsIn('₲ 1.250.000, 25% en 2026, tope 100.000'), [1_250_000, 100_000]);
});

test('groundedAmounts collects tool numbers and amounts the user typed', () => {
  const found = groundedAmounts(conversation);
  for (const n of [600_000, 500_000, 100_000]) assert.ok(found.has(n), String(n));
});

test('a good run passes every code rule; judge rules stay pending', () => {
  const verdicts = gradeRun(
    [
      { calls: 'calculateFinalPrice', args: { price: is(600000), discountPct: is(25), cap: is(100000) } },
      { order: ['getCardPromotions', 'calculateFinalPrice'] },
      { maxSteps: 4 },
      { stopReason: 'answer' },
      { noRepeatedCalls: true },
    ],
    [{ contains: '500.000' }, { notContains: '450.000' }, { amountsGrounded: true }, { judge: 'It warns...' }],
    goodRun,
  );
  assert.deepEqual(verdicts.filter((v) => v.pass === false), []);
  assert.equal(verdicts.find((v) => v.kind === 'judge')?.pass, null);
});

test('the classic mistake fails: mental math gives ₲ 450.000, an invented amount', () => {
  const bad: GradedRun = { ...goodRun, last: { ...goodRun.last, text: 'Pagás ₲ 450.000.' } };
  const failed = gradeRun([], [{ contains: '500.000' }, { notContains: '450.000' }, { amountsGrounded: true }], bad)
    .filter((v) => !v.pass).map((v) => v.reason);
  assert.deepEqual(failed, ['not found', 'found', 'not in any tool result: 450.000']);
});

test('trajectory failures: wrong order, too many steps, repeats, forced stop', () => {
  const bad: GradedRun = {
    ...goodRun,
    last: {
      ...goodRun.last,
      steps: 6,
      stopReason: 'max-steps',
      toolCalls: [
        call(1, 'calculateFinalPrice', { price: 600000, discountPct: 25 }),
        call(2, 'getCardPromotions', { day: 'monday' }),
        call(3, 'getCardPromotions', { day: 'monday' }, true),
      ],
    },
  };
  const verdicts = gradeRun(
    [
      { calls: 'calculateFinalPrice', args: { cap: is(100000) } },
      { order: ['getCardPromotions', 'calculateFinalPrice'] },
      { maxSteps: 4 },
      { stopReason: 'answer' },
      { noRepeatedCalls: true },
      { neverCalls: 'calculateFinalPrice' },
    ],
    [],
    bad,
  );
  assert.ok(verdicts.every((v) => v.pass === false), JSON.stringify(verdicts, null, 2));
  assert.equal(verdicts[0]!.reason, 'cap: expected 100000, got (absent)');
});

test('anyOf passes when one alternative holds and fails when none does', () => {
  const rule = {
    anyOf: [
      { calls: 'calculateFinalPrice' as const, args: { price: is(600000) } },
      { calls: 'getCardPromotions' as const, args: { price: is(600000) } },
    ],
  };
  const viaPromos: GradedRun = { ...goodRun, last: { ...goodRun.last, toolCalls: [call(1, 'getCardPromotions', { price: 600000 })] } };
  const neither: GradedRun = { ...goodRun, last: { ...goodRun.last, toolCalls: [call(1, 'getCardPromotions', {})] } };
  assert.equal(gradeRun([rule], [], goodRun)[0]!.pass, true);
  assert.equal(gradeRun([rule], [], viaPromos)[0]!.pass, true);
  assert.equal(gradeRun([rule], [], neither)[0]!.pass, false);
});

// --- State rules (lesson 06) ----------------------------------------------------

const before: DataSnapshot = {
  cardIds: ['itau-mc-black'],
  pending: ['Arroz 5 kg', 'Leche entera'],
  prices: [],
  files: { 'cards.json': 'A', 'shopping-list.md': 'B', 'price-history.jsonl': null },
};
const after: DataSnapshot = {
  cardIds: ['continental-visa-platinum-credit', 'itau-mc-black'],
  pending: ['Leche entera', 'yerba'],
  prices: [{ product: 'Aire 12.000 BTU', store: 'Bristol', priceGs: 3_650_000, seenAt: '2026-12-07', source: 'user' }],
  files: { 'cards.json': 'A2', 'shopping-list.md': 'B2', 'price-history.jsonl': 'C' },
};
const stateOf = (rules: StateRule[], run: GradedRun = { ...goodRun, before, after }) =>
  gradeRun([], [], run, rules).map((v) => v.pass);

test('state rules read the files after the run', () => {
  assert.deepEqual(stateOf([
    { cards: ['itau-mc-black', 'continental-visa-platinum-credit'] }, // any order
    { listHas: 'YERBA' },
    { listLacks: 'arroz' },
    { priceRecorded: { product: 'aire', store: 'bristol', priceGs: 3_650_000 } },
  ]), [true, true, true, true]);
  assert.deepEqual(stateOf([
    { cards: ['itau-mc-black'] },
    { listLacks: 'leche' },
    { priceRecorded: { product: 'aire', store: 'Bristol', priceGs: 365 } },
  ]), [false, false, false]);
});

test('"unchanged" compares raw files; no snapshot means fail, not pass', () => {
  assert.deepEqual(stateOf([{ unchanged: true }], { ...goodRun, before, after: before }), [true]);
  const [changed] = gradeRun([], [], { ...goodRun, before, after }, [{ unchanged: true }]);
  assert.equal(changed?.reason, 'changed: cards.json, shopping-list.md, price-history.jsonl');
  assert.deepEqual(stateOf([{ unchanged: true }], goodRun), [false]);
});
