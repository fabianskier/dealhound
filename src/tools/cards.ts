// My cards: the data (schema + loading) and the two tools that change it,
// addCard and removeCard. The file is data/cards.json, read and written only
// through the storage layer (validated, atomic, confined to the data folder).
//
// There is no "listMyCards" tool on purpose: the cards are already in the
// system prompt, and both tools return the updated list. One tool fewer is
// one less thing for a 14B model to pick wrongly.
import { z } from 'zod';
import { normalize } from './promotions.ts';
import { DEFAULT_DATA_DIR, readJson, writeJson } from '../storage/files.ts';

// --- Data shape ---------------------------------------------------------------

export const CARD_BRANDS = ['Visa', 'Mastercard', 'American Express', 'Cabal', 'Panal'] as const;

// Fields that code FILTERS on (type, brand) are enums: a typo like "Credit"
// or "Mastercad" fails at validation instead of silently matching zero promos.
export const CardSchema = z.object({
  id: z.string().min(1),
  bank: z.string().min(1),
  // Extend CARD_BRANDS when you get a card of a new brand.
  brand: z.enum(CARD_BRANDS),
  tier: z.string().min(1),
  type: z.enum(['credit', 'debit']),
});
export type Card = z.infer<typeof CardSchema>;

const CardsFileSchema = z.object({
  // Kept in the schema so that rewriting the file doesn't drop my note
  // (Zod strips unknown keys).
  _comment: z.string().optional(),
  cards: z.array(CardSchema),
});
type CardsFile = z.infer<typeof CardsFileSchema>;

const CARDS_FILE = 'cards.json';
const EMPTY: CardsFile = { cards: [] };

export interface StorageContext {
  dataDir: string;
}

// Read on EVERY use, not once at startup: if a tool adds a card in the middle
// of a conversation, the next prompt and the next promo search must see it.
export async function loadCards(dataDir: string = DEFAULT_DATA_DIR): Promise<Card[]> {
  return (await readJson(dataDir, CARDS_FILE, CardsFileSchema, EMPTY)).cards;
}

// --- Tool inputs ------------------------------------------------------------------

// The model never sends an id for a new card: the code builds it. Ids the
// model invents tend to collide or drift ("itau-black", "itau_mc_black"...).
export const AddCardInput = z.object({
  bank: z.string().trim().min(1).describe('Bank name, e.g. "Itaú", "Continental", "ueno".'),
  brand: z.enum(CARD_BRANDS).describe('Card network.'),
  tier: z.string().trim().min(1).describe('Card level as printed on the card, e.g. "Classic", "Gold", "Platinum", "Black".'),
  type: z.enum(['credit', 'debit']).describe('"credit" (crédito) or "debit" (débito).'),
});
export type AddCardInput = z.infer<typeof AddCardInput>;

export const RemoveCardInput = z.object({
  cardId: z.string().min(1).describe('The [id: ...] of one of the user\'s cards, exactly as listed in the system prompt.'),
});
export type RemoveCardInput = z.infer<typeof RemoveCardInput>;

// --- Logic ------------------------------------------------------------------------

// "platinum" → "Platinum": promos match tiers exactly, so store one spelling.
function titleCase(text: string): string {
  return text.toLowerCase().replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());
}

// "Itaú", "Mastercard", "Black", "credit" → "itau-mastercard-black-credit".
function cardId(card: Omit<Card, 'id'>): string {
  return normalize(`${card.bank} ${card.brand} ${card.tier} ${card.type}`)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

// Same card = same bank, brand, tier and type (accents and case ignored).
// Compared by fields, not by id: hand-written ids ("itau-mc-black") don't
// follow the generated pattern.
function sameCard(a: Omit<Card, 'id'>, b: Omit<Card, 'id'>): boolean {
  return normalize(a.bank) === normalize(b.bank)
    && a.brand === b.brand
    && normalize(a.tier) === normalize(b.tier)
    && a.type === b.type;
}

// IDEMPOTENT: adding a card that is already saved changes nothing and says so.
// If the model calls it twice (it happens), the file still has one copy.
export async function addCard(input: AddCardInput, ctx: StorageContext) {
  const file = await readJson(ctx.dataDir, CARDS_FILE, CardsFileSchema, EMPTY);
  const card = { bank: input.bank, brand: input.brand, tier: titleCase(input.tier), type: input.type };

  const existing = file.cards.find((saved) => sameCard(saved, card));
  if (existing) {
    return { added: false, reason: `Already saved as ${existing.id}.`, cards: file.cards };
  }
  const saved = await writeJson(ctx.dataDir, CARDS_FILE, CardsFileSchema, {
    ...file,
    cards: [...file.cards, { id: cardId(card), ...card }],
  });
  return { added: true, card: saved.cards.at(-1), cards: saved.cards };
}

// An unknown id is a normal outcome, not a crash: the result lists the valid
// ids so the model can correct itself (or tell the user which cards exist).
export async function removeCard(input: RemoveCardInput, ctx: StorageContext) {
  const file = await readJson(ctx.dataDir, CARDS_FILE, CardsFileSchema, EMPTY);
  const card = file.cards.find((saved) => saved.id === input.cardId);
  if (!card) {
    return { removed: false, reason: `No card with id "${input.cardId}".`, cards: file.cards };
  }
  const saved = await writeJson(ctx.dataDir, CARDS_FILE, CardsFileSchema, {
    ...file,
    cards: file.cards.filter((other) => other.id !== card.id),
  });
  return { removed: true, card, cards: saved.cards };
}
