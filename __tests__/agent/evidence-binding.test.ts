import test from 'node:test';
import assert from 'node:assert/strict';
import { runResearchAgent } from '../../src/agent/agent-loop.ts';
import { matchedFetchedEvidenceUrls } from '../../src/evidence/citations.ts';

function decisionJson(input: Record<string, any>): string {
  const searchActions = (input.searchActions ?? []).map((action: Record<string, unknown>) => ({ retry: false, ...action }));
  const fetchActions = (input.fetchActions ?? []).map((action: Record<string, unknown>) => ({ retry: false, ...action }));
  return JSON.stringify({ evidenceUrls: [], findings: [], ...input, searchActions, fetchActions });
}

test('citing the pre-redirect and post-redirect URL of one page counts as one fetched evidence source', () => {
  const pages = [{
    outcome: 'success_with_content' as const,
    requestedUrl: 'https://example.com/source',
    finalUrl: 'https://www.example.com/source/',
    title: 'Source',
    content: 'evidence',
    provider: 'fake',
    extractionWarnings: [],
    durationMs: 1,
    retryCount: 0,
  }];
  const matched = matchedFetchedEvidenceUrls(
    ['https://example.com/source', 'https://www.example.com/source/'],
    pages,
  );
  assert.deepEqual(matched, ['https://www.example.com/source/']);
});

test('evidence-required minFetchedPages=2 cannot complete by double-citing one redirected page', async () => {
  const outputs = [
    decisionJson({ decision: 'fetch', searchActions: [], fetchActions: [{ url: 'https://example.com/source' }], uncertainties: [], finalAnswer: null }),
    decisionJson({
      decision: 'finish', searchActions: [], fetchActions: [], uncertainties: [], finalAnswer: 'double counted',
      evidenceUrls: ['https://example.com/source', 'https://www.example.com/source/'],
      findings: [{ id: 'fact-1', claim: 'one page cited twice', disposition: 'confirmed', evidenceUrls: ['https://example.com/source', 'https://www.example.com/source/'] }],
    }),
  ];
  const result = await runResearchAgent({ question: 'Find two verified sources', options: { evidenceRequired: true, minFetchedPages: 2, maxIterations: 2 } }, {
    llm: { complete: async () => ({ text: outputs.shift()! }) },
    search: { name: 'fake', search: async () => { throw new Error('must not search'); } },
    fetch: { name: 'fake', fetch: async (url) => ({ outcome: 'success_with_content', requestedUrl: url, finalUrl: 'https://www.example.com/source/', title: 'Source', content: 'evidence', provider: 'fake', extractionWarnings: [], durationMs: 1, retryCount: 0 }) },
  });
  assert.equal(result.status, 'interrupted');
  assert.match(result.state.uncertainties.join(' '), /cited fetched evidence/);
});

test('two requested URLs redirecting to the same final page count as one evidence source', () => {
  const pages = ['https://example.com/a', 'https://example.com/b'].map((requestedUrl) => ({
    outcome: 'success_with_content' as const,
    requestedUrl,
    finalUrl: 'https://www.example.com/landing',
    title: 'Landing',
    content: 'evidence',
    provider: 'fake',
    extractionWarnings: [],
    durationMs: 1,
    retryCount: 0,
  }));
  const matched = matchedFetchedEvidenceUrls(['https://example.com/a', 'https://example.com/b'], pages);
  assert.deepEqual(matched, ['https://www.example.com/landing']);
});

test('citing a URL whose fetch failed or returned no content never counts as fetched evidence', () => {
  const pages = [
    { outcome: 'transport_error' as const, requestedUrl: 'https://example.com/down', finalUrl: 'https://example.com/down', title: '', content: '', provider: 'fake', extractionWarnings: [], durationMs: 1, retryCount: 0 },
    { outcome: 'success_empty' as const, requestedUrl: 'https://example.com/empty', finalUrl: 'https://example.com/empty', title: '', content: '', provider: 'fake', extractionWarnings: [], durationMs: 1, retryCount: 0 },
  ];
  assert.deepEqual(matchedFetchedEvidenceUrls(['https://example.com/down', 'https://example.com/empty'], pages), []);
});

test('tracking-parameter and fragment variants of one cited page still bind to that single page', () => {
  const pages = [{
    outcome: 'success_with_content' as const,
    requestedUrl: 'https://example.com/policy',
    finalUrl: 'https://example.com/policy',
    title: 'Policy',
    content: 'evidence',
    provider: 'fake',
    extractionWarnings: [],
    durationMs: 1,
    retryCount: 0,
  }];
  const matched = matchedFetchedEvidenceUrls(
    ['https://example.com/policy?utm_source=x', 'https://example.com/policy#section-2'],
    pages,
  );
  assert.deepEqual(matched, ['https://example.com/policy']);
});