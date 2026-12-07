// Tool #2: calculateFinalPrice. Applies a percentage discount with an optional
// refund cap. This is the math the model must NEVER do in its head.
import { z } from 'zod';

// Paraguayan format: dots as thousands separators, no decimals ("₲ 1.250.000").
const gsFormat = new Intl.NumberFormat('es-PY', { maximumFractionDigits: 0 });
export function formatGs(amount: number): string {
  return `₲ ${gsFormat.format(amount)}`;
}

// What the MODEL sends. Guaraníes have no cents, so amounts are integers.
// .positive()/.max() reject nonsense (negative prices, 250% off) before any math runs.
export const CalculateFinalPriceInput = z.object({
  price: z.number().int().positive()
    .describe('Original price in guaraníes, as an integer. Example: 600000'),
  discountPct: z.number().min(0).max(100)
    .describe('Discount as a percentage from 0 to 100. Example: 25 means 25% off (not 0.25).'),
  cap: z.number().int().positive().nullable().optional()
    .describe('Maximum discount/refund in guaraníes (refundCapGs of the promotion). Use null or omit if the promotion has no cap.'),
});
export type CalculateFinalPriceInput = z.infer<typeof CalculateFinalPriceInput>;

// PURE and deterministic. Returns every intermediate number so the model can
// "show the math" by copying values instead of computing them.
export function calculateFinalPrice(input: CalculateFinalPriceInput) {
  const { price, discountPct } = input;
  const cap = input.cap ?? null;

  // Round to whole guaraníes: there are no cents to keep.
  const uncappedDiscount = Math.round((price * discountPct) / 100);
  const capApplied = cap !== null && uncappedDiscount > cap;
  const discount = capApplied ? cap : uncappedDiscount;
  const finalPrice = price - discount;
  // What you REALLY save once the cap kicks in (e.g. 25% nominal → 16.7% real).
  const effectivePct = Math.round((discount / price) * 1000) / 10;

  return {
    price,
    discountPct,
    cap,
    uncappedDiscount,
    capApplied,
    discount,
    finalPrice,
    effectivePct,
    // Pre-formatted strings: the model copies them instead of formatting big
    // numbers itself (where it tends to drop or add a zero).
    formatted: {
      price: formatGs(price),
      discount: formatGs(discount),
      finalPrice: formatGs(finalPrice),
      cap: cap === null ? null : formatGs(cap),
    },
  };
}
