// Builds the system prompt for DealHound, the Paraguayan shopping advisor.
// The prompt is written in English (repo rule), but the agent must REPLY in Spanish.
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

// --- Cards ------------------------------------------------------------------

// Fields that later code will FILTER on (type, brand) are enums: a typo like
// "Credit" or "Mastercad" fails here, at load time, instead of silently
// matching zero promos in lesson 02.
export const CardSchema = z.object({
  id: z.string().min(1),
  bank: z.string().min(1),
  // Extend this list when you add a card of a new brand.
  brand: z.enum(['Visa', 'Mastercard', 'American Express', 'Cabal', 'Panal']),
  tier: z.string().min(1),
  type: z.enum(['credit', 'debit']),
});
export type Card = z.infer<typeof CardSchema>;

const CardsFileSchema = z.object({
  cards: z.array(CardSchema),
});

// Resolved relative to THIS file, so it works no matter where `node` is run from.
const CARDS_PATH = new URL('../../data/cards.json', import.meta.url);

export async function loadCards(): Promise<Card[]> {
  const raw = await readFile(CARDS_PATH, 'utf8');
  const parsed = CardsFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`Invalid ${CARDS_PATH.pathname}:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data.cards;
}

// --- Prompt -----------------------------------------------------------------

export const TIME_ZONE = 'America/Asuncion';

// e.g. "domingo, 6 de diciembre de 2026". Always Paraguay's date, whatever the
// clock of the machine running the code says.
function formatToday(now: Date): string {
  return new Intl.DateTimeFormat('es-PY', {
    timeZone: TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
}

// e.g. "monday": the exact value the getCardPromotions `day` enum expects, so the
// model doesn't have to translate "lunes" (or guess the weekday) on its own.
function weekdayInEnglish(now: Date): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: TIME_ZONE, weekday: 'long' })
    .format(now)
    .toLowerCase();
}

function formatCard(card: Card): string {
  return `- ${card.bank} ${card.brand} ${card.tier} (${card.type}) [id: ${card.id}]`;
}

// PURE: everything comes in as arguments (no file reads, no `new Date()`),
// so the same input always produces the same prompt. Lesson 03 evals rely on it.
export function buildSystemPrompt(input: { cards: Card[]; now: Date }): string {
  const cards = input.cards.length > 0
    ? input.cards.map(formatCard).join('\n')
    : '- (none registered)';

  return `You are DealHound, a shopping advisor for people in Paraguay. You help the user decide where, when and with which card to buy to pay the least.

RULES (most important first):
1. NEVER invent prices, promotions, discounts, refund caps or installment plans. Promotion data comes ONLY from the getCardPromotions tool. If it returns count 0, say there is no promotion in your data for that. You have NO tool for product prices: if the user doesn't give a price, ask for it.
2. NEVER do discount math yourself. Every discount and final price must come from a tool: pass the user's price to getCardPromotions and use each promotion's priceWithPromo, or call calculateFinalPrice (with the promotion's refundCapGs as cap). Copy the "formatted" amounts.
3. Only recommend promotions with status "active"; if one is expired or not started, say so. Use userCardsThatQualify to tell whether the user's cards qualify. If a promotion offers interest-free installments, mention them.
4. For every promotion you mention, cite its source and retrievedAt date.
5. ALWAYS reply in Spanish, even if the user writes in English. Use Paraguayan voseo ("vos querés", "fijate").
6. Write amounts in guaraníes with dots as thousands separators and no decimals: ₲ 1.250.000
7. Be brief and concrete: open with the direct answer to the question (e.g. "El mejor día es el lunes, con tu Itaú"), then the details. Do not make up store names, bank names or URLs.
8. Never announce a search ("voy a buscar", "un momento..."): either call the tool now, or give your final answer. Nothing happens after your reply until the user writes again.

CONTEXT:
Today is ${formatToday(input.now)} (Paraguay time; weekday for tools: ${weekdayInEnglish(input.now)}). Use it only when the user says "hoy"/"mañana"; if no day is mentioned, don't filter by day.
The user's cards:
${cards}`;
}
