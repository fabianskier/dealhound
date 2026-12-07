// Lessons 01-02: an interactive chat with DealHound.
// Lesson 02 adds ONE round of tool calling per user message:
//   call 1 (with tools) → we run the requested tools → call 2 (no tools) → answer.
// The full loop (repeat until the model stops asking for tools) is lesson 04.
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { generateText, type LanguageModelUsage, type ModelMessage } from 'ai';
import { config } from './config.ts';
import { model } from './model.ts';
import { buildSystemPrompt, loadCards } from './prompts/system.ts';
import { executeToolCall, tools, type ToolContext } from './tools/index.ts';
import { loadPromotions } from './tools/promotions.ts';

// Loaded once per session: cards and sample promos don't change while we chat.
const cards = await loadCards();
const promotions = await loadPromotions();

// The model is stateless. This array IS the conversation: every turn we send
// all of it again, and the model "remembers" only what is in here.
const history: ModelMessage[] = [];

// Compact one-line view of a value for the trace (full JSON would flood the terminal).
function preview(value: unknown, max = 160): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function printStats(label: string, started: number, usage: LanguageModelUsage, finishReason: string): number {
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const inputTokens = usage.inputTokens ?? 0;
  const ctxPct = Math.round((inputTokens / config.numCtx) * 100);
  console.log(
    `  [${label}: ${seconds}s · in ${inputTokens} tok (${ctxPct}% of ctx) · out ${usage.outputTokens ?? 0} tok · ${finishReason}]`,
  );
  return ctxPct;
}

async function ask(userText: string): Promise<void> {
  // Remember where this turn starts, so a failure can roll back EVERYTHING it
  // added (user message, tool calls, tool results), not just the last message.
  const turnStart = history.length;
  history.push({ role: 'user', content: userText });

  const now = new Date();
  // Rebuilt every turn so the date is right even if the chat stays open past midnight.
  const instructions = buildSystemPrompt({ cards, now });
  const ctx: ToolContext = { promotions, cards, now };

  try {
    // --- Call 1: the model sees the tool menu and may ask for tools. ---------
    let started = performance.now();
    const first = await generateText({
      model,
      instructions,
      messages: history,
      tools,
      // Low temperature: we want consistent, factual answers, not creativity.
      temperature: 0.2,
    });
    // The assistant message, including its tool-call parts (if any).
    history.push(...first.response.messages);
    let ctxPct = printStats('call 1', started, first.usage, first.finishReason);

    let answer = first.text;

    if (first.toolCalls.length > 0) {
      // --- We run the tools. The SDK never does: our tools have no execute. ---
      for (const call of first.toolCalls) {
        console.log(`  → ${call.toolName}(${preview(call.input)})`);
        const toolResult = executeToolCall(call, ctx);
        console.log(`  ← ${toolResult.output.type}: ${preview('value' in toolResult.output ? toolResult.output.value : '')}`);
        // Each result answers ONE call, matched by toolCallId.
        history.push({ role: 'tool', content: [toolResult] });
      }

      // --- Call 2: same history + tool results, but NO tool menu. ----------
      // Without tools the model can only write text, so it can't ask for a
      // second round we would not run (that's what the lesson 04 loop is for).
      started = performance.now();
      const second = await generateText({
        model,
        instructions,
        messages: history,
        temperature: 0.2,
      });
      history.push(...second.response.messages);
      ctxPct = printStats('call 2', started, second.usage, second.finishReason);
      answer = second.text;
    }

    console.log(`\nDealHound> ${answer}\n`);
    if (ctxPct >= 80) {
      console.log('  ⚠ Context almost full: older messages will be cut off soon. Use /reset.\n');
    }
  } catch (error) {
    // Roll back the whole turn so the history never ends half-way (e.g. a tool
    // call without its result, which the next model call would reject).
    history.length = turnStart;
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n  ✖ Model call failed: ${message}`);
    console.error(`    Is Ollama reachable at ${config.ollamaBaseUrl}?\n`);
  }
}

console.log(`DealHound · ${config.model} @ ${config.ollamaBaseUrl}`);
console.log('Commands: /reset (clear history), /prompt (show system prompt), /exit\n');

const rl = createInterface({ input: stdin, output: stdout, prompt: 'vos> ' });
// With piped input, stdin ends (and readline closes) before we finish answering;
// buffered lines still arrive, but prompt() on a closed interface throws.
let inputClosed = false;
rl.on('close', () => (inputClosed = true));
rl.prompt();

// `for await` buffers lines that arrive while the model is still answering,
// so nothing typed (or piped in) during a slow call gets lost.
for await (const raw of rl) {
  const line = raw.trim();

  if (line === '/exit') break;
  if (line === '/reset') {
    history.length = 0;
    console.log('(history cleared)\n');
  } else if (line === '/prompt') {
    console.log(`\n${buildSystemPrompt({ cards, now: new Date() })}\n`);
  } else if (line !== '') {
    await ask(line);
  }

  if (!inputClosed) rl.prompt();
}

rl.close();
console.log('Bye!');
