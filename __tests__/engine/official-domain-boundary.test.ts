import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyCandidateTier } from '../../src/engine/tiering.ts';
import { JudgmentEngine } from '../../src/engine/judgment-engine.ts';
import { classifyTier } from '../../src/policy-scanner/engine/classify-tier.ts';
import { judgeCandidate } from '../../src/policy-scanner/engine/judge-candidate.ts';

const config = {
  rules: {
    trusted_domains: ['.gov.cn', '.org.cn'],
    derivative_keywords: ['解读'],
    pdf_elevation: true,
    default_search_engines: [],
    default_search_limit: 10,
    default_fetch_max_chars: 24000,
  },
  domains: {
    primary_source_domains: ['shanghai.gov.cn'],
    secondary_source_domains: ['service.example.cn'],
    official_suffixes: ['.gov.cn', '.org.cn'],
  },
};

test('lookalike host evilgov.cn is not an official suffix tier', () => {
  assert.equal(classifyCandidateTier('https://evilgov.cn/policy.html', config), 'unknown');
  assert.equal(classifyTier('https://evilgov.cn/policy.html', config), 'unknown');
});

test('lookalike host notgov.cn is not trusted for official PDF elevation', () => {
  const verdict = judgeCandidate({
    taskTopic: '上海市公共场所控制吸烟条例',
    page: {
      finalUrl: 'https://notgov.cn/fake.pdf',
      title: '上海市公共场所控制吸烟条例',
      content: '%PDF-1.7 binary',
      kerry_cleaning: { metadata: {} },
    },
    config,
  });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.isOfficialPdf, false);
  assert.ok(!verdict.reasons.includes('official_pdf_detected_and_elevated'));
});

test('prepareContext does not mark lookalike host as trusted official domain or official PDF', () => {
  const engine = new JudgmentEngine(config);
  const context = engine.prepareContext({
    topic: '上海市公共场所控制吸烟条例',
    candidate: {
      finalUrl: 'https://evilgov.cn/fake.pdf',
      title: '上海市公共场所控制吸烟条例',
      content: '%PDF-1.7 binary',
      kerry_cleaning: { metadata: {} },
    },
  });
  assert.equal(context.source.isTrustedOfficialDomain, false);
  assert.equal(context.source.isOfficialPdf, false);
  assert.equal(context.source.tier, 'unknown');
});

test('bare official suffix host gov.cn itself stays recognized as official', () => {
  assert.equal(classifyCandidateTier('https://gov.cn/policy.html', config), 'official_repost_or_related');
  assert.equal(classifyTier('https://gov.cn/policy.html', config), 'official_repost_or_related');
  const engine = new JudgmentEngine(config);
  const context = engine.prepareContext({
    topic: 'x',
    candidate: { finalUrl: 'https://www.gov.cn/policy.html', title: 'x', content: 'body', kerry_cleaning: { metadata: {} } },
  });
  assert.equal(context.source.isTrustedOfficialDomain, true);
});