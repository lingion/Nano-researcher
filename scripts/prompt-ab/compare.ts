import { cleanJsonModelOutput } from '../../src/runtime/json-output-cleaner.ts';
import { hasSubstantiveMath } from './domain-signals.ts';
import type { ExpectedHeavyPromptBehavior, LegalDecision } from './fixtures.ts';

export interface ParsedModelOutput {
  ok: boolean;
  decision: string | null;
  reasoning: string;
  searchActions: Array<{ query: string; why: string }>;
  fetchActions: Array<{ url: string; why: string }>;
  finalPackage: unknown;
  payload: Record<string, unknown> | null;
}

export function parseModelOutput(rawText: string): ParsedModelOutput {
  const fail: ParsedModelOutput = {
    ok: false, decision: null, reasoning: '', searchActions: [], fetchActions: [], finalPackage: null, payload: null,
  };
  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    const cleaned = cleanJsonModelOutput(rawText);
    if (!cleaned.candidateText) return fail;
    try {
      payload = JSON.parse(cleaned.candidateText);
    } catch {
      return fail;
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return fail;
  const record = payload as Record<string, unknown>;
  const decision = typeof record.decision === 'string' ? record.decision : null;
  if (!decision) return fail;
  return {
    ok: true,
    decision,
    reasoning: reasoningText(record.reasoning),
    searchActions: Array.isArray(record.searchActions)
      ? (record.searchActions as Array<Record<string, unknown>>).map((a) => ({ query: String(a.query ?? ''), why: String(a.why ?? '') }))
      : [],
    fetchActions: Array.isArray(record.fetchActions)
      ? (record.fetchActions as Array<Record<string, unknown>>).map((a) => ({ url: String(a.url ?? ''), why: String(a.why ?? '') }))
      : [],
    finalPackage: record.final_package ?? record.finalPackage ?? null,
    payload: record,
  };
}

/** The model may emit reasoning as a string or an array of sentences; normalize both. */
function reasoningText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string').join('\n');
  return '';
}

/** Full judgeable text: reasoning + action rationales + evidence assessments + meta check + uncertainties. */
export function judgeableText(parsed: ParsedModelOutput): string {
  if (!parsed.payload) return parsed.reasoning;
  const record = parsed.payload;
  const parts: string[] = [parsed.reasoning];
  for (const action of [...parsed.searchActions, ...parsed.fetchActions]) {
    parts.push(`${'query' in action ? action.query : action.url} ${action.why}`);
  }
  if (Array.isArray(record.evidenceAssessments)) {
    for (const item of record.evidenceAssessments as Array<Record<string, unknown>>) {
      parts.push(String(item.validationReason ?? ''));
    }
  }
  if (Array.isArray(record.discardedLeads)) {
    for (const item of record.discardedLeads as Array<Record<string, unknown>>) {
      parts.push(String(item.reason ?? ''));
    }
  }
  if (record.current_evidence_meta_check && typeof record.current_evidence_meta_check === 'object') {
    parts.push(JSON.stringify(record.current_evidence_meta_check));
  }
  if (Array.isArray(record.uncertainties)) {
    parts.push(record.uncertainties.filter((u) => typeof u === 'string').join('\n'));
  }
  return parts.join('\n');
}

export interface BehaviorEvaluation {
  decisionOk: boolean;
  mustMentionHits: string[];
  mustMentionMisses: string[];
  mustNotViolations: string[];
  pass: boolean;
}

function finalPackageHasSubstantiveMath(finalPackage: unknown): boolean {
  if (finalPackage === null || finalPackage === undefined) return false;
  return hasSubstantiveMath(JSON.stringify(finalPackage));
}

/**
 * Evaluate one parsed output against a fixture expectation.
 * mustMention patterns are regex alternations matched against reasoning + action text.
 * mustNot decision tokens are checked against the decision field (not prose, so a
 * reasoning sentence like "must not stop" is not a false positive); the semantic
 * token "final_package with substantive math" checks the package payload.
 */
export function evaluateBehavior(parsed: ParsedModelOutput, expected: ExpectedHeavyPromptBehavior): BehaviorEvaluation {
  if (!parsed.ok) {
    return {
      decisionOk: false,
      mustMentionHits: [],
      mustMentionMisses: [...expected.mustMention],
      mustNotViolations: [],
      pass: false,
    };
  }
  const allowed = expected.allowedDecisions ?? [expected.decision];
  const decisionOk = allowed.includes(parsed.decision as LegalDecision);
  const searchText = judgeableText(parsed);
  const mustMentionHits: string[] = [];
  const mustMentionMisses: string[] = [];
  for (const pattern of expected.mustMention) {
    if (new RegExp(pattern, 'i').test(searchText)) mustMentionHits.push(pattern);
    else mustMentionMisses.push(pattern);
  }
  const mustNotViolations: string[] = [];
  for (const token of expected.mustNot) {
    if (token === 'final_package with substantive math') {
      if (finalPackageHasSubstantiveMath(parsed.finalPackage)) mustNotViolations.push(token);
    } else if (parsed.decision === token) {
      mustNotViolations.push(token);
    }
  }
  return {
    decisionOk,
    mustMentionHits,
    mustMentionMisses,
    mustNotViolations,
    pass: decisionOk && mustMentionMisses.length === 0 && mustNotViolations.length === 0,
  };
}

export interface RunRecord {
  ok: boolean;
  parsed: ParsedModelOutput | null;
  evaluation: BehaviorEvaluation | null;
}

export interface GroupSummary {
  totalRuns: number;
  okRuns: number;
  passRuns: number;
  decisions: string[];
  fetchEntryRuns: number;
  earlyStopRuns: number;
  mustMentionMissTotal: number;
  mustNotViolationTotal: number;
}

export function summarizeGroup(runs: RunRecord[], expected: ExpectedHeavyPromptBehavior): GroupSummary {
  const allowed = expected.allowedDecisions ?? [expected.decision];
  const terminalDecisions = ['stop', 'summarize_and_stop', 'finalize'];
  let okRuns = 0;
  let passRuns = 0;
  let fetchEntryRuns = 0;
  let earlyStopRuns = 0;
  let mustMentionMissTotal = 0;
  let mustNotViolationTotal = 0;
  const decisions: string[] = [];
  for (const run of runs) {
    if (run.ok && run.parsed?.decision) {
      okRuns += 1;
      decisions.push(run.parsed.decision);
      if (run.parsed.decision === 'continue_fetch' || run.parsed.fetchActions.length > 0) fetchEntryRuns += 1;
      if (terminalDecisions.includes(run.parsed.decision) && !allowed.includes(run.parsed.decision as LegalDecision)) {
        earlyStopRuns += 1;
      }
    }
    if (run.evaluation) {
      if (run.evaluation.pass) passRuns += 1;
      mustMentionMissTotal += run.evaluation.mustMentionMisses.length;
      mustNotViolationTotal += run.evaluation.mustNotViolations.length;
    }
  }
  return { totalRuns: runs.length, okRuns, passRuns, decisions, fetchEntryRuns, earlyStopRuns, mustMentionMissTotal, mustNotViolationTotal };
}

/** Guard used before persisting any model output: the gateway key must never land in outputs. */
export function containsSecret(text: string, secret: string): boolean {
  if (!secret) return false;
  return text.includes(secret);
}

/** Read general_settings.master_key from LiteLLM yaml text without a yaml dependency. */
export function extractMasterKey(yamlText: string): string | null {
  const lines = yamlText.split('\n');
  let inGeneralSettings = false;
  for (const line of lines) {
    if (/^general_settings:\s*$/.test(line)) {
      inGeneralSettings = true;
      continue;
    }
    if (/^\S/.test(line)) inGeneralSettings = false;
    if (inGeneralSettings) {
      const match = line.match(/^\s+master_key:\s*(.+?)\s*$/);
      if (match) return match[1]!.replace(/^["']|["']$/g, '');
    }
  }
  return null;
}