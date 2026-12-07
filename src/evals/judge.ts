// Lesson 05: the LLM judge. Grades the rules plain code can't check well
// ("it says the promo expired"): a local model reads the conversation and the
// answer and decides if ONE statement is true.
//
// Design choices that make a small local judge more reliable:
//   - one statement per call: a 14B model mixes things up when grading many;
//   - yes/no statements, written as concrete facts (see agent-cases.ts);
//   - structured output (Ollama constrains the JSON), so we never parse prose;
//   - a short reason BEFORE the verdict: it explains itself first, then decides;
//   - temperature 0: the same answer should get the same grade;
//   - "if unsure, false": a lenient judge hides failures, a strict one shows them.
//
// The judge is still a model: it CAN be wrong. Code rules always outrank it.
import { generateText, Output } from 'ai';
import { z } from 'zod';
import { judgeModel } from '../model.ts';

const JUDGE_INSTRUCTIONS = `You are a strict grader for a shopping assistant from Paraguay that answers in Spanish.
You get the user's messages, the assistant's final answer and ONE statement about that answer.
Decide whether the statement is TRUE for the answer.

Rules:
- Judge ONLY what the answer actually says. Do not assume, do not fill gaps, do not judge whether the advice is good.
- Implicit or partial is not enough: if the statement says the answer "warns" or "mentions" something, it must be clearly there.
- If you are unsure, the verdict is false.
- Write the reason in English, in one or two short sentences, quoting the relevant words of the answer if any.`;

const JudgeOutput = z.object({
  // Reason first, on purpose: the model writes its justification and THEN
  // decides, instead of deciding first and inventing a justification after.
  reason: z.string().describe('One or two short sentences, quoting the answer when possible.'),
  verdict: z.boolean().describe('true only if the statement clearly holds for the answer.'),
});

export interface JudgeVerdict {
  pass: boolean | null;  // null = the judge itself failed (not the agent's fault)
  reason: string;
}

export async function judge(input: { userMessages: string[]; answer: string; statement: string }): Promise<JudgeVerdict> {
  const prompt = [
    'USER MESSAGES:',
    ...input.userMessages.map((m, i) => `${i + 1}. ${m}`),
    '',
    'ASSISTANT FINAL ANSWER:',
    input.answer || '(empty answer)',
    '',
    `STATEMENT: ${input.statement}`,
  ].join('\n');

  try {
    const { output } = await generateText({
      model: judgeModel,
      instructions: JUDGE_INSTRUCTIONS,
      prompt,
      output: Output.object({ schema: JudgeOutput }),
      temperature: 0,
    });
    return { pass: output.verdict, reason: output.reason };
  } catch (error) {
    // Unparsable JSON, Ollama down, model not pulled... Reported apart from
    // real fails, like infrastructure errors in the lesson 03 runner.
    const message = error instanceof Error ? error.message : String(error);
    return { pass: null, reason: `judge error: ${message}` };
  }
}
