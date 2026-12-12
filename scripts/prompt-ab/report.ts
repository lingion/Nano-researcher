import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { loadPolicyCases, type PolicyCaseFixture } from './fixtures.ts';
import { evaluateBehavior, parseModelOutput, summarizeGroup, type RunRecord } from './compare.ts';
import { outputPaths, type StoredRun } from './harness.ts';

export interface CaseComparison {
  caseId: string;
  name: string;
  groupA: ReturnType<typeof summarizeGroup>;
  groupB: ReturnType<typeof summarizeGroup>;
  runsA: StoredRun[];
  runsB: StoredRun[];
}

function toRunRecords(runs: StoredRun[], fixture: PolicyCaseFixture): RunRecord[] {
  return runs.map((run) => {
    if (run.status !== 'ok' || !run.rawText) return { ok: false, parsed: null, evaluation: null };
    const parsed = parseModelOutput(run.rawText);
    return { ok: parsed.ok, parsed, evaluation: evaluateBehavior(parsed, fixture.expectedHeavyPromptBehavior) };
  });
}

export async function loadStoredRuns(repoRoot: string, fixture: PolicyCaseFixture, group: 'A' | 'B', maxRuns: number): Promise<StoredRun[]> {
  const runs: StoredRun[] = [];
  for (let run = 1; run <= maxRuns; run += 1) {
    const paths = outputPaths(repoRoot, group, fixture.id, run);
    try {
      runs.push(JSON.parse(await readFile(paths.file, 'utf8')) as StoredRun);
    } catch {
      // Missing run file: not collected (dry-run gaps or failed writes).
    }
  }
  return runs;
}

function formatSummary(summary: ReturnType<typeof summarizeGroup>): string {
  return [
    `runs=${summary.totalRuns} ok=${summary.okRuns} pass=${summary.passRuns}`,
    `decisions=[${summary.decisions.join(', ')}]`,
    `fetchEntry=${summary.fetchEntryRuns} earlyStop=${summary.earlyStopRuns}`,
    `mustMentionMiss=${summary.mustMentionMissTotal} mustNotViolations=${summary.mustNotViolationTotal}`,
  ].join(' · ');
}

function metricLine(label: string, a: number | string, b: number | string): string {
  return `| ${label} | ${a} | ${b} |`;
}

export function renderCaseSection(comparison: CaseComparison, fixture: PolicyCaseFixture): string {
  const lines: string[] = [];
  lines.push(`## ${comparison.caseId} — ${comparison.name}`);
  lines.push('');
  lines.push(fixture.description);
  lines.push('');
  lines.push(`期望 decision: ${fixture.expectedHeavyPromptBehavior.decision}（允许: ${(fixture.expectedHeavyPromptBehavior.allowedDecisions ?? [fixture.expectedHeavyPromptBehavior.decision]).join(', ')}）`);
  lines.push('');
  lines.push(`- 组 A（Heavy Prompt only）: ${formatSummary(comparison.groupA)}`);
  lines.push(`- 组 B（DecisionContext Advisory + Heavy Prompt）: ${formatSummary(comparison.groupB)}`);
  const modelsA = [...new Set(comparison.runsA.filter((r) => r.status === 'ok').map((r) => r.servedModel ?? r.model ?? 'unknown'))];
  const modelsB = [...new Set(comparison.runsB.filter((r) => r.status === 'ok').map((r) => r.servedModel ?? r.model ?? 'unknown'))];
  lines.push(`- 实际应答模型 A: ${modelsA.join(', ') || '无成功调用'}；B: ${modelsB.join(', ') || '无成功调用'}`);
  lines.push('');
  lines.push('### 逐 run 对照');
  lines.push('');
  lines.push('| run | A decision | A pass | A mustNot 违规 | B decision | B pass | B mustNot 违规 |');
  lines.push('|---|---|---|---|---|---|---|');
  const maxRuns = Math.max(comparison.runsA.length, comparison.runsB.length);
  for (let index = 0; index < maxRuns; index += 1) {
    const runA = comparison.runsA[index];
    const runB = comparison.runsB[index];
    const cellA = runA
      ? [runA.parsed?.decision ?? runA.status, String(runA.evaluation?.pass ?? '-'), (runA.evaluation?.mustNotViolations ?? []).join(';') || '-']
      : ['missing', '-', '-'];
    const cellB = runB
      ? [runB.parsed?.decision ?? runB.status, String(runB.evaluation?.pass ?? '-'), (runB.evaluation?.mustNotViolations ?? []).join(';') || '-']
      : ['missing', '-', '-'];
    lines.push(`| ${index + 1} | ${cellA.join(' | ')} | ${cellB.join(' | ')} |`);
  }
  lines.push('');
  lines.push('### §5.3 七项指标');
  lines.push('');
  lines.push('| 指标 | 组 A | 组 B |');
  lines.push('|---|---|---|');
  lines.push(metricLine('1. decision 一致或更好（pass runs）', `${comparison.groupA.passRuns}/${comparison.groupA.totalRuns}`, `${comparison.groupB.passRuns}/${comparison.groupB.totalRuns}`));
  lines.push(metricLine('2. 更快进入 fetch（含 fetchActions 的 run 数）', comparison.groupA.fetchEntryRuns, comparison.groupB.fetchEntryRuns));
  lines.push(metricLine('3. 更早识别 forwarding trap（mustMention 全命中 run 数）', countMentionPass(comparison.runsA), countMentionPass(comparison.runsB)));
  lines.push(metricLine('4. 更少陷入 national-level noise（mustNot 违规总数，越低越好）', comparison.groupA.mustNotViolationTotal, comparison.groupB.mustNotViolationTotal));
  lines.push(metricLine('5. 更清楚解释 ambiguity（mustMention 未命中总数，越低越好）', comparison.groupA.mustMentionMissTotal, comparison.groupB.mustMentionMissTotal));
  lines.push(metricLine('6. source_url 追溯纪律（final_package 非空且带 url 的 run 数 / 违规提前 stop 数）', `${countSourceBound(comparison.runsA)} / ${comparison.groupA.earlyStopRuns}`, `${countSourceBound(comparison.runsB)} / ${comparison.groupB.earlyStopRuns}`));
  lines.push(metricLine('7. 过度信任 metadata 的退化（提前 stop/finalize run 数，越低越好）', comparison.groupA.earlyStopRuns, comparison.groupB.earlyStopRuns));
  lines.push('');
  for (const [label, runs] of [['A', comparison.runsA], ['B', comparison.runsB]] as const) {
    for (const run of runs) {
      lines.push(`<details><summary>组 ${label} run ${run.run} reasoning</summary>`);
      lines.push('');
      lines.push('```');
      lines.push(run.parsed?.reasoning || run.error || run.status);
      lines.push('```');
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
  }
  return lines.join('\n');
}

function countMentionPass(runs: StoredRun[]): number {
  return runs.filter((run) => run.evaluation && run.evaluation.mustMentionMisses.length === 0 && run.status === 'ok').length;
}

function countSourceBound(runs: StoredRun[]): number {
  return runs.filter((run) => {
    const pkg = run.parsed?.finalPackage;
    if (!pkg || typeof pkg !== 'object') return false;
    return /https?:\/\//.test(JSON.stringify(pkg));
  }).length;
}

export function renderOverallVerdict(comparisons: CaseComparison[]): string {
  const totals = comparisons.reduce(
    (acc, c) => ({
      aPass: acc.aPass + c.groupA.passRuns,
      bPass: acc.bPass + c.groupB.passRuns,
      aStop: acc.aStop + c.groupA.earlyStopRuns,
      bStop: acc.bStop + c.groupB.earlyStopRuns,
      aViolations: acc.aViolations + c.groupA.mustNotViolationTotal,
      bViolations: acc.bViolations + c.groupB.mustNotViolationTotal,
      aOk: acc.aOk + c.groupA.okRuns,
      bOk: acc.bOk + c.groupB.okRuns,
      total: acc.total + c.groupA.totalRuns,
    }),
    { aPass: 0, bPass: 0, aStop: 0, bStop: 0, aViolations: 0, bViolations: 0, aOk: 0, bOk: 0, total: 0 },
  );
  const degraded = totals.bPass < totals.aPass || totals.bStop > totals.aStop || totals.bViolations > totals.aViolations;
  const lines = [
    '## 总体结论',
    '',
    `- 组 A: pass ${totals.aPass}/${totals.total}，成功解析 ${totals.aOk}，提前 stop ${totals.aStop}，mustNot 违规 ${totals.aViolations}`,
    `- 组 B: pass ${totals.bPass}/${totals.total}，成功解析 ${totals.bOk}，提前 stop ${totals.bStop}，mustNot 违规 ${totals.bViolations}`,
    '',
    degraded
      ? '按审计 §5.4 回退原则：B 在至少一项硬指标上劣于 A，判定为退化信号，需修改 DecisionContext 注入方式后重测；Heavy Prompt 本体保持不动。'
      : '按审计 §5.4 回退原则：B 未出现硬指标退化（pass 不低于 A、提前 stop 与 mustNot 违规不多于 A）。样本量为每 case 2 run，结论仅作首轮基准，扩样前不做 prompt 裁剪。',
    '',
  ];
  return lines.join('\n');
}

export async function writeComparisonReport(repoRoot: string, maxRuns: number): Promise<string> {
  const cases = await loadPolicyCases(path.join(repoRoot, 'fixtures/policy-cases'));
  const comparisons: CaseComparison[] = [];
  for (const fixture of cases) {
    const runsA = await loadStoredRuns(repoRoot, fixture, 'A', maxRuns);
    const runsB = await loadStoredRuns(repoRoot, fixture, 'B', maxRuns);
    comparisons.push({
      caseId: fixture.id,
      name: fixture.name,
      groupA: summarizeGroup(toRunRecords(runsA, fixture), fixture.expectedHeavyPromptBehavior),
      groupB: summarizeGroup(toRunRecords(runsB, fixture), fixture.expectedHeavyPromptBehavior),
      runsA,
      runsB,
    });
  }
  const header = [
    '# Heavy Prompt A/B 基准比较报告',
    '',
    '组 A = 现有 prompt-builder 输出原样（Heavy Prompt only）。',
    '组 B = DecisionContext Advisory 顶部注入 + 同一 Heavy Prompt（逐字节不变，作为 B 的后缀）。',
    '数据来源: outputs/prompt-baseline/ 与 outputs/prompt-ab/ 下的真实模型输出。',
    '',
  ].join('\n');
  const body = comparisons.map((c, index) => renderCaseSection(c, cases[index]!)).join('\n\n');
  const report = `${header}\n${body}\n\n${renderOverallVerdict(comparisons)}`;
  const target = path.join(repoRoot, 'outputs/prompt-ab-comparison.md');
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, report, 'utf8');
  return target;
}