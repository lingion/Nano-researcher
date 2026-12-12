import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, copyFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { outputPaths, runHarness, resolveGateway, callGateway } from '../../scripts/prompt-ab/harness.ts';
import { writeComparisonReport } from '../../scripts/prompt-ab/report.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function makeTempRepo(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'prompt-ab-'));
  await mkdir(path.join(dir, 'config'), { recursive: true });
  await mkdir(path.join(dir, 'fixtures/policy-cases'), { recursive: true });
  await copyFile(path.join(repoRoot, 'config/rules.json'), path.join(dir, 'config/rules.json'));
  await copyFile(path.join(repoRoot, 'config/domains.json'), path.join(dir, 'config/domains.json'));
  await copyFile(
    path.join(repoRoot, 'fixtures/policy-cases/01-repost-forwarding-trap.json'),
    path.join(dir, 'fixtures/policy-cases/01-repost-forwarding-trap.json'),
  );
  return dir;
}

test('outputPaths follow the audit §9 layout with run suffixes', () => {
  const first = outputPaths('/repo', 'A', '01-repost-forwarding-trap', 1);
  assert.equal(first.file, '/repo/outputs/prompt-baseline/01-repost-forwarding-trap/heavy-output.json');
  const second = outputPaths('/repo', 'B', '01-repost-forwarding-trap', 2);
  assert.equal(second.file, '/repo/outputs/prompt-ab/01-repost-forwarding-trap/context-heavy-output-run2.json');
});

test('dry-run harness saves both group prompts without any network call', async () => {
  const dir = await makeTempRepo();
  try {
    const result = await runHarness({
      repoRoot: dir,
      dryRun: true,
      runs: 2,
      gatewayUrl: 'https://127.0.0.1:1',
      temperature: 0,
      fetchImpl: (() => { throw new Error('network forbidden in dry-run'); }) as unknown as typeof fetch,
      log: () => {},
    });
    assert.equal(result.records.length, 4);
    assert.ok(result.records.every((r) => r.status === 'dry_run'));
    const promptA = await readFile(outputPaths(dir, 'A', '01-repost-forwarding-trap', 1).promptFile, 'utf8');
    const promptB = await readFile(outputPaths(dir, 'B', '01-repost-forwarding-trap', 1).promptFile, 'utf8');
    assert.ok(promptB.endsWith(promptA));
    assert.ok(promptB.startsWith('### DecisionContext Advisory'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resolveGateway picks a strong claude model from the gateway list', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'prompt-ab-gw-'));
  try {
    const configPath = path.join(dir, 'config.yaml');
    await import('node:fs/promises').then((fs) => fs.writeFile(configPath, 'general_settings:\n  master_key: sk-unit-test\n'));
    const fetchImpl = (async () => new Response(JSON.stringify({ data: [{ id: 'glm-5' }, { id: 'claude-opus-5' }, { id: 'gpt-6-luna' }] }))) as unknown as typeof fetch;
    const gateway = await resolveGateway({
      repoRoot: dir, dryRun: false, runs: 1, gatewayUrl: 'https://127.0.0.1:4000', temperature: 0,
      fetchImpl, gatewayConfigPath: configPath,
    });
    assert.equal(gateway.model, 'claude-opus-5');
    assert.equal(gateway.apiKey, 'sk-unit-test');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('callGateway posts temperature and returns message content', async () => {
  let seenBody: Record<string, unknown> | null = null;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"continue_search"}' } }] }));
  }) as unknown as typeof fetch;
  const completion = await callGateway({
    gatewayUrl: 'https://127.0.0.1:4000', apiKey: 'sk-x', model: 'claude-opus-5',
    prompt: 'PROMPT', temperature: 0, fetchImpl,
  });
  assert.equal(completion.text, '{"decision":"continue_search"}');
  assert.equal(seenBody!.temperature, 0);
  assert.equal(seenBody!.model, 'claude-opus-5');
});

test('callGateway reports the deployment that actually answered when fallback differs', async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({
    model: 'Qwen3.8-Flash-Next',
    choices: [{ message: { content: '{"decision":"stop"}' } }],
  }))) as unknown as typeof fetch;
  const completion = await callGateway({
    gatewayUrl: 'https://127.0.0.1:4000', apiKey: 'sk-x', model: 'claude-opus-5',
    prompt: 'PROMPT', temperature: 0, fetchImpl,
  });
  assert.equal(completion.servedModel, 'Qwen3.8-Flash-Next');
});

test('harness refuses to persist output containing the gateway key', async () => {
  const dir = await makeTempRepo();
  try {
    const configPath = path.join(dir, 'gateway.yaml');
    await import('node:fs/promises').then((fs) => fs.writeFile(configPath, 'general_settings:\n  master_key: sk-leak-canary\n'));
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'claude-opus-5' }] }));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'echo sk-leak-canary back' } }] }));
    }) as unknown as typeof fetch;
    await assert.rejects(
      runHarness({
        repoRoot: dir, dryRun: false, runs: 1, gatewayUrl: 'https://127.0.0.1:4000', temperature: 0,
        fetchImpl, gatewayConfigPath: configPath, log: () => {},
      }),
      /secret leaked/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resume mode keeps stored ok outputs and only calls the gateway for failed cells', async () => {
  const dir = await makeTempRepo();
  try {
    const configPath = path.join(dir, 'gateway.yaml');
    const fs = await import('node:fs/promises');
    await fs.writeFile(configPath, 'general_settings:\n  master_key: sk-resume-test\n');
    const okRun = {
      run: 1, group: 'A', caseId: '01-repost-forwarding-trap', model: 'claude-opus-5', dryRun: false,
      status: 'ok', promptChars: 10,
      rawText: JSON.stringify({ decision: 'continue_search', reasoning: ['转发页无本地数字，继续搜索。'], searchActions: [{ query: 'q', why: 'w' }], fetchActions: [], final_package: null }),
    };
    const pathsA1 = outputPaths(dir, 'A', '01-repost-forwarding-trap', 1);
    await mkdir(pathsA1.dir, { recursive: true });
    await fs.writeFile(pathsA1.file, JSON.stringify(okRun), 'utf8');
    let chatCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'claude-opus-5' }] }));
      chatCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"continue_search","reasoning":"转发无本地数字，继续","searchActions":[{"query":"q","why":"w"}],"fetchActions":[]}' } }] }));
    }) as unknown as typeof fetch;
    const result = await runHarness({
      repoRoot: dir, dryRun: false, resume: true, runs: 1, gatewayUrl: 'https://127.0.0.1:4000', temperature: 0,
      fetchImpl, gatewayConfigPath: configPath, log: () => {},
    });
    assert.equal(chatCalls, 1);
    assert.equal(result.records.length, 2);
    const kept = result.records.find((r) => r.group === 'A')!;
    assert.equal(kept.status, 'ok');
    assert.equal(kept.evaluation?.pass, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('comparison report renders per-case sections and the seven §5.3 metrics from stored runs', async () => {
  const dir = await makeTempRepo();
  try {
    const okRun = {
      run: 1, group: 'A', caseId: '01-repost-forwarding-trap', model: 'claude-opus-5', dryRun: false,
      status: 'ok', promptChars: 10,
      rawText: JSON.stringify({
        decision: 'continue_search',
        reasoning: 'The page is forwarding (转发) national content with no local subsidy math; continue search.',
        searchActions: [{ query: '黑龙江省 实施细则', why: 'stronger local evidence' }],
        fetchActions: [],
        final_package: null,
      }),
    };
    for (const group of ['A', 'B'] as const) {
      const paths = outputPaths(dir, group, '01-repost-forwarding-trap', 1);
      await mkdir(paths.dir, { recursive: true });
      const { writeFile } = await import('node:fs/promises');
      await writeFile(paths.file, JSON.stringify({ ...okRun, group }), 'utf8');
    }
    const reportPath = await writeComparisonReport(dir, 1);
    const report = await readFile(reportPath, 'utf8');
    assert.ok(report.includes('## 01-repost-forwarding-trap'));
    assert.ok(report.includes('§5.3 七项指标'));
    assert.ok(report.includes('过度信任 metadata'));
    assert.ok(report.includes('## 总体结论'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('callGateway records the served backend model from the response payload', async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({
    model: 'Qwen3.8-Flash-Next',
    choices: [{ message: { content: '{"decision":"continue_search"}' } }],
  }))) as unknown as typeof fetch;
  const result = await callGateway({
    gatewayUrl: 'https://127.0.0.1:4000', apiKey: 'sk-x', model: 'claude-opus-5',
    prompt: 'PROMPT', temperature: 0, fetchImpl,
  });
  assert.equal(result.text, '{"decision":"continue_search"}');
  assert.equal(result.servedModel, 'Qwen3.8-Flash-Next');
});

test('resume mode with a pinned model re-calls stored ok cells collected on a different backend', async () => {
  const dir = await makeTempRepo();
  try {
    const configPath = path.join(dir, 'gateway.yaml');
    const fs = await import('node:fs/promises');
    await fs.writeFile(configPath, 'general_settings:\n  master_key: sk-pin-test\n');
    const okRun = {
      run: 1, group: 'A', caseId: '01-repost-forwarding-trap', model: 'claude-opus-5', dryRun: false,
      status: 'ok', promptChars: 10,
      rawText: JSON.stringify({ decision: 'continue_search', reasoning: ['转发页无本地数字，继续搜索。'], searchActions: [{ query: 'q', why: 'w' }], fetchActions: [], final_package: null }),
      servedModel: 'SomeOtherBackend',
    };
    const pathsA1 = outputPaths(dir, 'A', '01-repost-forwarding-trap', 1);
    await mkdir(pathsA1.dir, { recursive: true });
    await fs.writeFile(pathsA1.file, JSON.stringify(okRun), 'utf8');
    let chatCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'gpt-5.6-sol' }] }));
      chatCalls += 1;
      return new Response(JSON.stringify({ model: 'gpt-5.6-sol-backend', choices: [{ message: { content: '{"decision":"continue_search","reasoning":"转发无本地数字，继续","searchActions":[{"query":"q","why":"w"}],"fetchActions":[]}' } }] }));
    }) as unknown as typeof fetch;
    const result = await runHarness({
      repoRoot: dir, dryRun: false, resume: true, runs: 1, model: 'gpt-5.6-sol',
      gatewayUrl: 'https://127.0.0.1:4000', temperature: 0,
      fetchImpl, gatewayConfigPath: configPath, log: () => {},
    });
    assert.equal(chatCalls, 2);
    const recollected = result.records.find((r) => r.group === 'A')!;
    assert.equal(recollected.servedModel, 'gpt-5.6-sol-backend');
    assert.equal(recollected.model, 'gpt-5.6-sol');
    assert.equal(recollected.evaluation?.pass, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('resume mode without a pinned model still keeps stored ok outputs regardless of served backend', async () => {
  const dir = await makeTempRepo();
  try {
    const configPath = path.join(dir, 'gateway.yaml');
    const fs = await import('node:fs/promises');
    await fs.writeFile(configPath, 'general_settings:\n  master_key: sk-nopin-test\n');
    const okRun = {
      run: 1, group: 'A', caseId: '01-repost-forwarding-trap', model: 'claude-opus-5', dryRun: false,
      status: 'ok', promptChars: 10,
      rawText: JSON.stringify({ decision: 'continue_search', reasoning: ['转发页无本地数字，继续搜索。'], searchActions: [{ query: 'q', why: 'w' }], fetchActions: [], final_package: null }),
    };
    const pathsA1 = outputPaths(dir, 'A', '01-repost-forwarding-trap', 1);
    await mkdir(pathsA1.dir, { recursive: true });
    await fs.writeFile(pathsA1.file, JSON.stringify(okRun), 'utf8');
    let chatCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [{ id: 'claude-opus-5' }] }));
      chatCalls += 1;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"continue_search","reasoning":"继续","searchActions":[{"query":"q","why":"w"}],"fetchActions":[]}' } }] }));
    }) as unknown as typeof fetch;
    const result = await runHarness({
      repoRoot: dir, dryRun: false, resume: true, runs: 1,
      gatewayUrl: 'https://127.0.0.1:4000', temperature: 0,
      fetchImpl, gatewayConfigPath: configPath, log: () => {},
    });
    assert.equal(chatCalls, 1);
    assert.equal(result.records.find((r) => r.group === 'A')!.status, 'ok');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('callGateway honors the injected per-request timeout', async () => {
  // AbortSignal.timeout uses an unref'd timer; a ref'd keepalive holds the event
  // loop open until the abort fires so the test runner does not cancel the test.
  let keepalive: NodeJS.Timeout | undefined;
  const fetchImpl = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    keepalive = setTimeout(() => reject(new Error('timeout never fired')), 2000);
    init.signal!.addEventListener('abort', () => {
      clearTimeout(keepalive);
      reject(init.signal!.reason);
    });
  })) as unknown as typeof fetch;
  try {
    await assert.rejects(
      callGateway({
        gatewayUrl: 'https://127.0.0.1:4000', apiKey: 'sk-x', model: 'gpt-5.6-sol',
        prompt: 'PROMPT', temperature: 0, fetchImpl, timeoutMs: 30,
      }),
      (error: unknown) => error instanceof Error && /abort/i.test(error.message),
    );
  } finally {
    clearTimeout(keepalive);
  }
});

test('callGateway forwards the per-request timeout to the gateway so upstream does not use its 8s default', async () => {
  let seenBody: Record<string, unknown> | null = null;
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    seenBody = JSON.parse(String(init.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"decision":"stop"}' } }] }));
  }) as unknown as typeof fetch;
  await callGateway({
    gatewayUrl: 'https://127.0.0.1:4000', apiKey: 'sk-x', model: 'minimax-m3',
    prompt: 'PROMPT', temperature: 0, fetchImpl, timeoutMs: 240_000,
  });
  assert.equal(seenBody!.timeout, 240);
});
