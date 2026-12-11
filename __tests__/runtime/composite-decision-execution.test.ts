import test from 'node:test';
import assert from 'node:assert/strict';

import { askRealClaudeDecision } from '../../src/runtime/ask-real-claude.ts';
import { runOneSessionIteration } from '../../src/runtime/local-session-loop.ts';
import { ProtocolDecisionError } from '../../src/runtime/decision-protocol.ts';
import type { PolicyAgentState } from '../../src/policy-task/state-schema.ts';

function emptyState(): PolicyAgentState {
  return {
    task: { topic: '黑龙江高新企业研发补贴' },
    discoveredCandidates: [],
    fetchedEvidence: [],
    currentIteration: 2,
    uncertainties: [],
  };
}

function recordingTools() {
  const searchedQueries: string[] = [];
  const fetchedUrls: string[] = [];
  return {
    searchedQueries,
    fetchedUrls,
    searchTool: {
      search: async (query: string) => {
        searchedQueries.push(query);
        return [{
          query,
          title: '官方政策线索',
          url: 'https://example.gov.cn/candidate',
          snippet: '政策线索摘要',
          source: 'fixture-search',
        }];
      },
    },
    fetchTool: {
      fetch: async (url: string) => {
        fetchedUrls.push(url);
        return {
          requestedUrl: url,
          finalUrl: url,
          title: '政策正文',
          content: '政策正文内容',
          backend: 'fixture-fetch',
        };
      },
    },
  };
}

test('runtime executes a normalized composite search-and-fetch decision instead of rejecting the whole turn', async () => {
  const state = emptyState();
  const decision = await askRealClaudeDecision(state, {
    callModel: async () => JSON.stringify({
      status: 'CONTINUE_SEARCH_AND_FETCH',
      rationale: '继续扩搜同时抓取已命中的官方详情页。',
      combinedActions: [
        { action: 'search', query: '黑龙江省 高新技术企业 研发投入补贴 site:gov.cn' },
        { action: 'fetch', url: 'https://example.gov.cn/policy-1', why: '抓取命中的官方正文页面。' },
      ],
    }),
  });
  const tools = recordingTools();

  const result = await runOneSessionIteration(state, {
    askAgent: async () => decision,
    searchTool: tools.searchTool,
    fetchTool: tools.fetchTool,
  });

  assert.deepEqual(tools.searchedQueries, ['黑龙江省 高新技术企业 研发投入补贴 site:gov.cn']);
  assert.deepEqual(tools.fetchedUrls, ['https://example.gov.cn/policy-1']);
  assert.equal(result.state.discoveredCandidates.length, 1);
  assert.equal(result.state.fetchedEvidence.length, 1);
  assert.equal(result.state.currentIteration, 3);
});

test('runtime executes a legacy continue decision that carries both search and fetch actions', async () => {
  const state = emptyState();
  const decision = await askRealClaudeDecision(state, {
    callModel: async () => JSON.stringify({
      decision: 'continue',
      reasoning: '补一轮检索并抓取详情。',
      searchActions: [{ action: 'search', query: '专精特新 补贴 官方' }],
      fetchActions: [{ action: 'fetch', url: 'https://example.gov.cn/policy-2' }],
    }),
  });
  assert.equal(decision.searchActions.length, 1);
  assert.equal(decision.fetchActions.length, 1);
  const tools = recordingTools();

  const result = await runOneSessionIteration(state, {
    askAgent: async () => decision,
    searchTool: tools.searchTool,
    fetchTool: tools.fetchTool,
  });

  assert.deepEqual(tools.searchedQueries, ['专精特新 补贴 官方']);
  assert.deepEqual(tools.fetchedUrls, ['https://example.gov.cn/policy-2']);
  assert.equal(result.state.fetchedEvidence.length, 1);
});

test('runtime executes an injected continue_search decision carrying fetch actions in search-then-fetch order', async () => {
  const state = emptyState();
  const tools = recordingTools();
  const result = await runOneSessionIteration(state, {
    askAgent: async () => ({
      decision: 'continue_search',
      reasoning: 'mixed',
      searchActions: [{ query: 'x' }],
      fetchActions: [{ url: 'https://example.gov.cn/x' }],
      uncertainties: [],
      discardedLeads: [],
    }),
    searchTool: tools.searchTool,
    fetchTool: tools.fetchTool,
  });
  assert.deepEqual(tools.searchedQueries, ['x']);
  assert.deepEqual(tools.fetchedUrls, ['https://example.gov.cn/x']);
  assert.equal(result.state.fetchedEvidence.length, 1);
});

test('runtime executes an injected continue_fetch decision carrying search actions without dropping either side', async () => {
  const state = emptyState();
  const tools = recordingTools();
  const result = await runOneSessionIteration(state, {
    askAgent: async () => ({
      decision: 'continue_fetch',
      reasoning: 'mixed',
      searchActions: [{ query: 'x' }],
      fetchActions: [{ url: 'https://example.gov.cn/x' }],
      uncertainties: [],
      discardedLeads: [],
    }),
    searchTool: tools.searchTool,
    fetchTool: tools.fetchTool,
  });
  assert.deepEqual(tools.searchedQueries, ['x']);
  assert.deepEqual(tools.fetchedUrls, ['https://example.gov.cn/x']);
  assert.equal(result.state.discoveredCandidates.length, 1);
});

test('runtime still rejects terminal decisions that carry actions', async () => {
  const state = emptyState();
  const tools = recordingTools();
  await assert.rejects(
    runOneSessionIteration(state, {
      askAgent: async () => ({
        decision: 'finalize',
        reasoning: 'done',
        searchActions: [],
        fetchActions: [{ url: 'https://example.gov.cn/x' }],
        uncertainties: [],
        discardedLeads: [],
        finalPackage: { status: 'done' },
      }),
      searchTool: tools.searchTool,
      fetchTool: tools.fetchTool,
    }),
    ProtocolDecisionError,
  );
});