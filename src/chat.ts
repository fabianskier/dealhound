// Interactive chat with DealHound.
// Lesson 01: hand-owned history. Lesson 02: tools. Lesson 04: each user message
// runs the agent loop (src/agent/loop.ts) until the model answers or hits the cap.
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { type ModelMessage } from 'ai';
import { runAgent, type AgentEvent } from './agent/loop.ts';
import { finalizeAnswer } from './answer.ts';
import { config } from './config.ts';
import { callSettings, model } from './model.ts';
import { buildSystemPrompt } from './prompts/system.ts';
import { DEFAULT_DATA_DIR } from './storage/files.ts';
import { loadCards } from './tools/cards.ts';
import { executeToolCall, tools, type ToolContext } from './tools/index.ts';
import { loadPromotions } from './tools/promotions.ts';

// Sample promos are read once. Cards are NOT: since lesson 06 the agent can
// add or remove them, so they are re-read from disk every turn.
const promotions = await loadPromotions();

// The model is stateless. This array IS the conversation: every turn we send
// all of it again, and the model "remembers" only what is in here.
const history: ModelMessage[] = [];

// Compact one-line view of a value for the trace (full JSON would flood the terminal).
function preview(value: unknown, max = 160): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Turns loop events into the trace you see under each question.
function printEvent(event: AgentEvent): void {
  switch (event.type) {
    case 'step-start':
      if (!event.toolsEnabled) console.log(`  [step ${event.step}: last step, tools disabled]`);
      break;
    case 'tool-call':
      console.log(`  → ${event.toolName}(${preview(event.input)})${event.repeated ? '  ⟲ repeated, not run' : ''}`);
      break;
    case 'tool-result': {
      const { output } = event.result;
      console.log(`  ← ${output.type}: ${preview('value' in output ? output.value : '')}`);
      break;
    }
    case 'step-end': {
      const inputTokens = event.usage.inputTokens ?? 0;
      const ctxPct = Math.round((inputTokens / config.numCtx) * 100);
      console.log(
        `  [step ${event.step}: ${(event.ms / 1000).toFixed(1)}s · in ${inputTokens} tok (${ctxPct}% of ctx)`
          + ` · out ${event.usage.outputTokens ?? 0} tok · ${event.finishReason} · ${event.toolCalls} tool call(s)]`,
      );
      break;
    }
  }
}

async function ask(userText: string): Promise<void> {
  const now = new Date();
  // Rebuilt every turn so the date is right even if the chat stays open past midnight.
  const instructions = buildSystemPrompt({ cards: await loadCards(), now });
  const ctx: ToolContext = { promotions, dataDir: DEFAULT_DATA_DIR, now };

  try {
    const result = await runAgent({
      model,
      instructions,
      // The loop gets the history PLUS the new message, but doesn't change ours.
      history: [...history, { role: 'user', content: userText }],
      tools,
      executeTool: (call) => executeToolCall(call, ctx),
      maxSteps: config.maxSteps,
      callSettings,
      onEvent: printEvent,
    });

    // Only a finished run enters the history: a failure leaves it untouched,
    // so it never ends half-way (e.g. a tool call without its result).
    history.push({ role: 'user', content: userText }, ...result.messages);

    console.log(`  [done: ${result.stopReason} after ${result.steps} step(s), ${result.toolCalls.length} tool call(s)]`);
    if (result.stopReason === 'max-steps') {
      console.log(`  ⚠ Hit the step limit (${config.maxSteps}): the answer was forced without more tools.`);
    } else if (result.stopReason === 'length') {
      console.log('  ⚠ The answer was cut off by the output token limit.');
    } else if (result.stopReason === 'leaked-tool-call') {
      console.log(`  ⚠ The model wrote a tool call as text instead of answering: ${preview(result.rawText)}`);
    }
    // User-facing text is Spanish; the fallback never pretends to be an answer.
    const answer = finalizeAnswer(
      result.text
        || 'No pude completar la búsqueda dentro del límite de pasos. Probá con una pregunta más concreta (por ejemplo, un banco o un día).',
      result.messages,
    );
    console.log(`\nDealHound> ${answer}\n`);

    if (result.lastInputTokens / config.numCtx >= 0.8) {
      console.log('  ⚠ Context almost full: older messages will be cut off soon. Use /reset.\n');
    }
  } catch (error) {
    console.error(`\n  ✖ Model call failed: ${describeError(error)}`);
    console.error(`    Is Ollama reachable at ${config.ollamaBaseUrl}?\n`);
  }
}

// "fetch failed" alone says nothing: Node keeps the real reason in `cause`
// (ENOTFOUND = name not resolved, ECONNREFUSED = nothing listening,
// ETIMEDOUT / EHOSTUNREACH = host asleep or off the network...). Walk the
// chain, including the AI SDK's retry wrapper (`lastError`), and print it all.
function describeError(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 6; depth++) {
    const e = current as { message?: string; code?: string; address?: string; lastError?: unknown; cause?: unknown };
    parts.push([e.code, e.message ?? String(current), e.address && `(${e.address})`].filter(Boolean).join(' '));
    current = e.lastError ?? e.cause;
  }
  return `${new Date().toLocaleTimeString('es-PY')} · ${parts.join(' ← ')}`;
}

console.log(`DealHound · ${config.model} @ ${config.ollamaBaseUrl} · max ${config.maxSteps} steps`);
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
    console.log(`\n${buildSystemPrompt({ cards: await loadCards(), now: new Date() })}\n`);
  } else if (line !== '') {
    await ask(line);
  }

  if (!inputClosed) rl.prompt();
}

rl.close();
console.log('Bye!');
