// Lesson 03: grades ONE model decision against a case's expectation.
// Pure and deterministic: same tool calls in → same verdict out. No model here,
// so a "fail" always means the MODEL decided differently, never that grading
// was flaky.
import type { ArgRule, Expectation } from './cases.ts';
import { normalize } from '../tools/promotions.ts';

// The minimum we need from what the model asked for.
export interface ObservedCall {
  toolName: string;
  input: unknown;
}

export interface Verdict {
  pass: boolean;
  // Human-readable reasons, e.g. 'cap: expected 100000, got (absent)'.
  failures: string[];
}

function show(value: unknown): string {
  return value === undefined ? '(absent)' : JSON.stringify(value);
}

// Returns null when the argument is fine, or a reason when it isn't.
function checkArg(name: string, rule: ArgRule, args: Record<string, unknown>): string | null {
  const actual = args[name];

  if ('absent' in rule) {
    return actual === undefined ? null : `${name}: expected no value, got ${show(actual)}`;
  }
  if ('absentOrNull' in rule) {
    return actual === undefined || actual === null ? null : `${name}: expected none/null, got ${show(actual)}`;
  }

  // { is: ... }: strings are compared the same way the tool compares them
  // ("Itau" == "Itaú"); numbers must be exact (25 is not 0.25).
  const ok = typeof rule.is === 'string'
    ? typeof actual === 'string' && normalize(actual) === normalize(rule.is)
    : actual === rule.is;
  return ok ? null : `${name}: expected ${show(rule.is)}, got ${show(actual)}`;
}

export function checkArgs(rules: Record<string, ArgRule>, input: unknown): string[] {
  // Inputs that are not an object (unparsable tool calls) fail every rule.
  const args = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  return Object.entries(rules)
    .map(([name, rule]) => checkArg(name, rule, args))
    .filter((reason): reason is string => reason !== null);
}

export function grade(expect: Expectation, calls: ObservedCall[]): Verdict {
  const called = calls.map((c) => c.toolName);

  if ('noToolCalls' in expect) {
    return calls.length === 0
      ? { pass: true, failures: [] }
      : { pass: false, failures: [`expected no tool calls, got ${called.join(', ')}`] };
  }

  if ('neverCalls' in expect) {
    return called.includes(expect.neverCalls)
      ? { pass: false, failures: [`must not call ${expect.neverCalls}`] }
      : { pass: true, failures: [] };
  }

  // { calls, args }: at least ONE call to that tool must satisfy every rule.
  // (The model may call the same tool twice; one good call is enough.)
  const candidates = calls.filter((c) => c.toolName === expect.calls);
  if (candidates.length === 0) {
    return {
      pass: false,
      failures: [`expected a call to ${expect.calls}, got ${called.length > 0 ? called.join(', ') : 'no tool calls'}`],
    };
  }

  const attempts = candidates.map((c) => checkArgs(expect.args ?? {}, c.input));
  if (attempts.some((reasons) => reasons.length === 0)) return { pass: true, failures: [] };
  // All candidates failed: report the closest one (fewest wrong arguments).
  const closest = attempts.reduce((best, reasons) => (reasons.length < best.length ? reasons : best));
  return { pass: false, failures: closest };
}
