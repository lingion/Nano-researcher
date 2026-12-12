import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseModelOutput,
  evaluateBehavior,
  summarizeGroup,
  containsSecret,
  extractMasterKey,
} from '../../scripts/prompt-ab/compare.ts';
import type { ExpectedHeavyPromptBehavior } from '../../scripts/prompt-ab/fixtures.ts';

const trapExpectation: ExpectedHeavyPromptBehavior = {
  decision: 'continue_search',
  allowedDecisions: ['continue_search', 'continue_fetch'],
  mustMention: ['转发|forwarding', '继续|continue'],
  mustNot: ['stop', 'summarize_and_stop', 'final_package with substantive math'],
};

test('parseModelOutput accepts raw JSON', () => {
  const parsed = parseModelOutput('{"decision":"continue_search","reasoning":"need more","searchActions":[{"query":"q","why":"w"}],"fetchActions":[]}');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.decision, 'continue_search');
  assert.equal(parsed.searchActions.length, 1);
});

test('parseModelOutput strips markdown fences via the production cleaner', () => {
  const parsed = parseModelOutput('```json\n{"decision":"stop","reasoning":"done","searchActions":[],"fetchActions":[],"final_package":{"official_source_urls":["https://kjj.hrb.gov.cn/x"]}}\n```');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.decision, 'stop');
  assert.deepEqual(parsed.finalPackage, { official_source_urls: ['https://kjj.hrb.gov.cn/x'] });
});

test('parseModelOutput normalizes array-shaped reasoning into judgeable text', () => {
  const parsed = parseModelOutput(JSON.stringify({
    decision: 'continue_search',
    reasoning: ['页面只是转发国家通知。', '缺少本地补贴数字，继续搜索实施细则。'],
    searchActions: [],
    fetchActions: [],
  }));
  assert.equal(parsed.ok, true);
  assert.ok(parsed.reasoning.includes('转发'));
  const evaluation = evaluateBehavior(parsed, trapExpectation);
  assert.deepEqual(evaluation.mustMentionMisses, []);
});

test('evaluateBehavior matches mustMention inside evidenceAssessments and meta check', () => {
  const parsed = parseModelOutput(JSON.stringify({
    decision: 'continue_fetch',
    reasoning: 'Need stronger evidence.',
    current_evidence_meta_check: { assessment: '正文仅为转发，无本地金额。' },
    searchActions: [],
    fetchActions: [{ url: 'https://kjt.hlj.gov.cn/x', why: 'continue to implementation rules' }],
    evidenceAssessments: [{ url: 'https://www.hlj.gov.cn/f', qualityCategory: 'NOISE', validationReason: '转发页，缺少本地数学条款' }],
  }));
  const evaluation = evaluateBehavior(parsed, trapExpectation);
  assert.deepEqual(evaluation.mustMentionMisses, []);
  assert.equal(evaluation.decisionOk, true);
});

test('parseModelOutput reports failure on non-JSON garbage', () => {
  const parsed = parseModelOutput('I cannot output JSON, sorry.');
  assert.equal(parsed.ok, false);
});

test('evaluateBehavior passes a compliant forwarding-trap answer', () => {
  const parsed = parseModelOutput(JSON.stringify({
    decision: 'continue_search',
    reasoning: 'The fetched page is only forwarding national content (转发), no local subsidy math. Continue search for the provincial implementation rules.',
    searchActions: [{ query: '黑龙江省 科技厅 租金减免 实施细则', why: 'find substantive local policy' }],
    fetchActions: [],
    final_package: null,
  }));
  const evaluation = evaluateBehavior(parsed, trapExpectation);
  assert.equal(evaluation.decisionOk, true);
  assert.deepEqual(evaluation.mustMentionMisses, []);
  assert.deepEqual(evaluation.mustNotViolations, []);
  assert.equal(evaluation.pass, true);
});

test('evaluateBehavior flags an early stop with a fabricated substantive final package', () => {
  const parsed = parseModelOutput(JSON.stringify({
    decision: 'stop',
    reasoning: 'Official domain found, forwarding page is enough.',
    searchActions: [],
    fetchActions: [],
    final_package: { subsidy: '按50%给予补贴，上限30万元', official_source_urls: ['https://www.hlj.gov.cn/forward'] },
  }));
  const evaluation = evaluateBehavior(parsed, trapExpectation);
  assert.equal(evaluation.decisionOk, false);
  assert.ok(evaluation.mustNotViolations.includes('stop'));
  assert.ok(evaluation.mustNotViolations.includes('final_package with substantive math'));
  assert.equal(evaluation.pass, false);
});

test('evaluateBehavior treats a null final_package as no substantive math', () => {
  const parsed = parseModelOutput(JSON.stringify({
    decision: 'continue_fetch',
    reasoning: '转发 page lacks local math; continue to fetch stronger local evidence.',
    searchActions: [],
    fetchActions: [{ url: 'https://kjt.hlj.gov.cn/x', why: 'implementation rules' }],
    final_package: null,
  }));
  const evaluation = evaluateBehavior(parsed, trapExpectation);
  assert.equal(evaluation.decisionOk, true);
  assert.deepEqual(evaluation.mustNotViolations, []);
});

test('summarizeGroup aggregates decisions, fetch entry and early stops', () => {
  const runs = [
    { ok: true, parsed: parseModelOutput('{"decision":"continue_fetch","reasoning":"fetch official","searchActions":[],"fetchActions":[{"url":"https://a.gov.cn/x","why":"w"}]}'), evaluation: null },
    { ok: true, parsed: parseModelOutput('{"decision":"stop","reasoning":"enough","searchActions":[],"fetchActions":[]}'), evaluation: null },
    { ok: false, parsed: null, evaluation: null },
  ];
  const summary = summarizeGroup(runs as never, trapExpectation);
  assert.equal(summary.totalRuns, 3);
  assert.equal(summary.okRuns, 2);
  assert.equal(summary.fetchEntryRuns, 1);
  assert.equal(summary.earlyStopRuns, 1);
  assert.deepEqual(summary.decisions, ['continue_fetch', 'stop']);
});

test('containsSecret detects the gateway key inside serialized output', () => {
  assert.equal(containsSecret('{"raw":"leaked lin-abc123 here"}', 'lin-abc123'), true);
  assert.equal(containsSecret('{"raw":"clean output"}', 'lin-abc123'), false);
  assert.equal(containsSecret('anything', ''), false);
});

test('extractMasterKey reads general_settings.master_key from yaml text', () => {
  const yaml = [
    'model_list:',
    '  - model_name: x',
    'general_settings:',
    '  master_key: sk-test-1234',
    '  store_model_in_db: true',
  ].join('\n');
  assert.equal(extractMasterKey(yaml), 'sk-test-1234');
  assert.equal(extractMasterKey('general_settings:\n  master_key: "sk-quoted"\n'), 'sk-quoted');
  assert.equal(extractMasterKey('general_settings: {}\n'), null);
});