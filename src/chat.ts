// Lesson 01: an interactive chat with DealHound. No tools yet.
// One user message → one model call. The history is a plain array that WE own.
import { createInterface } from 'node:readline';
import { stdin, stdout } from 'node:process';
import { generateText, type ModelMessage } from 'ai';
import { config } from './config.ts';
import { model } from './model.ts';
import { buildSystemPrompt, loadCards } from './prompts/system.ts';

// Loaded once per session: cards don't change while we chat.
const cards = await loadCards();

// The model is stateless. This array IS the conversation: every turn we send
// all of it again, and the model "remembers" only what is in here.
const history: ModelMessage[] = [];

async function ask(userText: string): Promise<void> {
  history.push({ role: 'user', content: userText });

  const started = performance.now();
  try {
    const result = await generateText({
      model,
      // Rebuilt every turn so the date is right even if the chat stays open past midnight.
      instructions: buildSystemPrompt({ cards, now: new Date() }),
      messages: history,
      // Low temperature: we want consistent, factual answers, not creativity.
      temperature: 0.2,
    });

    // Append what the model produced, in the SDK's own message format.
    // (In lesson 02 these messages will also contain tool calls.)
    history.push(...result.response.messages);

    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    const inputTokens = result.usage.inputTokens ?? 0;
    const ctxPct = Math.round((inputTokens / config.numCtx) * 100);

    console.log(`\nDealHound> ${result.text}\n`);
    console.log(
      `  [${seconds}s · in ${inputTokens} tok (${ctxPct}% of ctx) · out ${result.usage.outputTokens ?? 0} tok · ${result.finishReason}]\n`,
    );
    if (ctxPct >= 80) {
      console.log('  ⚠ Context almost full: older messages will be cut off soon. Use /reset.\n');
    }
  } catch (error) {
    // Undo the user message so the history never ends with an unanswered turn.
    history.pop();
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
