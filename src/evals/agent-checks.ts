// Lesson 05: grades ONE agent run with plain code. Pure and deterministic:
// the same run in → the same verdicts out. Judge rules are NOT graded here
// (they need a model); they come back as "pending" for judge.ts.
import type { ModelMessage } from 'ai';
import type { AgentResult } from '../agent/loop.ts';
import { normalize } from '../tools/promotions.ts';
import type { AnswerRule, TrajectoryRule } from './agent-cases.ts';
import { checkArgs } from './checks.ts';

// What the grader needs from a run: the last turn's result (its trajectory and
// answer) and the WHOLE conversation (for amountsGrounded).
export interface GradedRun {
  last: Pick<AgentResult, 'text' | 'steps' | 'stopReason' | 'toolCalls'>;
  conversation: ModelMessage[];
}

export interface RuleVerdict {
  rule: string;            // short human label, e.g. 'maxSteps ≤ 4'
  kind: 'trajectory' | 'answer' | 'judge';
  pass: boolean | null;    // null = pending (judge rules, graded later)
  reason?: string;         // why it failed
}

// --- Trajectory ----------------------------------------------------------------

function show(value: unknown): string {
  return JSON.stringify(value);
}

function labelTrajectory(rule: TrajectoryRule): string {
  if ('calls' in rule) return `calls ${rule.calls}${rule.args ? ` ${show(rule.args)}` : ''}`;
  if ('neverCalls' in rule) return `never calls ${rule.neverCalls}`;
  if ('noToolCalls' in rule) return 'no tool calls';
  if ('order' in rule) return `order ${rule.order.join(' → ')}`;
  if ('maxSteps' in rule) return `steps ≤ ${rule.maxSteps}`;
  if ('stopReason' in rule) return `stops with "${rule.stopReason}"`;
  if ('anyOf' in rule) return `any of: ${rule.anyOf.map(labelTrajectory).join(' | ')}`;
  return 'no repeated calls';
}

// Returns null when the rule holds, or the reason it doesn't.
function checkTrajectory(rule: TrajectoryRule, run: GradedRun['last']): string | null {
  const calls = run.toolCalls;
  const names = calls.map((c) => c.toolName);
  const called = names.length > 0 ? names.join(', ') : 'no tool calls';

  if ('calls' in rule) {
    const candidates = calls.filter((c) => c.toolName === rule.calls);
    if (candidates.length === 0) return `got ${called}`;
    const attempts = candidates.map((c) => checkArgs(rule.args ?? {}, c.input));
    if (attempts.some((reasons) => reasons.length === 0)) return null;
    // Same idea as lesson 03: report the closest attempt (fewest wrong args).
    return attempts.reduce((best, r) => (r.length < best.length ? r : best)).join('; ');
  }
  if ('neverCalls' in rule) {
    const n = names.filter((name) => name === rule.neverCalls).length;
    return n === 0 ? null : `called it ${n}×`;
  }
  if ('noToolCalls' in rule) return calls.length === 0 ? null : `got ${called}`;
  if ('order' in rule) {
    // Subsequence check: walk the calls once, advancing through the expected list.
    let next = 0;
    for (const name of names) if (name === rule.order[next]) next++;
    return next === rule.order.length ? null : `got ${called}`;
  }
  if ('maxSteps' in rule) return run.steps <= rule.maxSteps ? null : `took ${run.steps} steps`;
  if ('stopReason' in rule) return run.stopReason === rule.stopReason ? null : `stopped with "${run.stopReason}"`;
  if ('anyOf' in rule) {
    const reasons = rule.anyOf.map((r) => checkTrajectory(r, run));
    return reasons.some((r) => r === null) ? null : reasons.join(' | ');
  }
  // noRepeatedCalls
  const repeats = calls.filter((c) => c.repeated).map((c) => c.toolName);
  return repeats.length === 0 ? null : `repeated ${repeats.join(', ')}`;
}

// --- Amounts ---------------------------------------------------------------------

// Paraguayan-formatted amounts: "1.250.000", "600.000", "1.000". The dot groups
// make them unambiguous; bare numbers ("25", "2026") are percentages, days or
// years, not money, so we leave them alone.
const PY_AMOUNT = /\d{1,3}(?:\.\d{3})+/g;

export function amountsIn(text: string): number[] {
  return [...text.matchAll(PY_AMOUNT)].map((m) => Number(m[0].replaceAll('.', '')));
}

// Every number a tool returned, plus every amount the USER typed: "600.000"
// in the answer is grounded if the user said it. Walks the JSON so raw numbers
// (finalPrice: 500000) and formatted strings ("₲ 500.000") both count.
export function groundedAmounts(conversation: ModelMessage[]): Set<number> {
  const found = new Set<number>();
  const walk = (value: unknown): void => {
    if (typeof value === 'number') found.add(value);
    else if (typeof value === 'string') {
      for (const n of amountsIn(value)) found.add(n);
      // Users also write plain digits: "gasto 600000".
      for (const m of value.matchAll(/\d+/g)) found.add(Number(m[0]));
    } else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === 'object') Object.values(value).forEach(walk);
  };

  for (const message of conversation) {
    if (message.role === 'user') walk(message.content);
    if (message.role === 'tool') {
      for (const part of message.content) {
        if (part.type === 'tool-result' && 'value' in part.output) walk(part.output.value);
      }
    }
  }
  return found;
}

// --- Answer ----------------------------------------------------------------------

function labelAnswer(rule: AnswerRule): string {
  if ('contains' in rule) return `answer contains "${rule.contains}"`;
  if ('notContains' in rule) return `answer lacks "${rule.notContains}"`;
  if ('amountsGrounded' in rule) return 'every ₲ amount comes from a tool or the user';
  return rule.judge;
}

function checkAnswer(rule: Exclude<AnswerRule, { judge: string }>, run: GradedRun): string | null {
  const text = normalize(run.last.text);
  if ('contains' in rule) return text.includes(normalize(rule.contains)) ? null : 'not found';
  if ('notContains' in rule) return text.includes(normalize(rule.notContains)) ? 'found' : null;
  // amountsGrounded
  const sources = groundedAmounts(run.conversation);
  const invented = amountsIn(run.last.text).filter((n) => !sources.has(n));
  return invented.length === 0 ? null : `not in any tool result: ${invented.map((n) => n.toLocaleString('es-PY')).join(', ')}`;
}

// --- Entry point -------------------------------------------------------------------

export function gradeRun(trajectory: TrajectoryRule[], answer: AnswerRule[], run: GradedRun): RuleVerdict[] {
  const verdicts: RuleVerdict[] = trajectory.map((rule) => {
    const reason = checkTrajectory(rule, run.last);
    return { rule: labelTrajectory(rule), kind: 'trajectory', pass: reason === null, ...(reason ? { reason } : {}) };
  });

  for (const rule of answer) {
    if ('judge' in rule) {
      verdicts.push({ rule: rule.judge, kind: 'judge', pass: null });
      continue;
    }
    const reason = checkAnswer(rule, run);
    verdicts.push({ rule: labelAnswer(rule), kind: 'answer', pass: reason === null, ...(reason ? { reason } : {}) });
  }
  return verdicts;
}
