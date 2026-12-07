// Lesson 03: the eval runner. For every case it asks the model the question N
// times, grades each FIRST decision (which tools, which arguments), prints a
// table of pass rates and saves the whole run as JSON to compare runs later.
//
// Usage:
//   npm run eval                          # all cases, 3 trials each
//   npm run eval -- --trials 5            # more trials = more reliable rates
//   npm run eval -- --case cap            # only cases whose id contains "cap"
//   npm run eval -- --label think-on      # name the run (shows in the file name)
import { execSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { generateText } from 'ai';
import { config } from '../config.ts';
import { callSettings, model } from '../model.ts';
import { buildSystemPrompt } from '../prompts/system.ts';
import { tools } from '../tools/index.ts';
import { cases, evalCards } from './cases.ts';
import { grade, type ObservedCall } from './checks.ts';

const { values: args } = parseArgs({
  options: {
    trials: { type: 'string', default: '3' },
    case: { type: 'string' },
    label: { type: 'string', default: 'run' },
  },
});
const trials = Number(args.trials);
const selected = cases.filter((c) => args.case === undefined || c.id.includes(args.case));
if (selected.length === 0) throw new Error(`No case id contains "${args.case}"`);

interface TrialResult {
  pass: boolean;
  failures: string[];
  calls: ObservedCall[];
  text: string;
  seconds: number;
  error?: string;
}

// The exact same request the chat makes in its first call (lesson 02), but
// with a frozen date, fixed cards and the case's history.
async function runTrial(c: (typeof cases)[number]): Promise<TrialResult> {
  const now = new Date(c.now);
  const started = performance.now();
  try {
    const result = await generateText({
      model,
      instructions: buildSystemPrompt({ cards: evalCards, now }),
      messages: [...(c.history ?? []), { role: 'user', content: c.question }],
      tools,
      ...callSettings,
    });
    const calls = result.toolCalls.map((call) => ({ toolName: call.toolName, input: call.input }));
    const verdict = grade(c.expect, calls);
    return { ...verdict, calls, text: result.text, seconds: (performance.now() - started) / 1000 };
  } catch (error) {
    // An infrastructure error (Ollama down, timeout) counts as a fail, but is
    // reported separately so you don't blame the model for a network problem.
    const message = error instanceof Error ? error.message : String(error);
    return { pass: false, failures: [], calls: [], text: '', seconds: (performance.now() - started) / 1000, error: message };
  }
}

// Which code produced these numbers? Without this, old results can't be compared.
function gitVersion(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD').toString().trim();
    const dirty = execSync('git status --porcelain').toString().trim() !== '';
    return dirty ? `${sha}+uncommitted` : sha;
  } catch {
    return 'unknown';
  }
}

console.log(`Evals · ${config.model} · think=${config.think} · ${selected.length} cases × ${trials} trials\n`);

const results = [];
for (const c of selected) {
  // Sequential on purpose: Ollama on one machine would queue parallel requests
  // anyway, and the latency numbers would include waiting time.
  const runs: TrialResult[] = [];
  process.stdout.write(`${c.id.padEnd(28)}`);
  for (let i = 0; i < trials; i++) {
    const r = await runTrial(c);
    runs.push(r);
    process.stdout.write(r.error ? 'E' : r.pass ? '✔' : '✖');
  }
  const passed = runs.filter((r) => r.pass).length;
  const avgSeconds = runs.reduce((sum, r) => sum + r.seconds, 0) / runs.length;
  console.log(`  ${passed}/${trials}  ${avgSeconds.toFixed(1)}s`);

  // Distinct failure reasons, with how often each happened.
  const reasons = new Map<string, number>();
  for (const r of runs) {
    for (const reason of r.error ? [`ERROR: ${r.error}`] : r.failures) {
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    }
  }
  if (reasons.size > 0) console.log(`    ↳ ${c.checks}`);
  for (const [reason, count] of reasons) console.log(`      ${count}× ${reason}`);

  results.push({ id: c.id, checks: c.checks, passed, trials, avgSeconds, runs });
}

const totalPassed = results.reduce((sum, r) => sum + r.passed, 0);
const total = results.length * trials;
const casesAllPassed = results.filter((r) => r.passed === trials).length;
console.log(`\nTotal: ${totalPassed}/${total} trials (${Math.round((totalPassed / total) * 100)}%) · `
  + `${casesAllPassed}/${results.length} cases passed every trial`);

// Save the run. The Ollama URL is left out on purpose: it has your hostname.
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const file = new URL(`../../evals/results/${stamp}-${args.label}.json`, import.meta.url);
await mkdir(new URL('.', file), { recursive: true });
await writeFile(file, JSON.stringify({
  label: args.label,
  date: new Date().toISOString(),
  code: gitVersion(),
  settings: { model: config.model, think: config.think, numCtx: config.numCtx, ...callSettings, trials },
  summary: { totalPassed, total, casesAllPassed, cases: results.length },
  results,
}, null, 2));
console.log(`Saved: evals/results/${stamp}-${args.label}.json`);
