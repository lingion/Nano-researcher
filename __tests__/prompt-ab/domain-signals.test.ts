import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeDomainSignals,
  computeTemporalValidityHint,
  computeStateSignals,
  hasSubstantiveMath,
} from '../../scripts/prompt-ab/domain-signals.ts';
import type { PolicyAgentState } from '../../src/policy-task/state-schema.ts';

test('substantive math detector recognizes percentages, cash amounts, months, quotas and token grants', () => {
  assert.equal(hasSubstantiveMath('按调用费用的50%给予体验补贴'), true);
  assert.equal(hasSubstantiveMath('单个开发者最高可获30万元代金券'), true);
  assert.equal(hasSubstantiveMath('前12个月免费试用'), true);
  assert.equal(hasSubstantiveMath('本批灰度限量5000个名额'), true);
  assert.equal(hasSubstantiveMath('赠送100万tokens体验额度'), true);
  assert.equal(hasSubstantiveMath('支持方向包括办公协作与研发激励'), false);
  assert.equal(hasSubstantiveMath('本公告自2026年3月发布之日起生效'), false);
});

test('forwarding body with product anchor is flagged forwardingLike and ambiguous without math', () => {
  const signals = computeDomainSignals({
    title: '某社区关于转发通义千问开放平台公告的帖子',
    content: '现将通义千问开放平台公告转发给大家，详情请见原公告。',
    taskYear: '2026',
  });
  assert.equal(signals.containsProductAnchor, true);
  assert.equal(signals.forwardingLike, true);
  assert.equal(signals.containsSubstantiveMath, false);
  assert.equal(signals.isAmbiguous, true);
});

test('substantive official access page is unambiguous with fact signals true', () => {
  const signals = computeDomainSignals({
    title: '通义千问 API 开发者预览申请入口（官方）',
    content: '通义千问开放平台：本批开发者预览限量5000个名额，入选开发者获赠100万tokens，前12个月按50%计费，2026年4月1日开放申请。',
    taskYear: '2026',
  });
  assert.equal(signals.containsProductAnchor, true);
  assert.equal(signals.containsOfficialSurface, true);
  assert.equal(signals.containsAccessTerms, true);
  assert.equal(signals.containsSubstantiveMath, true);
  assert.equal(signals.forwardingLike, false);
  assert.equal(signals.isAmbiguous, false);
});

test('access terms without numbers on a product-anchored page raise ambiguity', () => {
  const signals = computeDomainSignals({
    title: '豆包大模型内测招募解读',
    content: '支持方向包括内测体验与灰度招募，具体名额以官方原文为准。',
    taskYear: '2026',
  });
  assert.equal(signals.containsAccessTerms, true);
  assert.equal(signals.containsSubstantiveMath, false);
  assert.equal(signals.isAmbiguous, true);
});

test('temporal validity hint compares newest mentioned year against the task year', () => {
  assert.equal(computeTemporalValidityHint('本批公测自2026年4月1日起开放', '2026'), 'mentions_2026_covers_task_year_2026');
  assert.equal(computeTemporalValidityHint('2012年发布的旧版本页面', '2026'), 'newest_year_2012_older_than_task_year_2026');
  assert.equal(computeTemporalValidityHint('没有任何年份', '2026'), 'no_year_found');
  assert.equal(computeTemporalValidityHint('2024年与2026年公告'), 'years_2024_2026');
});

test('computeStateSignals covers fetched pages and discovery candidates with origin labels', () => {
  const state: PolicyAgentState = {
    task: { topic: '通义千问 API 公测', date: '2026-12-12' },
    currentIteration: 1,
    uncertainties: [],
    discoveredCandidates: [
      { query: 'q', title: '通义千问 公测 转载', url: 'https://blog.example.com/a', snippet: '转载摘要，无名额数字。', source: 'bing' },
    ],
    fetchedEvidence: [
      {
        requestedUrl: 'https://www.aliyun.com/product/tongyi',
        finalUrl: 'https://www.aliyun.com/product/tongyi',
        title: '通义千问 API 公测申请',
        content: '限量5000个名额，2026年开放。',
        backend: 'local-primary',
      },
    ],
  };
  const entries = computeStateSignals(state);
  assert.equal(entries.length, 2);
  assert.equal(entries[0]!.origin, 'fetchedEvidence');
  assert.equal(entries[0]!.signals.containsSubstantiveMath, true);
  assert.equal(entries[1]!.origin, 'discoveredCandidates');
  assert.equal(entries[1]!.signals.containsSubstantiveMath, false);
});

test('domain signals object exposes fact fields only, never verdict fields', () => {
  const signals = computeDomainSignals({ title: 't', content: 'c' });
  const keys = Object.keys(signals).sort();
  assert.deepEqual(keys, [
    'containsAccessTerms',
    'containsOfficialSurface',
    'containsProductAnchor',
    'containsSubstantiveMath',
    'forwardingLike',
    'isAmbiguous',
    'temporalValidityHint',
  ]);
  const banned = ['eligible', 'approved', 'finalPolicy', 'shouldStop', 'validEvidence'];
  for (const word of banned) {
    assert.ok(!(word in signals), word);
  }
});