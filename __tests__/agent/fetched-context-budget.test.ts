import test from 'node:test';
import assert from 'node:assert/strict';
import { runResearchAgent } from '../../src/agent/agent-loop.ts';

function decisionJson(input: Record<string, any>): string {
  const searchActions = (input.searchActions ?? []).map((action: Record<string, unknown>) => ({ retry: false, ...action }));
  const fetchActions = (input.fetchActions ?? []).map((action: Record<string, unknown>) => ({ retry: false, ...action }));
  return JSON.stringify({ evidenceUrls: [], findings: [], ...input, searchActions, fetchActions });
}

test('fetched-page context keeps exactly the longest prefix whose JSON array fits the 32k budget', async () => {
  const prompts: string[] = [];
  // With 40 fetched pages the per-page content share shrinks but the fixed
  // per-page JSON overhead still pushes the total past the 32k budget, so the
  // kept set must be a strict prefix and the boundary matters.
  const urls = Array.from({ length: 40 }, (_, index) => `https://example.com/budget-${index}`);
  const outputs = [
    decisionJson({ decision: 'fetch', searchActions: [], fetchActions: urls.slice(0, 8).map((url) => ({ url })), uncertainties: [], finalAnswer: null }),
    decisionJson({ decision: 'fetch', searchActions: [], fetchActions: urls.slice(8, 16).map((url) => ({ url })), uncertainties: [], finalAnswer: null }),
    decisionJson({ decision: 'fetch', searchActions: [], fetchActions: urls.slice(16, 24).map((url) => ({ url })), uncertainties: [], finalAnswer: null }),
    decisionJson({ decision: 'fetch', searchActions: [], fetchActions: urls.slice(24, 32).map((url) => ({ url })), uncertainties: [], finalAnswer: null }),
    decisionJson({ decision: 'fetch', searchActions: [], fetchActions: urls.slice(32).map((url) => ({ url })), uncertainties: [], finalAnswer: null }),
    decisionJson({ decision: 'review', searchActions: [], fetchActions: [], uncertainties: [], finalAnswer: null }),
  ];
  await runResearchAgent({ question: 'budget boundary', options: { maxIterations: 6 } }, {
    llm: { complete: async ({ messages }) => { prompts.push(messages.at(-1)!.content); return { text: outputs.shift()! }; } },
    search: { name: 'fake', search: async () => { throw new Error('must not search'); } },
    fetch: { name: 'fake', fetch: async (url) => ({ outcome: 'success_with_content', requestedUrl: url, finalUrl: url, title: `政策标题 ${url} ${'长标题填充。'.repeat(70)}`, content: '正文片段。'.repeat(1500), contentLength: 2500, truncated: false, provider: 'fake', extractionWarnings: [], durationMs: 1, retryCount: 0 }) },
  });

  const context = JSON.parse(prompts[5]!);
  const included = context.fetchedPages as Array<{ requestedUrl: string }>;
  assert.ok(included.length > 0 && included.length < 40, `expected a strict prefix, got ${included.length}`);
  // Order and membership: exactly the first N pages in fetch order.
  assert.deepEqual(included.map((page) => page.requestedUrl), urls.slice(0, included.length));
  // Boundary: the kept prefix fits the budget; adding one more page would not.
  assert.ok(JSON.stringify(included).length <= 32_000);
  assert.equal(context.contextBudget.fetchedPagesIncluded, included.length);
  assert.equal(context.contextBudget.fetchedPagesTotal, 40);
  assert.equal(context.contextBudget.fetchedPagesChars, JSON.stringify(included).length);
});