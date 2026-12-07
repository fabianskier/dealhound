// Tool #1: getCardPromotions. Looks up bank card promotions in the local sample file.
// This module is plain TypeScript: no AI SDK here. The model never touches this
// code; it only sees the input schema (as JSON Schema) and the returned JSON.
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { calculateFinalPrice } from './price.ts';
import type { Card } from '../prompts/system.ts';

// --- Data shape ---------------------------------------------------------------

export const WEEKDAYS = [
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
] as const;
export const Weekday = z.enum(WEEKDAYS);
export type Weekday = z.infer<typeof Weekday>;

// Closed list on purpose: the model must pick one of these, it cannot invent
// "groceries" or "super" and silently get zero results.
export const Category = z.enum([
  'supermarket', 'electronics', 'pharmacy', 'fuel', 'restaurants',
]);

const PromotionSchema = z.object({
  id: z.string().min(1),
  bank: z.string().min(1),
  // null = applies to any brand / tier / type.
  cardBrands: z.array(z.string()).nullable(),
  cardTiers: z.array(z.string()).nullable(),
  cardTypes: z.array(z.enum(['credit', 'debit'])).nullable(),
  category: Category,
  merchant: z.string().nullable(),
  days: z.array(Weekday).min(1),
  discountPct: z.number().min(0).max(100),
  refundCapGs: z.number().int().positive().nullable(),
  installments: z.number().int().positive().nullable(),
  validFrom: z.iso.date(),
  validTo: z.iso.date(),
  notes: z.string().nullable(),
  source: z.string().min(1),
  retrievedAt: z.iso.date(),
});
export type Promotion = z.infer<typeof PromotionSchema>;

const PromotionsFileSchema = z.object({
  _sample: z.boolean(),
  promotions: z.array(PromotionSchema),
});

export interface PromotionsData {
  isSample: boolean;
  promotions: Promotion[];
}

const PROMOS_PATH = new URL('../../data/sample/promotions.json', import.meta.url);

// Validated once at startup: a broken data file is OUR bug, so it should crash
// loudly here instead of reaching the model as a weird tool result.
export async function loadPromotions(): Promise<PromotionsData> {
  const raw = await readFile(PROMOS_PATH, 'utf8');
  const parsed = PromotionsFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`Invalid ${PROMOS_PATH.pathname}:\n${z.prettifyError(parsed.error)}`);
  }
  return { isSample: parsed.data._sample, promotions: parsed.data.promotions };
}

// --- Tool input -----------------------------------------------------------------

// What the MODEL is allowed to send. Every field is optional: no filters means
// "list everything". The .describe() texts end up in the JSON Schema the model
// reads, so they are part of the prompt: write them for the model.
export const GetCardPromotionsInput = z.object({
  bank: z.string().optional()
    .describe('Bank name, e.g. "Itaú" or "Continental". Omit to search all banks.'),
  day: Weekday.optional()
    .describe('Only when the user names a day ("hoy", "el sábado"). Omit it to get the promos of ALL days in ONE call: '
      + 'to answer "which day is best?", call once without day and compare, never once per day.'),
  category: Category.optional()
    .describe('Store category. Omit to search all categories.'),
  price: z.number().int().positive().optional()
    // Lesson 05b: right after adding this field the model sent `price: 0` to a
    // question with no price and then asked the user for one. Hence the
    // explicit "optional / never 0 / never ask".
    .describe('OPTIONAL. Only if the user already said a price (e.g. 4000000): then each promotion includes '
      + 'priceWithPromo, its final price already computed. If there is no price, OMIT this field: never send 0, '
      + 'and do not ask for a price just to search promotions.'),
});
export type GetCardPromotionsInput = z.infer<typeof GetCardPromotionsInput>;

// --- Logic ------------------------------------------------------------------------

// "Itaú", "itau" and " ITAU " must all match: models drop accents and change case.
export function normalize(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim().toLowerCase();
}

function cardQualifies(promo: Promotion, card: Card): boolean {
  return normalize(promo.bank) === normalize(card.bank)
    && (promo.cardBrands === null || promo.cardBrands.includes(card.brand))
    && (promo.cardTiers === null || promo.cardTiers.includes(card.tier))
    && (promo.cardTypes === null || promo.cardTypes.includes(card.type));
}

// ISO dates ("YYYY-MM-DD") compare correctly as plain strings.
function validityStatus(promo: Promotion, today: string): 'active' | 'expired' | 'not-started' {
  if (today > promo.validTo) return 'expired';
  if (today < promo.validFrom) return 'not-started';
  return 'active';
}

// PURE: data, cards and today's date come in as arguments, so evals can call it
// with fixed inputs and always get the same output.
export function getCardPromotions(
  input: GetCardPromotionsInput,
  ctx: { data: PromotionsData; cards: Card[]; today: string },
) {
  // Bank and category first; the day filter is applied apart so we know what
  // it hid (see otherDays below).
  const sameSearch = ctx.data.promotions.filter((promo) =>
    (input.bank === undefined || normalize(promo.bank) === normalize(input.bank))
    && (input.category === undefined || promo.category === input.category));
  const matches = sameSearch.filter((promo) => input.day === undefined || promo.days.includes(input.day));

  const describe = (promo: Promotion) => ({
    ...promo,
    // Computed by code, not left to the model: date math and card matching
    // are exactly the kind of thing a 14B model gets subtly wrong.
    status: validityStatus(promo, ctx.today),
    userCardsThatQualify: ctx.cards.filter((card) => cardQualifies(promo, card)).map((card) => card.id),
    // The model skipped calculateFinalPrice and did mental math on big prices
    // (baseline: ac-4m-installments 0/3). With a price, the right number comes
    // in the SAME result as the promo, computed by the same calculator code:
    // no second tool call for the model to forget.
    priceWithPromo: input.price !== undefined && promo.discountPct > 0
      ? calculateFinalPrice({ price: input.price, discountPct: promo.discountPct, cap: promo.refundCapGs })
      : undefined,
  });

  // The model tends to filter by today's weekday even when the user asks
  // "which day is best?". A prompt fix failed (baseline: 6/6), and so did a
  // hint asking it to call again (it read the hint and didn't call). So the
  // result simply INCLUDES what the day filter hid: the comparison data is
  // there in one call, whatever filter the model picked.
  const hidden = sameSearch.filter((promo) => !matches.includes(promo));

  return {
    // Repeated in the result (not only in the system prompt) so the warning sits
    // right next to the numbers the model is about to quote.
    isSampleData: ctx.data.isSample,
    today: ctx.today,
    filters: input,
    count: matches.length,
    promotions: matches.map(describe),
    // Same bank/category, other days. Absent when no day was given or nothing
    // was hidden (JSON.stringify drops undefined).
    otherDaysPromotions: input.day === undefined || hidden.length === 0 ? undefined : hidden.map(describe),
  };
}
