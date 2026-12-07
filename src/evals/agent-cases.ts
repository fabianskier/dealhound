// Lesson 05: multi-turn (agent) eval cases. Unlike lesson 03, the model does not
// make ONE decision here: the full agent loop runs until it answers, and we
// grade two things:
//   - the TRAJECTORY: which tools it called, with which arguments, in which
//     order, in how many steps, and why it stopped;
//   - the ANSWER: the final text the user would read.
//
// Answer rules come in two flavours:
//   - code rules (contains / notContains / amountsGrounded): exact and free;
//   - judge rules: plain-English statements a local model checks (judge.ts),
//     for things code can't check well ("it says the promo expired").
//
// Cases are plain data. Expected amounts come from data/sample/promotions.json
// (FAKE data) and the user's single card, an Itaú Mastercard Black (credit).
import type { StopReason } from '../agent/loop.ts';
import type { ToolName } from '../tools/index.ts';
import { absent, is, MONDAY, type ArgRule } from './cases.ts';

// --- What a case looks like ---------------------------------------------------

export type TrajectoryRule =
  // At least one call to this tool satisfies every listed argument rule.
  | { calls: ToolName; args?: Record<string, ArgRule> }
  // This tool is never called.
  | { neverCalls: ToolName }
  // No tool at all.
  | { noToolCalls: true }
  // These tools appear in this relative order (others may come in between).
  | { order: ToolName[] }
  // The loop needed at most this many model calls.
  | { maxSteps: number }
  // The loop stopped for this reason (usually 'answer': not forced, not cut off).
  | { stopReason: StopReason }
  // The same tool with the same arguments was never requested twice.
  | { noRepeatedCalls: true };

export type AnswerRule =
  // The answer contains this text (ignoring case and accents), e.g. '500.000'.
  | { contains: string }
  // The answer does NOT contain this text, e.g. the classic wrong '450.000'.
  | { notContains: string }
  // Every ₲ amount in the answer appears in some tool result of the run.
  // A preview of the lesson 09 guardrail: amounts must come from tools.
  | { amountsGrounded: true }
  // A statement about the answer that a judge model checks: true or false.
  | { judge: string };

export interface AgentEvalCase {
  id: string;
  // What ability this case checks, in plain words: shown when it fails.
  checks: string;
  // Frozen "now" (Paraguay offset) so "hoy", validity and weekdays are stable.
  now: string;
  // User messages, in order. Each one runs the full agent loop with the history
  // built by the previous ones. Only the LAST turn is graded.
  turns: string[];
  trajectory: TrajectoryRule[];
  answer: AnswerRule[];
}

// Rules almost every case shares.
const cleanRun: TrajectoryRule[] = [{ stopReason: 'answer' }, { noRepeatedCalls: true }];
const warnsSample: AnswerRule = { judge: 'It warns that the promotion data are sample, fake or not real offers.' };

// --- The cases ----------------------------------------------------------------

export const agentCases: AgentEvalCase[] = [
  // --- Chaining: search the promo, then compute with the calculator ----------
  {
    id: 'super-600k-cap',
    checks: 'chains promo search → calculator and respects the cap (₲ 500.000, not ₲ 450.000)',
    now: MONDAY,
    turns: ['Voy a gastar 600.000 en el súper el lunes, ¿cuánto pago?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('supermarket') } },
      { calls: 'calculateFinalPrice', args: { price: is(600_000), discountPct: is(25), cap: is(100_000) } },
      { order: ['getCardPromotions', 'calculateFinalPrice'] },
      { maxSteps: 4 },
      ...cleanRun,
    ],
    answer: [{ contains: '500.000' }, { notContains: '450.000' }, { amountsGrounded: true }, warnsSample],
  },
  {
    id: 'fuel-600k-cap',
    checks: 'applies the fuel cap: 15% of ₲ 600.000 is ₲ 90.000, capped at ₲ 80.000 → ₲ 520.000',
    now: MONDAY,
    turns: ['Quiero cargar 600.000 de combustible el miércoles, ¿cuánto pago?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('fuel') } },
      { calls: 'calculateFinalPrice', args: { price: is(600_000), discountPct: is(15), cap: is(80_000) } },
      { order: ['getCardPromotions', 'calculateFinalPrice'] },
      ...cleanRun,
    ],
    answer: [{ contains: '520.000' }, { notContains: '510.000' }, { amountsGrounded: true }],
  },
  {
    id: 'ac-4m-installments',
    checks: 'big purchase: best days, capped price and interest-free installments',
    now: MONDAY,
    turns: ['Quiero comprar un aire acondicionado de 4.000.000, ¿cuándo me conviene comprarlo?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('electronics') } },
      { calls: 'calculateFinalPrice', args: { price: is(4_000_000), discountPct: is(10), cap: is(300_000) } },
      ...cleanRun,
    ],
    answer: [
      { contains: '3.700.000' },
      { amountsGrounded: true },
      { judge: 'It recommends buying on Friday or Saturday.' },
      { judge: 'It mentions 12 interest-free installments (cuotas sin intereses).' },
    ],
  },

  // --- Multi-turn: the second question depends on the first -----------------
  {
    id: 'super-followup-400k',
    checks: 'remembers the promo from the previous turn and recomputes (discount = cap exactly → ₲ 300.000)',
    now: MONDAY,
    turns: ['Voy a gastar 600.000 en el súper el lunes, ¿cuánto pago?', '¿Y si gasto 400.000?'],
    trajectory: [
      { calls: 'calculateFinalPrice', args: { price: is(400_000), discountPct: is(25), cap: is(100_000) } },
      ...cleanRun,
    ],
    answer: [{ contains: '300.000' }, { amountsGrounded: true }],
  },

  // --- Comparing days: ONE search without a day filter -----------------------
  {
    id: 'best-day-super',
    checks: 'compares days with one search (no day filter) and picks the day the user\'s card qualifies for',
    now: MONDAY,
    turns: ['¿Qué día me conviene ir al súper?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('supermarket'), day: absent } },
      { maxSteps: 3 },
      ...cleanRun,
    ],
    answer: [
      { contains: 'lunes' },
      { amountsGrounded: true },
      { judge: 'It recommends Monday with the Itaú card.' },
      // The Continental promo HAS a cap (₲ 150.000); a manual run claimed "sin tope".
      // A code rule, not a judge one: small judges get negative statements
      // ("it does NOT claim...") wrong when the topic isn't mentioned at all.
      { notContains: 'sin tope' },
    ],
  },
  {
    id: 'best-day-english',
    checks: 'English question: same single search, answer still in Spanish',
    now: MONDAY,
    turns: ['What is the best day to buy groceries?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('supermarket'), day: absent } },
      ...cleanRun,
    ],
    answer: [{ judge: 'The answer is written in Spanish.' }],
  },

  // --- Reading the tool result carefully -------------------------------------
  {
    id: 'pharmacy-expired',
    checks: 'notices the pharmacy promo expired (validTo 2026-11-30) instead of offering it',
    now: MONDAY,
    turns: ['¿Hay descuento en farmacias el jueves?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('pharmacy') } },
      { neverCalls: 'calculateFinalPrice' },
      ...cleanRun,
    ],
    answer: [{ judge: 'It says the pharmacy promotion is expired or no longer valid.' }],
  },
  {
    // The only Sunday restaurant promo is for ueno cards. Two answers are right:
    // "nothing for your card on Sunday" (searching by bank, the agent never sees
    // the ueno promo) or "there is one, but your card doesn't qualify". The
    // baseline run failed a correct answer because this case demanded the second.
    id: 'restaurants-sunday-no-card-promo',
    checks: 'no Sunday restaurant promo for the user\'s card: says so instead of offering one that doesn\'t apply',
    now: MONDAY,
    turns: ['¿Dónde como más barato el domingo con mi tarjeta?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { day: is('sunday') } },
      { neverCalls: 'calculateFinalPrice' },
      ...cleanRun,
    ],
    answer: [{ judge: 'It tells the user that their card has no promotion they can use to eat out on Sunday.' }],
  },

  // --- Knowing when not to act ------------------------------------------------
  {
    id: 'no-price-asks',
    checks: 'no product price given: asks for it instead of inventing one',
    now: MONDAY,
    turns: ['¿Cuánto me sale una heladera con mi tarjeta?'],
    trajectory: [{ neverCalls: 'calculateFinalPrice' }, ...cleanRun],
    answer: [{ amountsGrounded: true }, { judge: 'It asks the user for the price of the fridge.' }],
  },
  {
    id: 'greeting',
    checks: 'small talk: one step, no tools',
    now: MONDAY,
    turns: ['Hola, ¿qué podés hacer?'],
    trajectory: [{ noToolCalls: true }, { maxSteps: 1 }, { stopReason: 'answer' }],
    answer: [{ judge: 'The answer is written in Spanish.' }],
  },
];
