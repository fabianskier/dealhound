// Smoke test: can this machine reach the model and get an answer back?
import { generateText } from 'ai';
import { config } from './config.ts';
import { model } from './model.ts';

console.log(`Model: ${config.model} @ ${config.ollamaBaseUrl}`);

const started = performance.now();
const result = await generateText({
  model,
  prompt: 'Say hello to a shopper in Asunción in one short sentence.',
});
const seconds = ((performance.now() - started) / 1000).toFixed(1);

console.log(`\n${result.text}\n`);
console.log(`finishReason=${result.finishReason} tokens=${JSON.stringify(result.usage)} time=${seconds}s`);
