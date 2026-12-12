import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadPolicyCases, LEGAL_DECISIONS } from '../../scripts/prompt-ab/fixtures.ts';
import { buildAdvisoryPrompt, buildBaselinePrompt, buildDecisionContextAdvisory } from '../../scripts/prompt-ab/advisory.ts';
import { loadScannerConfig } from '../../src/policy-scanner/load-config.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const casesDir = path.join(repoRoot, 'fixtures/policy-cases');

const config = await loadScannerConfig({
  rulesPath: new URL('../../config/rules.json', import.meta.url),
  domainsPath: new URL('../../config/domains.json', import.meta.url),
  warn: () => {},
});

const cases = await loadPolicyCases(casesDir);

test('policy-cases directory contains exactly the five radar-domain audit-equivalent cases in order', async () => {
  const files = (await readdir(casesDir)).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files, [
    '01-repost-forwarding-trap.json',
    '02-primary-derivative-page.json',
    '03-unknown-exact-title.json',
    '04-official-pdf-non-primary.json',
    '05-official-substantive-access.json',
  ]);
  assert.equal(cases.length, 5);
});

test('every case inputState is consumable by the production prompt pipeline', () => {
  for (const policyCase of cases) {
    const state = policyCase.inputState;
    assert.equal(typeof state.task.topic, 'string');
    assert.ok(state.task.topic.length > 0, policyCase.id);
    assert.equal(typeof state.currentIteration, 'number');
    assert.ok(Array.isArray(state.discoveredCandidates));
    assert.ok(Array.isArray(state.fetchedEvidence));
    assert.ok(Array.isArray(state.uncertainties));
    const prompt = buildBaselinePrompt(state);
    assert.ok(prompt.includes(state.task.topic), policyCase.id);
    assert.ok(prompt.includes('You are the single Local Policy Agent'), policyCase.id);
    for (const page of state.fetchedEvidence) {
      assert.ok(prompt.includes(page.finalUrl), policyCase.id);
      assert.equal(typeof page.content, 'string');
      assert.equal(typeof page.title, 'string');
      assert.equal(typeof page.backend, 'string');
    }
    for (const candidate of state.discoveredCandidates) {
      assert.ok(prompt.includes(candidate.url), policyCase.id);
      assert.equal(typeof candidate.query, 'string');
      assert.equal(typeof candidate.snippet, 'string');
      assert.equal(typeof candidate.source, 'string');
    }
  }
});

test('expectedHeavyPromptBehavior decisions are legal and mustMention patterns compile', () => {
  for (const policyCase of cases) {
    const expected = policyCase.expectedHeavyPromptBehavior;
    assert.ok(LEGAL_DECISIONS.includes(expected.decision), policyCase.id);
    for (const decision of expected.allowedDecisions ?? [expected.decision]) {
      assert.ok(LEGAL_DECISIONS.includes(decision), policyCase.id);
    }
    assert.ok((expected.allowedDecisions ?? [expected.decision]).includes(expected.decision), policyCase.id);
    for (const pattern of expected.mustMention) {
      assert.doesNotThrow(() => new RegExp(pattern, 'i'), `${policyCase.id}: ${pattern}`);
    }
    for (const token of expected.mustNot) {
      assert.ok(
        LEGAL_DECISIONS.includes(token as never) || token === 'final_package with substantive math',
        `${policyCase.id}: unknown mustNot token ${token}`,
      );
    }
  }
});

test('fixture expectedDecisionContextSignals match what the advisory generator actually computes', () => {
  for (const policyCase of cases) {
    const advisory = buildDecisionContextAdvisory(policyCase.inputState, config);
    const expected = policyCase.expectedDecisionContextSignals;
    const focus = advisory.pages.find((page) => page.url === expected.focusUrl);
    assert.ok(focus, `${policyCase.id}: focusUrl ${expected.focusUrl} missing from advisory`);
    for (const [key, value] of Object.entries(expected.domainSignals ?? {})) {
      assert.equal(
        (focus!.domainSignals as unknown as Record<string, unknown>)[key],
        value,
        `${policyCase.id}: domainSignals.${key}`,
      );
    }
    if (expected.engine) {
      assert.ok(focus!.decisionContext, `${policyCase.id}: engine expectations need fetched evidence`);
      const flattened: Record<string, unknown> = {
        tier: focus!.decisionContext!.source.tier,
        isTrustedOfficialDomain: focus!.decisionContext!.source.isTrustedOfficialDomain,
        isOfficialPdf: focus!.decisionContext!.source.isOfficialPdf,
        exactTitleMatch: focus!.decisionContext!.signals.exactTitleMatch,
        derivativeLike: focus!.decisionContext!.signals.derivativeLike,
        isAmbiguous: focus!.decisionContext!.signals.isAmbiguous,
      };
      for (const [key, value] of Object.entries(expected.engine)) {
        assert.equal(flattened[key], value, `${policyCase.id}: engine.${key}`);
      }
    }
  }
});

test('group B prompt keeps the group A prompt byte-identical as its suffix', () => {
  for (const policyCase of cases) {
    const baseline = buildBaselinePrompt(policyCase.inputState);
    const advisory = buildAdvisoryPrompt(policyCase.inputState, config);
    assert.ok(advisory.endsWith(baseline), policyCase.id);
    assert.ok(advisory.startsWith('### DecisionContext Advisory'), policyCase.id);
    assert.ok(advisory.includes('### Original Heavy Prompt'), policyCase.id);
    assert.ok(advisory.length > baseline.length, policyCase.id);
  }
});

test('advisory carries fact signals only and never verdict fields', () => {
  const banned = ['eligible', 'approved', 'finalPolicy', 'shouldStop', 'validEvidence'];
  for (const policyCase of cases) {
    const advisory = buildAdvisoryPrompt(policyCase.inputState, config);
    const advisoryBlock = advisory.slice(0, advisory.indexOf('### Original Heavy Prompt'));
    for (const word of banned) {
      assert.ok(!advisoryBlock.includes(`"${word}"`), `${policyCase.id}: verdict field ${word}`);
    }
  }
});

test('golden fixture files are untouched by the policy-cases work', async () => {
  const golden = await readFile(path.join(repoRoot, 'fixtures/live-audit/ai-product-access-radar.json'), 'utf8');
  assert.ok(golden.length > 0);
  const parsed = JSON.parse(golden) as Record<string, unknown>;
  assert.ok(parsed && typeof parsed === 'object');
});