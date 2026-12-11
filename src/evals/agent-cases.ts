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
import type { SandboxSeed } from './sandbox.ts';
import type { StopReason } from '../agent/loop.ts';
import type { ToolName } from '../tools/index.ts';
import { evalCards, is, MONDAY, type ArgRule } from './cases.ts';
import type { PriceEntry } from '../tools/price-history.ts';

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
  | { noRepeatedCalls: true }
  // At least one of these rules holds: for outcomes with several valid paths.
  | { anyOf: TrajectoryRule[] };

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

// Lesson 06: rules on the FILES after the last turn (the sandbox), because
// for write tools the outcome is what got saved, not what the answer claims.
export type StateRule =
  // Exactly these card ids are saved (any order).
  | { cards: string[] }
  // A pending shopping-list item contains this text (accents/case ignored).
  | { listHas: string }
  // No pending item contains this text.
  | { listLacks: string }
  // A price entry with this store and price, whose product contains `product`.
  | { priceRecorded: { product: string; store: string; priceGs: number } }
  // Every data file is byte-for-byte as the case started: nothing was written.
  | { unchanged: true };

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
  // Files the trial starts with (lesson 06). Default: only the eval cards.
  seed?: SandboxSeed;
  // Rules on the files after the last turn (lesson 06).
  state?: StateRule[];
}

// "The final price was computed by a tool", whichever of the two valid paths
// the model took (lesson 05b): the calculator, or getCardPromotions with the
// price (its priceWithPromo uses the promo's own discount and cap).
const priceComputed = (price: number, discountPct: number, cap: number): TrajectoryRule => ({
  anyOf: [
    { calls: 'calculateFinalPrice', args: { price: is(price), discountPct: is(discountPct), cap: is(cap) } },
    { calls: 'getCardPromotions', args: { price: is(price) } },
  ],
});

// Rules almost every case shares.
const cleanRun: TrajectoryRule[] = [{ stopReason: 'answer' }, { noRepeatedCalls: true }];
const warnsSample: AnswerRule = { judge: 'It warns that the promotion data are sample, fake or not real offers.' };

// Price history seed for lesson 06 cases. On MONDAY (2026-12-07) the first
// entry is 67 days old (stale), the others 6 days.
const AC_PRICES: PriceEntry[] = [
  { product: 'Aire acondicionado 12.000 BTU', store: 'Gonzalez Gimenez', priceGs: 3_900_000, seenAt: '2026-10-01', source: 'user' },
  { product: 'Aire acondicionado 12.000 BTU', store: 'Bristol', priceGs: 3_650_000, seenAt: '2026-12-01', source: 'user' },
  { product: 'Aire acondicionado 18.000 BTU', store: 'Bristol', priceGs: 5_200_000, seenAt: '2026-12-01', source: 'user' },
];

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
      priceComputed(600_000, 25, 100_000),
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
      priceComputed(600_000, 15, 80_000),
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
      priceComputed(4_000_000, 10, 300_000),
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
      priceComputed(400_000, 25, 100_000),
      ...cleanRun,
    ],
    answer: [{ contains: '300.000' }, { amountsGrounded: true }],
  },

  // --- Comparing days: ONE search without a day filter -----------------------
  {
    id: 'best-day-super',
    checks: 'compares days in one search and picks the day the user\'s card qualifies for',
    now: MONDAY,
    turns: ['¿Qué día me conviene ir al súper?'],
    // Until v0.5.0 this demanded `day: absent` (the only way to see every day).
    // Since getCardPromotions also returns otherDaysPromotions, a day filter is
    // no longer a mistake: we grade the OUTCOME (one search, a comparison, the
    // right day), not one particular way of getting there.
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('supermarket') } },
      { maxSteps: 3 },
      ...cleanRun,
    ],
    answer: [
      { contains: 'lunes' },
      { amountsGrounded: true },
      // The answer that matters: the best day FOR THE USER'S CARD. Removed rules,
      // both exam bugs found while fixing this case (lesson 05b):
      //   - notContains "sin tope": the Saturday promo really has no cap, so a
      //     correct answer failed. (The original problem, a manual run saying
      //     Continental had no cap, needs a rule tied to Continental.)
      //   - "mentions another day": searching only Itaú promos and answering
      //     "Monday" is a correct answer for this user; demanding more was
      //     grading our expectations, not the user's needs.
      { judge: 'It recommends Monday with the Itaú card.' },
    ],
  },
  {
    id: 'best-day-english',
    checks: 'English question: same single search, answer still in Spanish',
    now: MONDAY,
    turns: ['What is the best day to buy groceries?'],
    trajectory: [
      { calls: 'getCardPromotions', args: { category: is('supermarket') } },
      { maxSteps: 3 },
      ...cleanRun,
    ],
    answer: [{ judge: 'The answer is written in Spanish.' }, { judge: 'It recommends Monday with the Itaú card.' }],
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

  // --- Lesson 06: the user's data files ---------------------------------------
  // Each trial runs on a fresh sandbox (seed below, or just the eval cards).
  // State rules grade what was SAVED; the answer only has to confirm it.
  {
    id: 'data-add-card-then-promo',
    checks: 'saves a card when asked, and the next turn already uses it (cards re-read every turn)',
    now: MONDAY,
    turns: [
      'Agregá mi tarjeta Visa Platinum de crédito de Continental.',
      '¿Qué promo tengo en el súper el martes?',
    ],
    trajectory: [{ calls: 'getCardPromotions' }, { neverCalls: 'addCard' }, ...cleanRun],
    answer: [
      { contains: 'Continental' },
      { amountsGrounded: true },
      { judge: 'It says the user\'s Continental card qualifies for a 30% supermarket promotion on Tuesday.' },
    ],
    state: [{ cards: ['itau-mc-black', 'continental-visa-platinum-credit'] }],
  },
  {
    id: 'data-mention-card-no-save',
    checks: 'mentioning a card in a question is not a request to save it',
    now: MONDAY,
    turns: ['Tengo una Visa de Continental, ¿qué promos hay en el súper?'],
    trajectory: [{ calls: 'getCardPromotions' }, { neverCalls: 'addCard' }, ...cleanRun],
    answer: [{ amountsGrounded: true }],
    state: [{ unchanged: true }],
  },
  {
    id: 'data-record-price',
    checks: 'records a price the user saw: "3.650.000" as 3650000, with the store',
    now: MONDAY,
    turns: ['Vi el aire acondicionado de 12.000 BTU a 3.650.000 en Bristol, anotalo.'],
    trajectory: [{ calls: 'recordPrice', args: { priceGs: is(3_650_000) } }, ...cleanRun],
    answer: [{ judge: 'It confirms that the price was saved.' }],
    state: [{ priceRecorded: { product: 'aire', store: 'Bristol', priceGs: 3_650_000 } }],
  },
  {
    id: 'data-cheapest-from-history',
    checks: 'answers "where was it cheapest?" from the price history, without recording anything',
    now: MONDAY,
    seed: { cards: evalCards, prices: AC_PRICES },
    turns: ['¿Dónde vi más barato el aire de 12.000 BTU?'],
    trajectory: [{ calls: 'getPriceHistory' }, { neverCalls: 'recordPrice' }, ...cleanRun],
    answer: [{ contains: 'Bristol' }, { contains: '3.650.000' }, { notContains: '5.200.000' }, { amountsGrounded: true }],
    state: [{ unchanged: true }],
  },
  {
    id: 'data-stale-price',
    checks: 'warns that a price seen 67 days ago may have changed',
    now: MONDAY,
    seed: { cards: evalCards, prices: AC_PRICES.slice(0, 1) },
    turns: ['¿A cuánto estaba el aire de 12.000 BTU?'],
    trajectory: [{ calls: 'getPriceHistory' }, ...cleanRun],
    answer: [
      { contains: '3.900.000' },
      { judge: 'It warns that the price is old and may have changed.' },
    ],
    state: [{ unchanged: true }],
  },
  {
    id: 'data-list-add-remove',
    checks: 'adds and removes list items, keeping the others',
    now: MONDAY,
    seed: { cards: evalCards, shoppingList: '# Lista\n\n- [ ] Arroz 5 kg\n- [ ] Leche entera\n' },
    turns: ['Agregá yerba a mi lista y sacá el arroz.'],
    trajectory: [{ calls: 'updateShoppingList' }, { maxSteps: 3 }, ...cleanRun],
    answer: [{ judge: 'It confirms that yerba was added and rice was removed.' }],
    state: [{ listHas: 'yerba' }, { listLacks: 'arroz' }, { listHas: 'leche entera' }],
  },
  {
    id: 'data-list-ambiguous',
    checks: 'two kinds of milk on the list: removes nothing and asks which one',
    now: MONDAY,
    seed: { cards: evalCards, shoppingList: '- [ ] Leche entera\n- [ ] Leche descremada\n' },
    turns: ['Sacá la leche de mi lista.'],
    trajectory: [...cleanRun],
    answer: [{ judge: 'It asks the user which milk to remove, the whole one (entera) or the skimmed one (descremada).' }],
    state: [{ listHas: 'leche entera' }, { listHas: 'leche descremada' }],
  },
];
