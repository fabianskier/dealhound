// Lesson 02 "peek under the hood": the SAME tool-calling round as chat.ts, but
// talking to Ollama's /api/chat with plain fetch, so you can see the raw JSON
// that the AI SDK normally builds and parses for you.
//
// Usage: npm run raw -- "your question"
import { z } from 'zod';
import { config } from './config.ts';
import { buildSystemPrompt } from './prompts/system.ts';
import { DEFAULT_DATA_DIR } from './storage/files.ts';
import { loadCards } from './tools/cards.ts';
import { CalculateFinalPriceInput } from './tools/price.ts';
import { executeToolCall, type ToolContext } from './tools/index.ts';
import { GetCardPromotionsInput, loadPromotions } from './tools/promotions.ts';

// --- Ollama's wire format (only the fields we use) --------------------------------

interface OllamaToolCall {
  id?: string;
  function: { name: string; arguments: Record<string, unknown> };
}

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: OllamaToolCall[];
  tool_name?: string; // only on role "tool": which tool produced this result
}

interface OllamaChatResponse {
  message: OllamaMessage;
  done_reason: string;
  prompt_eval_count?: number; // input tokens
  eval_count?: number; // output tokens
}

// --- The tool menu, by hand -------------------------------------------------------

// This is what tool() + inputSchema turn into: an OpenAI-style "function" entry
// whose parameters are the Zod schema converted to JSON Schema.
const rawTools = [
  {
    type: 'function',
    function: {
      name: 'getCardPromotions',
      description: 'Search bank card promotions (discounts, refund caps, interest-free installments).',
      parameters: z.toJSONSchema(GetCardPromotionsInput),
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculateFinalPrice',
      description: 'Compute the final price after a percentage discount with an optional refund cap.',
      parameters: z.toJSONSchema(CalculateFinalPriceInput),
    },
  },
];

// --- Helpers ----------------------------------------------------------------------

// The system prompt is long and you already know it: shorten it in the printout.
function forDisplay(body: { messages: OllamaMessage[] }): unknown {
  return {
    ...body,
    messages: body.messages.map((m) =>
      m.role === 'system' ? { ...m, content: `${m.content.slice(0, 80)}… (${m.content.length} chars)` } : m),
  };
}

async function chat(body: object): Promise<OllamaChatResponse> {
  const response = await fetch(`${config.ollamaBaseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Ollama ${response.status}: ${await response.text()}`);
  return (await response.json()) as OllamaChatResponse;
}

function printBlock(title: string, value: unknown): void {
  console.log(`\n===== ${title} =====`);
  console.log(JSON.stringify(value, null, 2));
}

// --- One round, step by step ------------------------------------------------------

const question = process.argv[2] ?? 'Voy a gastar 600000 el lunes en el súper con mi Itaú, ¿cuánto pago?';
const cards = await loadCards();
const now = new Date();
const ctx: ToolContext = { promotions: await loadPromotions(), dataDir: DEFAULT_DATA_DIR, now };

const messages: OllamaMessage[] = [
  // In the raw API the system prompt is just the first message.
  { role: 'system', content: buildSystemPrompt({ cards, now }) },
  { role: 'user', content: question },
];
// stream:false → one JSON object back instead of a stream of chunks.
const common = {
  model: config.model,
  stream: false,
  think: config.think,
  options: { num_ctx: config.numCtx, temperature: 0.2 },
};

// Request 1: messages + tool menu.
const request1 = { ...common, messages, tools: rawTools };
printBlock('REQUEST 1 → POST /api/chat', forDisplay(request1));
const response1 = await chat(request1);
printBlock('RESPONSE 1', response1);

const toolCalls = response1.message.tool_calls ?? [];
messages.push(response1.message);

if (toolCalls.length === 0) {
  console.log('\n(The model answered without asking for tools.)');
} else {
  for (const [i, call] of toolCalls.entries()) {
    // Reuse the SAME dispatcher as chat.ts: validation and error handling included.
    const result = await executeToolCall(
      { toolCallId: call.id ?? `call_${i}`, toolName: call.function.name, input: call.function.arguments },
      ctx,
    );
    // Ollama wants the result as a plain string. The AI SDK does this
    // conversion for us (json → JSON.stringify, error-text → the text).
    const output = result.output;
    const content = output.type === 'json' ? JSON.stringify(output.value)
      : 'value' in output ? String(output.value) : '';
    messages.push({ role: 'tool', tool_name: call.function.name, content });
  }

  // Request 2: whole history (assistant tool_calls + tool results), no tools.
  const request2 = { ...common, messages };
  printBlock('REQUEST 2 → POST /api/chat', forDisplay(request2));
  const response2 = await chat(request2);
  printBlock('RESPONSE 2', response2);
  console.log(`\nDealHound> ${response2.message.content}`);
}
