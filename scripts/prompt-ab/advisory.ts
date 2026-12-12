import { JudgmentEngine } from '../../src/engine/judgment-engine.ts';
import type { DecisionContext } from '../../src/engine/decision-context.ts';
import type { JudgmentEngineConfig } from '../../src/engine/types.ts';
import type { PolicyAgentState } from '../../src/policy-task/state-schema.ts';
import { buildPolicyPrompt } from '../../src/policy-task/prompt-builder.ts';
import { computeStateSignals, type AdvisoryPageSignals } from './domain-signals.ts';

export interface DecisionContextAdvisory {
  note: string;
  pages: Array<{
    url: string;
    origin: 'fetchedEvidence' | 'discoveredCandidates';
    decisionContext: DecisionContext | null;
    domainSignals: AdvisoryPageSignals['signals'];
  }>;
}

const ADVISORY_NOTE = [
  '以下是 Engine 预处理出的结构化语义辅助信息（DecisionContext advisory）。',
  '它是参考，不是最终裁决。所有业务判断仍由你（Agent）做出。',
  '如果正文证据强于 metadata，请优先正文证据。',
  '如果 tier 与正文证据冲突，请指出冲突并基于正文证据裁决。',
  'discoveredCandidates 只有 snippet，没有正文时 decisionContext 为 null，domainSignals 基于标题与摘要，证据等级更低。',
].join('\n');

/**
 * Build the group-B advisory layer. Reuses JudgmentEngine.prepareContext for
 * fetched pages and adds fact-only DomainSignals (§8). No verdict fields.
 */
export function buildDecisionContextAdvisory(
  state: PolicyAgentState,
  config: JudgmentEngineConfig,
): DecisionContextAdvisory {
  const engine = new JudgmentEngine(config);
  const signalByUrl = new Map<string, AdvisoryPageSignals>();
  for (const entry of computeStateSignals(state)) {
    signalByUrl.set(`${entry.origin}:${entry.url}`, entry);
  }

  const pages: DecisionContextAdvisory['pages'] = [];
  for (const page of state.fetchedEvidence) {
    const decisionContext = engine.prepareContext({
      topic: state.task.topic,
      candidate: {
        finalUrl: page.finalUrl,
        title: page.title,
        content: page.content,
        kerry_cleaning: page.kerry_cleaning,
      },
    });
    pages.push({
      url: page.finalUrl,
      origin: 'fetchedEvidence',
      decisionContext,
      domainSignals: signalByUrl.get(`fetchedEvidence:${page.finalUrl}`)!.signals,
    });
  }
  for (const candidate of state.discoveredCandidates) {
    pages.push({
      url: candidate.url,
      origin: 'discoveredCandidates',
      decisionContext: null,
      domainSignals: signalByUrl.get(`discoveredCandidates:${candidate.url}`)!.signals,
    });
  }

  return { note: ADVISORY_NOTE, pages };
}

/** Group A prompt: exactly what ask-real-claude.ts sends today — heavy prompt + blank line + state JSON. */
export function buildBaselinePrompt(state: PolicyAgentState): string {
  return [buildPolicyPrompt(), '', JSON.stringify(state, null, 2)].join('\n');
}

/** Group B prompt: advisory block prepended; the baseline prompt body stays byte-identical. */
export function buildAdvisoryPrompt(state: PolicyAgentState, config: JudgmentEngineConfig): string {
  const advisory = buildDecisionContextAdvisory(state, config);
  const advisoryBlock = [
    '### DecisionContext Advisory',
    advisory.note,
    '',
    JSON.stringify(advisory, null, 2),
    '',
    '### Original Heavy Prompt',
  ].join('\n');
  return [advisoryBlock, buildBaselinePrompt(state)].join('\n');
}