// The bridge between the model and our tool functions. Two halves:
//   1. `tools`: the MENU the model sees (name + description + input schema).
//      No `execute`: the SDK only turns them into JSON Schema and parses calls.
//   2. `executeToolCall`: OUR dispatcher. Validates the model's input, runs the
//      function and wraps the outcome as a tool-result message part.
import { tool, type JSONValue, type ToolResultPart, type ToolSet } from 'ai';
import { z } from 'zod';
import { TIME_ZONE } from '../prompts/system.ts';
import type { Card } from './cards.ts';
import { CalculateFinalPriceInput, calculateFinalPrice } from './price.ts';
import { GetCardPromotionsInput, getCardPromotions, type PromotionsData } from './promotions.ts';

// --- 1. The menu --------------------------------------------------------------------

// Descriptions are prompt text: they tell the model WHEN to use the tool and
// how to read its output. Keep them short; every word costs tokens on each call.
export const tools = {
  getCardPromotions: tool({
    description:
      'Search bank card promotions (discounts, refund caps, interest-free installments). '
      + 'This is the ONLY source of promotion data. If count is 0, no promotion exists for those filters. '
      + 'Each result has its validity status and the ids of the user\'s cards that qualify. '
      + 'With a day filter, otherDaysPromotions lists the same search on other days, to compare days. '
      + 'If the user gave a price, pass it: each promotion then includes priceWithPromo (final price, cap applied).',
    inputSchema: GetCardPromotionsInput,
  }),
  calculateFinalPrice: tool({
    description:
      'Compute the final price after a percentage discount with an optional refund cap. '
      + 'ALWAYS use this instead of doing the math yourself. Returns amounts already formatted in ₲.',
    inputSchema: CalculateFinalPriceInput,
  }),
} satisfies ToolSet;

export type ToolName = keyof typeof tools;

// --- 2. The dispatcher --------------------------------------------------------------

// Everything a tool needs besides its input. Passed in, never read from globals,
// so evals can run tools with fixed data and a fixed date.
export interface ToolContext {
  promotions: PromotionsData;
  cards: Card[];
  now: Date;
}

// "YYYY-MM-DD" in Paraguay, whatever the timezone of the machine running this.
// (en-CA happens to format dates exactly as ISO.)
function isoDateInParaguay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE }).format(now);
}

// One entry per tool: the schema that guards it and the function that runs it.
// Keyed by ToolName, so adding a tool to the menu without a handler is a type error.
const handlers: { [N in ToolName]: { schema: z.ZodType; run: (input: any, ctx: ToolContext) => unknown } } = {
  getCardPromotions: {
    schema: GetCardPromotionsInput,
    run: (input, ctx) => getCardPromotions(input, {
      data: ctx.promotions,
      cards: ctx.cards,
      today: isoDateInParaguay(ctx.now),
    }),
  },
  calculateFinalPrice: {
    schema: CalculateFinalPriceInput,
    run: (input) => calculateFinalPrice(input),
  },
};

// The minimum we need from a tool call. Deliberately NOT the SDK's own type:
// evals and the raw-Ollama script can build these by hand too.
export interface ToolCallRequest {
  toolCallId: string;
  toolName: string;
  input: unknown;
}

// NEVER throws. Every failure becomes an error result the model can read and
// react to ("unknown tool", "price must be a number"...). Throwing would crash
// the chat over what is usually a fixable model mistake.
export function executeToolCall(call: ToolCallRequest, ctx: ToolContext): ToolResultPart {
  const result = (output: ToolResultPart['output']): ToolResultPart => ({
    type: 'tool-result',
    toolCallId: call.toolCallId,
    toolName: call.toolName,
    output,
  });

  if (!Object.hasOwn(handlers, call.toolName)) {
    return result({
      type: 'error-text',
      value: `Unknown tool "${call.toolName}". Available tools: ${Object.keys(handlers).join(', ')}.`,
    });
  }
  const handler = handlers[call.toolName as ToolName];

  // We validate again even though the SDK already did: this dispatcher must be
  // safe on its own (raw Ollama calls and evals don't go through the SDK).
  const parsed = handler.schema.safeParse(call.input);
  if (!parsed.success) {
    return result({
      type: 'error-text',
      value: `Invalid input for ${call.toolName}:\n${z.prettifyError(parsed.error)}`,
    });
  }

  try {
    // JSON round-trip: guarantees a plain JSON value (no undefined, no Dates).
    const output = JSON.parse(JSON.stringify(handler.run(parsed.data, ctx))) as JSONValue;
    return result({ type: 'json', value: output });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return result({ type: 'error-text', value: `${call.toolName} failed: ${message}` });
  }
}
