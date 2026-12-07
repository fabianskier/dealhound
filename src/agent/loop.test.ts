// Unit tests for the agent LOOP, with a scripted fake model (no Ollama).
// We are not testing the model here, only OUR control flow: when the loop
// stops, what it sends on each step and what it hands back.
//
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ModelMessage, ToolResultPart } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ToolCallRequest } from '../tools/index.ts';
import { tools } from '../tools/index.ts';
import { looksLikeLeakedToolCall, runAgent, type AgentEvent } from './loop.ts';

// --- Scripted model replies -----------------------------------------------------------

// The shape a provider returns from one call, derived from the mock itself so we
// don't import @ai-sdk/provider (a transitive dependency we never installed).
type LanguageModelV4GenerateResult = Awaited<ReturnType<MockLanguageModelV4['doGenerate']>>;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

function textReply(text: string, finish: 'stop' | 'length' = 'stop'): LanguageModelV4GenerateResult {
  return { content: [{ type: 'text', text }], finishReason: { unified: finish, raw: finish }, usage, warnings: [] };
}

let nextId = 0;
function toolReply(...calls: Array<{ toolName: string; input: unknown }>): LanguageModelV4GenerateResult {
  return {
    content: calls.map((c) => ({
      type: 'tool-call' as const,
      toolCallId: `call-${++nextId}`,
      toolName: c.toolName,
      input: JSON.stringify(c.input), // providers send the input as a JSON string
    })),
    // Like Ollama: 'stop' even though there are tool calls. The loop must not care.
    finishReason: { unified: 'stop', raw: 'stop' },
    usage,
    warnings: [],
  };
}

// A model that replies with the given script, one entry per call, and records
// what it was sent. Running past the end of the script is a test failure.
function scriptedModel(script: LanguageModelV4GenerateResult[]) {
  let i = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      const reply = script[i++];
      if (!reply) throw new Error(`Model called ${i} times, script has only ${script.length} replies`);
      return reply;
    },
  });
}

// A fake tool runner that counts executions and always succeeds.
function fakeExecutor() {
  const executed: ToolCallRequest[] = [];
  const executeTool = (call: ToolCallRequest): ToolResultPart => {
    executed.push(call);
    return { type: 'tool-result', toolCallId: call.toolCallId, toolName: call.toolName, output: { type: 'json', value: { ok: true } } };
  };
  return { executed, executeTool };
}

const promoCall = { toolName: 'getCardPromotions', input: { category: 'supermarket' } };
const priceCall = { toolName: 'calculateFinalPrice', input: { price: 600000, discountPct: 25, cap: 100000 } };
const userTurn: ModelMessage[] = [{ role: 'user', content: '¿Cuánto pago en el súper?' }];

function run(model: MockLanguageModelV4, executeTool: (c: ToolCallRequest) => ToolResultPart, maxSteps = 6, onEvent?: (e: AgentEvent) => void) {
  return runAgent({ model, instructions: 'You are a test.', history: userTurn, tools, executeTool, maxSteps, onEvent });
}

// --- Tests --------------------------------------------------------------------------

test('no tool calls → stops at step 1 with the answer', async () => {
  const { executed, executeTool } = fakeExecutor();
  const result = await run(scriptedModel([textReply('Hola')]), executeTool);

  assert.equal(result.text, 'Hola');
  assert.equal(result.stopReason, 'answer');
  assert.equal(result.steps, 1);
  assert.equal(executed.length, 0);
});

test('chains tools across steps: promos → price → answer', async () => {
  const { executed, executeTool } = fakeExecutor();
  const model = scriptedModel([toolReply(promoCall), toolReply(priceCall), textReply('Pagás ₲ 500.000')]);
  const result = await run(model, executeTool);

  assert.equal(result.stopReason, 'answer');
  assert.equal(result.steps, 3);
  assert.deepEqual(result.toolCalls.map((c) => [c.step, c.toolName]), [
    [1, 'getCardPromotions'],
    [2, 'calculateFinalPrice'],
  ]);
  assert.equal(executed.length, 2);
  // Step 3 must have SEEN both tool results (they were appended to the history).
  const lastPrompt = model.doGenerateCalls[2]!.prompt;
  assert.equal(lastPrompt.filter((m) => m.role === 'tool').length, 2);
});

test('several tool calls in one step all run and count as ONE step', async () => {
  const { executed, executeTool } = fakeExecutor();
  const result = await run(scriptedModel([toolReply(promoCall, priceCall), textReply('Listo')]), executeTool);

  assert.equal(result.steps, 2);
  assert.equal(executed.length, 2);
});

test('max steps: the last step has NO tools and the answer is forced', async () => {
  const { executeTool } = fakeExecutor();
  // A model stuck asking for tools; on the last step it can only write text.
  const model = scriptedModel([
    toolReply({ toolName: 'getCardPromotions', input: { day: 'monday' } }),
    toolReply({ toolName: 'getCardPromotions', input: { day: 'tuesday' } }),
    textReply('No pude completar la búsqueda.'),
  ]);
  const result = await run(model, executeTool, 3);

  assert.equal(result.stopReason, 'max-steps');
  assert.equal(result.steps, 3);
  assert.equal(result.text, 'No pude completar la búsqueda.');
  // Steps 1-2 offered the tool menu, step 3 didn't, and it got the final-step note.
  const calls = model.doGenerateCalls;
  assert.ok((calls[0]!.tools?.length ?? 0) > 0);
  assert.ok((calls[1]!.tools?.length ?? 0) > 0);
  assert.equal(calls[2]!.tools?.length ?? 0, 0);
  assert.match(JSON.stringify(calls[2]!.prompt), /limit of tool calls/);
});

test('repeated identical call is not executed but still gets a result', async () => {
  const { executed, executeTool } = fakeExecutor();
  const events: AgentEvent[] = [];
  // Same arguments, different key order: must still count as a repeat.
  const model = scriptedModel([
    toolReply({ toolName: 'getCardPromotions', input: { bank: 'Itaú', category: 'supermarket' } }),
    toolReply({ toolName: 'getCardPromotions', input: { category: 'supermarket', bank: 'Itaú' } }),
    textReply('Ok'),
  ]);
  const result = await run(model, executeTool, 6, (e) => events.push(e));

  assert.equal(executed.length, 1, 'the repeat must not run again');
  assert.deepEqual(result.toolCalls.map((c) => c.repeated), [false, true]);
  assert.ok(result.toolCalls[1]!.isError);
  assert.ok(events.some((e) => e.type === 'tool-call' && e.repeated));
  // Every tool call in the returned messages has its matching result.
  const callIds = result.messages.flatMap((m) =>
    m.role === 'assistant' && Array.isArray(m.content) ? m.content.filter((p) => p.type === 'tool-call').map((p) => p.toolCallId) : []);
  const resultIds = result.messages.flatMap((m) =>
    m.role === 'tool' ? m.content.filter((p) => p.type === 'tool-result').map((p) => p.toolCallId) : []);
  assert.deepEqual(resultIds, callIds);
});

test('output cut off by the token limit → stopReason "length"', async () => {
  const { executeTool } = fakeExecutor();
  const result = await run(scriptedModel([textReply('Con tu tarjeta Itaú pag', 'length')]), executeTool);

  assert.equal(result.stopReason, 'length');
});

test('never mutates the caller history; returns only the new messages', async () => {
  const { executeTool } = fakeExecutor();
  const history: ModelMessage[] = [...userTurn];
  const result = await runAgent({
    model: scriptedModel([toolReply(promoCall), textReply('Ok')]),
    instructions: 'You are a test.',
    history,
    tools,
    executeTool,
    maxSteps: 6,
  });

  assert.equal(history.length, 1);
  // assistant(tool call) + tool(result) + assistant(text)
  assert.deepEqual(result.messages.map((m) => m.role), ['assistant', 'tool', 'assistant']);
});

test('a model error propagates (the chat then keeps its history untouched)', async () => {
  const { executeTool } = fakeExecutor();
  const model = new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });

  await assert.rejects(
    runAgent({ model, instructions: 'x', history: userTurn, tools, executeTool, maxSteps: 6, callSettings: {} }),
    /ECONNREFUSED/,
  );
});

test('a tool call leaked as text is never returned as the answer', async () => {
  const { executeTool } = fakeExecutor();
  // Real qwen3 output seen on a forced last step (tools disabled).
  const leaked = '<tool_call>\n{"name": "getCardPromotions", "arguments": {"category":"supermarket","day":"sunday"}}\n</tool_call>';
  const model = scriptedModel([toolReply(promoCall), textReply(leaked)]);
  const result = await run(model, executeTool, 2);

  assert.equal(result.stopReason, 'leaked-tool-call');
  assert.equal(result.text, '');
  assert.equal(result.rawText, leaked);
});

test('leak detector: catches tool-call syntax, ignores normal answers', () => {
  assert.ok(looksLikeLeakedToolCall('<tool_call>{"name":"x","arguments":{}}</tool_call>'));
  assert.ok(looksLikeLeakedToolCall('{"name": "calculateFinalPrice", "arguments": {"price": 1}}'));
  assert.ok(!looksLikeLeakedToolCall('Con tu Itaú pagás ₲ 500.000 el lunes.'));
  assert.ok(!looksLikeLeakedToolCall('El nombre de la promo es "Súper lunes".'));
});
