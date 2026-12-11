// Lesson 05: the agent (multi-turn) eval runner. Runs the FULL agent loop on
// every case and grades the trajectory and the final answer. Two phases:
//
//   1. AGENT: run every case × trial with the agent model; grade code rules.
//   2. JUDGE: grade the pending judge rules with the judge model.
//
// Why two phases: the Pro has 24 GB. Agent and judge models may not fit in
// memory together, and alternating them makes Ollama reload a model on every
// switch. Two phases = one switch. Bonus: a saved run can be judged again
// (--rejudge) with another judge, without re-running the slow agent part.
//
// Usage:
//   npm run eval:agent                               # all cases, 3 trials each
//   npm run eval:agent -- --case best-day --trials 1 # quick check of one case
//   npm run eval:agent -- --label prompt-v2          # name the run
//   npm run eval:agent -- --rejudge evals/results/<file>.json   # phase 2 only
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import type { ModelMessage } from 'ai';
import { runAgent } from '../agent/loop.ts';
import { finalizeAnswer } from '../answer.ts';
import { config } from '../config.ts';
import { callSettings, model } from '../model.ts';
import { buildSystemPrompt } from '../prompts/system.ts';
import { executeToolCall, tools, type ToolContext } from '../tools/index.ts';
import { loadPromotions } from '../tools/promotions.ts';
import { agentCases, type AgentEvalCase } from './agent-cases.ts';
import { gradeRun, type GradedRun, type RuleVerdict } from './agent-checks.ts';
import { evalCards } from './cases.ts';
import { createSandbox, snapshot } from './sandbox.ts';
import { loadCards } from '../tools/cards.ts';
import { judge } from './judge.ts';
import { fileStamp, gitVersion } from './run-info.ts';

const { values: args } = parseArgs({
  options: {
    trials: { type: 'string', default: '3' },
    case: { type: 'string' },
    label: { type: 'string', default: 'run' },
    rejudge: { type: 'string' },
  },
});

// --- What we store per trial --------------------------------------------------------

interface Trial {
  seconds: number;
  run?: GradedRun;     // absent when the agent crashed
  error?: string;      // infrastructure error (Ollama down...), not the model's fault
  verdicts: RuleVerdict[];
}

interface CaseResult {
  id: string;
  checks: string;
  turns: string[];
  trials: Trial[];
}

// A trial passes when EVERY rule passed. A pending or judge-errored rule
// (pass: null) is not a pass: we can't claim what we couldn't check.
const trialPassed = (t: Trial) => !t.error && t.verdicts.every((v) => v.pass === true);

// --- Phase 1: the agent --------------------------------------------------------------

const promotions = await loadPromotions();

// Same setup the chat uses (system prompt, tools, step cap), but with a frozen
// date and the fixed eval cards, so results don't depend on today or my cards file.
async function runTrial(c: AgentEvalCase): Promise<Trial> {
  const now = new Date(c.now);
  // A fresh copy of the data files per TRIAL: write tools can't leak a change
  // from one trial (or case) into the next, nor touch my real data/.
  const ctx: ToolContext = { promotions, dataDir: await createSandbox(c.seed ?? { cards: evalCards }), now };
  const before = await snapshot(ctx.dataDir);
  const conversation: ModelMessage[] = [];
  const started = performance.now();

  try {
    let last: GradedRun['last'] | undefined;
    // Every turn runs the full loop on the history the previous turns left,
    // exactly like typing the messages one by one in the chat.
    for (const turn of c.turns) {
      conversation.push({ role: 'user', content: turn });
      const result = await runAgent({
        model,
        // Rebuilt every turn, like the chat: a card added in turn 1 is in the
        // prompt of turn 2.
        instructions: buildSystemPrompt({ cards: await loadCards(ctx.dataDir), now }),
        history: conversation,
        tools,
        executeTool: (call) => executeToolCall(call, ctx),
        maxSteps: config.maxSteps,
        callSettings,
      });
      conversation.push(...result.messages);
      // Grade what the user would SEE: model text + notices added by code.
      last = { text: finalizeAnswer(result.text, result.messages), steps: result.steps, stopReason: result.stopReason, toolCalls: result.toolCalls };
    }
    const run: GradedRun = { last: last!, conversation, before, after: await snapshot(ctx.dataDir) };
    return { seconds: (performance.now() - started) / 1000, run, verdicts: gradeRun(c.trajectory, c.answer, run, c.state) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { seconds: (performance.now() - started) / 1000, error: message, verdicts: [] };
  }
}

async function phaseAgent(selected: AgentEvalCase[], trials: number): Promise<CaseResult[]> {
  console.log(`Phase 1 · agent ${config.model} · think=${config.think} · max ${config.maxSteps} steps · `
    + `${selected.length} cases × ${trials} trials\n`);
  const results: CaseResult[] = [];
  for (const c of selected) {
    process.stdout.write(`  ${c.id.padEnd(30)}`);
    const caseTrials: Trial[] = [];
    // Sequential on purpose: one Ollama would queue parallel calls anyway.
    for (let i = 0; i < trials; i++) {
      const t = await runTrial(c);
      caseTrials.push(t);
      process.stdout.write(t.error ? ' E' : ` ${t.seconds.toFixed(0)}s`);
    }
    process.stdout.write('\n');
    results.push({ id: c.id, checks: c.checks, turns: c.turns, trials: caseTrials });
  }
  return results;
}

// --- Phase 2: the judge --------------------------------------------------------------

async function phaseJudge(results: CaseResult[]): Promise<void> {
  const pending = results.flatMap((r) => r.trials.filter((t) => t.run).flatMap((t) => t.verdicts.filter((v) => v.kind === 'judge')));
  console.log(`\nPhase 2 · judge ${config.judgeModel} · ${pending.length} statements`);
  for (const r of results) {
    for (const t of r.trials) {
      if (!t.run) continue;
      for (const v of t.verdicts) {
        if (v.kind !== 'judge') continue;
        const verdict = await judge({ userMessages: r.turns, answer: t.run.last.text, statement: v.rule });
        v.pass = verdict.pass;
        v.reason = verdict.reason;
        process.stdout.write(verdict.pass === null ? 'E' : verdict.pass ? '✔' : '✖');
      }
    }
  }
  process.stdout.write('\n');
}

// --- Report --------------------------------------------------------------------------

function report(results: CaseResult[]) {
  console.log('\nResults (✔ every rule passed · ✖ some rule failed · E error)\n');
  for (const r of results) {
    const marks = r.trials.map((t) => (t.error ? 'E' : trialPassed(t) ? '✔' : '✖')).join('');
    const passed = r.trials.filter(trialPassed).length;
    const ok = r.trials.filter((t) => t.run);
    const avg = (f: (t: Trial) => number) => (ok.length ? ok.reduce((s, t) => s + f(t), 0) / ok.length : 0);
    console.log(`${r.id.padEnd(30)} ${marks}  ${passed}/${r.trials.length}  `
      + `${avg((t) => t.seconds).toFixed(0)}s  ${avg((t) => t.run!.last.steps).toFixed(1)} steps`);

    // Distinct failures across trials, with how often each happened.
    const failures = new Map<string, number>();
    for (const t of r.trials) {
      const lines = t.error
        ? [`ERROR: ${t.error}`]
        : t.verdicts.filter((v) => v.pass !== true).map((v) => `[${v.kind}] ${v.rule}${v.reason ? ` — ${v.reason}` : ''}`);
      for (const line of lines) failures.set(line, (failures.get(line) ?? 0) + 1);
    }
    if (failures.size > 0) console.log(`    ↳ ${r.checks}`);
    for (const [line, n] of failures) console.log(`      ${n}× ${line}`);
  }

  // Pass rate per KIND of rule: tells you WHERE the agent is weak.
  const all = results.flatMap((r) => r.trials.flatMap((t) => t.verdicts));
  const rate = (kind: RuleVerdict['kind']) => {
    const vs = all.filter((v) => v.kind === kind);
    const p = vs.filter((v) => v.pass === true).length;
    return `${p}/${vs.length} (${vs.length ? Math.round((p / vs.length) * 100) : 0}%)`;
  };
  const trials = results.flatMap((r) => r.trials);
  const passed = trials.filter(trialPassed).length;
  const summary = {
    trialsPassed: passed,
    trials: trials.length,
    casesAllPassed: results.filter((r) => r.trials.every(trialPassed)).length,
    cases: results.length,
    rules: { trajectory: rate('trajectory'), answer: rate('answer'), state: rate('state'), judge: rate('judge') },
  };
  console.log(`\nRules: trajectory ${summary.rules.trajectory} · answer ${summary.rules.answer} · state ${summary.rules.state} · judge ${summary.rules.judge}`);
  console.log(`Total: ${passed}/${trials.length} trials (${Math.round((passed / trials.length) * 100)}%) · `
    + `${summary.casesAllPassed}/${results.length} cases passed every trial`);
  return summary;
}

async function save(label: string, settings: object, results: CaseResult[], summary: object, extra: object = {}) {
  const name = `${fileStamp()}-agent-${label}.json`;
  const file = new URL(`../../evals/results/${name}`, import.meta.url);
  await mkdir(new URL('.', file), { recursive: true });
  // The Ollama URL is left out on purpose: it has your hostname.
  await writeFile(file, JSON.stringify({
    kind: 'agent', label, date: new Date().toISOString(), code: gitVersion(), settings, ...extra, summary, results,
  }, null, 2));
  console.log(`Saved: evals/results/${name}`);
}

// --- Main ----------------------------------------------------------------------------

if (args.rejudge) {
  // Phase 2 only, on a saved run: same agent answers, (possibly) another judge.
  const saved = JSON.parse(await readFile(args.rejudge, 'utf8'));
  if (saved.kind !== 'agent') throw new Error(`${args.rejudge} is not an agent eval run`);
  const results: CaseResult[] = saved.results;
  for (const t of results.flatMap((r) => r.trials)) {
    for (const v of t.verdicts) if (v.kind === 'judge') { v.pass = null; delete v.reason; }
  }
  await phaseJudge(results);
  const summary = report(results);
  await save(args.label === 'run' ? 'rejudge' : args.label, { ...saved.settings, judgeModel: config.judgeModel }, results, summary,
    { rejudgedFrom: args.rejudge });
} else {
  const trials = Number(args.trials);
  const selected = agentCases.filter((c) => args.case === undefined || c.id.includes(args.case));
  if (selected.length === 0) throw new Error(`No agent case id contains "${args.case}"`);

  const results = await phaseAgent(selected, trials);
  await phaseJudge(results);
  const summary = report(results);
  await save(args.label, {
    model: config.model, judgeModel: config.judgeModel, think: config.think, numCtx: config.numCtx,
    maxSteps: config.maxSteps, ...callSettings, trials,
  }, results, summary);
}
