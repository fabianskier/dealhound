// Lesson 04: the agent loop, written by hand.
//
//   repeat:
//     call the model with the history (+ the tool menu)
//     append its reply to the history
//     no tool calls?  → that reply is the answer, stop
//     run every requested tool, append the results, go again
//
// The model decides WHAT to do; this code decides WHEN to stop. The SDK is only
// used for one model call per step (generateText). No stopWhen, no Agent class.
//
// This file prints nothing. It reports what happens through `onEvent`, so the
// chat can draw a trace and the lesson 05 evals can record the trajectory.
import {
  generateText,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolResultPart,
  type ToolSet,
} from 'ai';
import type { ToolCallRequest } from '../tools/index.ts';

// Appended to the instructions on the last allowed step, when the tool menu is
// taken away. Without it the model may write "let me check..." and stop there.
const FINAL_STEP_NOTE =
  'You have reached the limit of tool calls for this question. Do NOT ask for more tools. '
  + 'Answer now using ONLY the tool results already in the conversation, '
  + 'and say clearly which information you could not get.';

// A tool call written as plain TEXT instead of a real tool call. qwen3 emits its
// native format (<tool_call>{"name": ..., "arguments": ...}</tool_call>); Ollama
// only turns it into a tool call when the request has tools. Without them (our
// last step), or when Ollama fails to parse it, it reaches us as answer text.
const LEAKED_TOOL_CALL = /<\/?tool_call>|\{\s*"name"\s*:\s*"[^"]*"\s*,\s*"arguments"\s*:/;

export function looksLikeLeakedToolCall(text: string): boolean {
  return LEAKED_TOOL_CALL.test(text);
}

export interface AgentOptions {
  model: LanguageModel;
  instructions: string;
  // The conversation so far, ending with the new user message. Read only:
  // the loop never mutates it (see `AgentResult.messages`).
  history: readonly ModelMessage[];
  tools: ToolSet;
  // Runs ONE tool call and never throws (our dispatcher already works this way).
  // Injected, so the loop knows nothing about promos, cards or dates.
  executeTool: (call: ToolCallRequest) => ToolResultPart | Promise<ToolResultPart>;
  // Hard cap on model calls. The last one is made WITHOUT tools.
  maxSteps: number;
  // Sampling settings (temperature...), shared with the evals.
  callSettings?: { temperature?: number };
  onEvent?: (event: AgentEvent) => void;
}

// Why the loop stopped:
//   answer     the model replied without asking for tools (the normal case)
//   max-steps  we hit the cap and forced a final answer without tools
//   length     the reply was cut off by the output token limit
//   leaked-tool-call  the "answer" was a tool call written as text: unusable,
//              so `text` is empty and the caller shows its own message
export type StopReason = 'answer' | 'max-steps' | 'length' | 'leaked-tool-call';

// One tool call as it happened: the raw material of a trajectory eval.
export interface ToolCallRecord {
  step: number;
  toolName: string;
  input: unknown;
  isError: boolean;
  // Same tool + same arguments as an earlier call in this run: not executed.
  repeated: boolean;
}

export type AgentEvent =
  | { type: 'step-start'; step: number; toolsEnabled: boolean }
  | { type: 'tool-call'; step: number; toolName: string; input: unknown; repeated: boolean }
  | { type: 'tool-result'; step: number; toolName: string; result: ToolResultPart }
  | {
      type: 'step-end';
      step: number;
      ms: number;
      usage: LanguageModelUsage;
      finishReason: string;
      toolCalls: number;
    };

export interface AgentResult {
  // The answer to show. Empty when stopReason is 'leaked-tool-call'.
  text: string;
  // What the model actually wrote on the last step, unfiltered (for debugging).
  rawText: string;
  stopReason: StopReason;
  steps: number;
  toolCalls: ToolCallRecord[];
  // ONLY the messages this run added (assistant replies + tool results).
  // The caller appends them to its history if, and only if, the run succeeded.
  messages: ModelMessage[];
  // Input tokens of the last call ≈ how full the context window is now.
  lastInputTokens: number;
}

// Key for "same tool, same arguments", independent of key order:
// {a:1,b:2} and {b:2,a:1} must count as the same call.
function callKey(toolName: string, input: unknown): string {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)]),
      );
    }
    return value;
  };
  return `${toolName}:${JSON.stringify(stable(input))}`;
}

export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const { model, instructions, tools, executeTool, maxSteps, callSettings, onEvent } = options;

  // Our working copy: what we send each step. `added` is what we hand back.
  const messages: ModelMessage[] = [...options.history];
  const added: ModelMessage[] = [];
  const toolCalls: ToolCallRecord[] = [];
  const seen = new Set<string>();
  const append = (...msgs: ModelMessage[]) => {
    messages.push(...msgs);
    added.push(...msgs);
  };

  for (let step = 1; step <= maxSteps; step++) {
    const isLastStep = step === maxSteps;
    onEvent?.({ type: 'step-start', step, toolsEnabled: !isLastStep });

    const started = performance.now();
    const result = await generateText({
      model,
      instructions: isLastStep ? `${instructions}\n\n${FINAL_STEP_NOTE}` : instructions,
      messages,
      // On the last step there is no menu, so the model CAN'T ask for a tool
      // we would refuse to run. Same trick as lesson 02's second call.
      ...(isLastStep ? {} : { tools }),
      ...callSettings,
    });
    append(...result.response.messages);

    onEvent?.({
      type: 'step-end',
      step,
      ms: performance.now() - started,
      usage: result.usage,
      finishReason: result.finishReason,
      toolCalls: result.toolCalls.length,
    });

    const lastInputTokens = result.usage.inputTokens ?? 0;
    const finish = (stopReason: StopReason): AgentResult => ({
      text: stopReason === 'leaked-tool-call' ? '' : result.text,
      rawText: result.text,
      stopReason,
      steps: step,
      toolCalls,
      messages: added,
      lastInputTokens,
    });

    // We look at toolCalls, NOT finishReason === 'tool-calls': some providers
    // (Ollama among them) report 'stop' even when the reply contains tool calls.
    if (result.toolCalls.length === 0) {
      // Never hand raw tool-call syntax to the user as if it were an answer.
      if (looksLikeLeakedToolCall(result.text)) return finish('leaked-tool-call');
      if (result.finishReason === 'length') return finish('length');
      return finish(isLastStep ? 'max-steps' : 'answer');
    }

    // --- Run the requested tools ------------------------------------------------
    // Sequentially and in order: our tools are fast, and a deterministic order
    // makes traces and evals easier to read.
    const results: ToolResultPart[] = [];
    for (const call of result.toolCalls) {
      const key = callKey(call.toolName, call.input);
      const repeated = seen.has(key);
      onEvent?.({ type: 'tool-call', step, toolName: call.toolName, input: call.input, repeated });

      // A repeated call is NOT executed, but it still gets a result: every tool
      // call in the history needs its matching result or the next model call
      // fails. The result is a nudge pointing at the data it already has.
      const toolResult: ToolResultPart = repeated
        ? {
            type: 'tool-result',
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            output: {
              type: 'error-text',
              value: `You already called ${call.toolName} with exactly these arguments in this conversation. `
                + 'Its result is above: use it instead of calling again.',
            },
          }
        : await executeTool(call);
      if (!repeated) seen.add(key);

      toolCalls.push({
        step,
        toolName: call.toolName,
        input: call.input,
        isError: toolResult.output.type.startsWith('error'),
        repeated,
      });
      onEvent?.({ type: 'tool-result', step, toolName: call.toolName, result: toolResult });
      results.push(toolResult);
    }
    // One tool message with all the results of this step, matched by toolCallId.
    append({ role: 'tool', content: results });
  }

  // Unreachable: the last step has no tools, so it always returns above.
  throw new Error(`Agent loop ended without an answer (maxSteps=${maxSteps})`);
}
