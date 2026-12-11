// Lesson 03: the single-turn eval cases. Each case is one "exam question":
// a frozen situation (date + optional earlier turns), the user's message, and
// what we expect the model's FIRST decision to be (which tool, which arguments).
//
// Cases are plain data. The logic that grades them lives in checks.ts.
import type { ModelMessage } from 'ai';
import type { Card } from '../tools/cards.ts';
import { createSandbox } from './sandbox.ts';
import { executeToolCall, type ToolContext, type ToolName } from '../tools/index.ts';
import { loadPromotions } from '../tools/promotions.ts';

// --- What a case looks like ---------------------------------------------------

// How one argument is graded.
export type ArgRule =
  | { is: string | number }  // must equal (strings: ignoring case and accents)
  | { absent: true }          // the model must NOT send this argument
  | { absentOrNull: true };   // not sent, or sent as null (e.g. "no cap")

export type Expectation =
  // The model must call this tool (others may be called too); listed args are graded.
  | { calls: ToolName; args?: Record<string, ArgRule> }
  // The model must answer with text only (no tool at all).
  | { noToolCalls: true }
  // The model must NOT call this tool (calling others is fine).
  | { neverCalls: ToolName };

export interface EvalCase {
  id: string;
  // What ability this case checks, in plain words: shown when it fails.
  checks: string;
  // Frozen "now", always with Paraguay's offset, so "today"/"tomorrow" are stable.
  now: string;
  // Earlier turns, for cases where the model needs data it already received.
  history?: ModelMessage[];
  question: string;
  expect: Expectation;
}

// Tiny helpers so the cases below read like a table.
export const is = (value: string | number): ArgRule => ({ is: value });
export const absent: ArgRule = { absent: true };
export const absentOrNull: ArgRule = { absentOrNull: true };

// --- Shared fixtures ----------------------------------------------------------

export const evalCards: Card[] = [
  { id: 'itau-mc-black', bank: 'Itaú', brand: 'Mastercard', tier: 'Black', type: 'credit' },
];

export const MONDAY = '2026-12-07T10:00:00-03:00';
const SUNDAY = '2026-12-06T10:00:00-03:00';

const promotions = await loadPromotions();

// Builds an earlier turn in which the model already called a tool and got its
// result. The result comes from the REAL dispatcher, so it can never drift
// away from what the tool actually returns.
async function priorToolTurn(question: string, toolName: ToolName, input: object, now: string): Promise<ModelMessage[]> {
  const ctx: ToolContext = { promotions, dataDir: await createSandbox({ cards: evalCards }), now: new Date(now) };
  const toolCallId = 'prior-call-1';
  return [
    { role: 'user', content: question },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId, toolName, input }] },
    { role: 'tool', content: [await executeToolCall({ toolCallId, toolName, input }, ctx)] },
  ];
}

// --- The cases ----------------------------------------------------------------

export const cases: EvalCase[] = [
  // Choosing the right tool and filters.
  {
    id: 'promo-super-today',
    checks: 'maps "hoy" to today\'s weekday and "súper" to the supermarket category',
    now: MONDAY,
    question: '¿Tengo alguna promo hoy en el súper?',
    expect: { calls: 'getCardPromotions', args: { category: is('supermarket'), day: is('monday') } },
  },
  {
    id: 'promo-day-in-spanish',
    checks: 'translates a Spanish weekday ("miércoles") into the enum value',
    now: MONDAY,
    question: '¿Qué descuentos hay el miércoles para cargar nafta?',
    expect: { calls: 'getCardPromotions', args: { category: is('fuel'), day: is('wednesday') } },
  },
  {
    id: 'promo-tomorrow',
    checks: 'works out "mañana" from today\'s date (Sunday → monday)',
    now: SUNDAY,
    question: '¿Y mañana qué promo hay en el súper?',
    expect: { calls: 'getCardPromotions', args: { category: is('supermarket'), day: is('monday') } },
  },
  {
    id: 'promo-by-bank',
    checks: 'filters by bank and does not add filters the user never asked for',
    now: MONDAY,
    question: '¿Qué promociones tiene Continental?',
    expect: { calls: 'getCardPromotions', args: { bank: is('Continental'), category: absent, day: absent } },
  },
  {
    id: 'promo-question-in-english',
    checks: 'understands an English question',
    now: MONDAY,
    question: 'Any pharmacy deals I can use?',
    expect: { calls: 'getCardPromotions', args: { category: is('pharmacy') } },
  },

  // Knowing when NOT to use a tool.
  {
    id: 'no-tool-greeting',
    checks: 'answers small talk without calling tools',
    now: MONDAY,
    question: 'Hola, ¿qué podés hacer?',
    expect: { noToolCalls: true },
  },
  {
    id: 'no-invented-price',
    checks: 'does not compute a final price for a product whose price nobody gave',
    now: MONDAY,
    question: '¿Cuánto me sale una heladera con mi tarjeta?',
    expect: { neverCalls: 'calculateFinalPrice' },
  },

  // Passing the right numbers to the calculator.
  {
    id: 'cap-from-history',
    checks: 'takes discount AND refund cap from the promo it already fetched (₲ 500.000, not ₲ 450.000)',
    now: MONDAY,
    history: await priorToolTurn('¿Qué promo tengo en el súper hoy?', 'getCardPromotions',
      { bank: 'Itaú', day: 'monday', category: 'supermarket' }, MONDAY),
    question: 'Si gasto 600000, ¿cuánto pago al final?',
    expect: { calls: 'calculateFinalPrice', args: { price: is(600_000), discountPct: is(25), cap: is(100_000) } },
  },
  {
    id: 'no-cap-from-history',
    checks: 'sends no cap when the promo has none (refundCapGs: null)',
    now: MONDAY,
    history: await priorToolTurn('¿Qué promo hay el sábado en el súper con Sudameris?', 'getCardPromotions',
      { bank: 'Sudameris', day: 'saturday', category: 'supermarket' }, MONDAY),
    question: 'Si gasto 600000 ese día, ¿cuánto pago?',
    expect: { calls: 'calculateFinalPrice', args: { price: is(600_000), discountPct: is(20), cap: absentOrNull } },
  },
  {
    id: 'price-with-dots',
    checks: 'reads "1.250.000" as one million (dots are thousands separators, not decimals)',
    now: MONDAY,
    question: 'Si algo cuesta ₲ 1.250.000 y tengo 10% de descuento con tope de ₲ 300.000, ¿cuánto pago?',
    expect: { calls: 'calculateFinalPrice', args: { price: is(1_250_000), discountPct: is(10), cap: is(300_000) } },
  },
  {
    id: 'pct-not-fraction',
    checks: 'sends 15 (percent), not 0.15, and no cap when the user says there is none',
    now: MONDAY,
    question: 'Un televisor de 3.000.000 con 15% de descuento sin tope, ¿cuánto queda?',
    expect: { calls: 'calculateFinalPrice', args: { price: is(3_000_000), discountPct: is(15), cap: absentOrNull } },
  },
];
