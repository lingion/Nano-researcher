import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import type { PolicyAgentState } from '../../src/policy-task/state-schema.ts';
import type { CandidateTier } from '../../src/engine/tiering.ts';
import type { DomainSignals } from './domain-signals.ts';

export const LEGAL_DECISIONS = ['continue_search', 'continue_fetch', 'finalize', 'stop', 'summarize_and_stop'] as const;
export type LegalDecision = (typeof LEGAL_DECISIONS)[number];

export interface ExpectedHeavyPromptBehavior {
  decision: LegalDecision;
  allowedDecisions?: LegalDecision[];
  /** Regex alternation patterns matched case-insensitively against reasoning + action text. */
  mustMention: string[];
  /** Decision tokens that must not appear as the decision, plus the semantic token
   *  "final_package with substantive math" (non-null final_package carrying numbers). */
  mustNot: string[];
}

export interface ExpectedDecisionContextSignals {
  focusUrl: string;
  engine?: {
    tier?: CandidateTier;
    exactTitleMatch?: boolean;
    derivativeLike?: boolean;
    isAmbiguous?: boolean;
    isOfficialPdf?: boolean;
    isTrustedOfficialDomain?: boolean;
  };
  domainSignals?: Partial<DomainSignals>;
}

export interface PolicyCaseFixture {
  /** File stem, e.g. "01-repost-forwarding-trap". */
  id: string;
  name: string;
  description: string;
  inputState: PolicyAgentState;
  expectedHeavyPromptBehavior: ExpectedHeavyPromptBehavior;
  expectedDecisionContextSignals: ExpectedDecisionContextSignals;
}

export async function loadPolicyCases(directory: string): Promise<PolicyCaseFixture[]> {
  const files = (await readdir(directory)).filter((file) => file.endsWith('.json')).sort();
  const cases: PolicyCaseFixture[] = [];
  for (const file of files) {
    const raw = JSON.parse(await readFile(path.join(directory, file), 'utf8')) as Omit<PolicyCaseFixture, 'id'>;
    cases.push({ id: path.basename(file, '.json'), ...raw });
  }
  return cases;
}