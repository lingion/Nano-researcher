import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import type { JudgmentEngineConfig } from '../../src/engine/types.ts';
import { loadScannerConfig } from '../../src/policy-scanner/load-config.ts';
import { buildAdvisoryPrompt, buildBaselinePrompt } from './advisory.ts';
import { loadPolicyCases, type PolicyCaseFixture } from './fixtures.ts';
import { containsSecret, evaluateBehavior, extractMasterKey, parseModelOutput, type BehaviorEvaluation, type ParsedModelOutput } from './compare.ts';

export interface HarnessOptions {
  repoRoot: string;
  dryRun: boolean;
  runs: number;
  model?: string;
  gatewayUrl: string;
  temperature: number;
  /** Injectable for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Override credential source path (tests only); defaults to ~/litellm-gateway/config.yaml. */
  gatewayConfigPath?: string;
  /** Per-request timeout; the gateway can stall under machine load, default 300s. */
  timeoutMs?: number;
  /** Skip case/group/run cells whose stored output already has status ok (resume mode). */
  resume?: boolean;
  log?: (line: string) => void;
}

export interface StoredRun {
  run: number;
  group: 'A' | 'B';
  caseId: string;
  model: string | null;
  /** Deployment that actually answered (gateway fallback chain may differ from the requested model). */
  servedModel?: string | null;
  dryRun: boolean;
  status: 'ok' | 'call_failed' | 'dry_run';
  promptChars: number;
  rawText?: string;
  parsed?: ParsedModelOutput;
  evaluation?: BehaviorEvaluation;
  error?: string;
}

export function outputPaths(repoRoot: string, group: 'A' | 'B', caseId: string, run: number): { dir: string; file: string; promptFile: string } {
  const dir = group === 'A'
    ? path.join(repoRoot, 'outputs/prompt-baseline', caseId)
    : path.join(repoRoot, 'outputs/prompt-ab', caseId);
  const stem = group === 'A' ? 'heavy-output' : 'context-heavy-output';
  return {
    dir,
    file: path.join(dir, run === 1 ? `${stem}.json` : `${stem}-run${run}.json`),
    promptFile: path.join(dir, run === 1 ? `${stem}-prompt.txt` : `${stem}-prompt-run${run}.txt`),
  };
}

export async function resolveGateway(options: HarnessOptions): Promise<{ apiKey: string; model: string }> {
  const configPath = options.gatewayConfigPath ?? path.join(os.homedir(), 'litellm-gateway/config.yaml');
  const yamlText = await readFile(configPath, 'utf8');
  const apiKey = extractMasterKey(yamlText);
  if (!apiKey) throw new Error(`master_key missing in ${configPath}`);
  const fetchFn = options.fetchImpl ?? fetch;
  const root = options.gatewayUrl.replace(/\/+$/, '');
  const response = await fetchFn(`${root}/v1/models`, { headers: { authorization: `Bearer ${apiKey}` } });
  if (!response.ok) throw new Error(`GET /v1/models failed: HTTP ${response.status}`);
  const payload = await response.json() as { data?: Array<{ id: string }> };
  const ids = (payload.data ?? []).map((m) => m.id);
  if (options.model) {
    if (!ids.includes(options.model)) throw new Error(`model ${options.model} not in gateway list: ${ids.join(', ')}`);
    return { apiKey, model: options.model };
  }
  const preferred = ids.find((id) => /^claude-opus/.test(id))
    ?? ids.find((id) => /^claude/.test(id))
    ?? ids.find((id) => /^gpt-[56]/.test(id));
  if (!preferred) throw new Error(`no strong claude/gpt model in gateway list: ${ids.join(', ')}`);
  return { apiKey, model: preferred };
}

export async function callGateway(input: {
  gatewayUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  temperature: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ text: string; servedModel: string | null }> {
  const fetchFn = input.fetchImpl ?? fetch;
  const root = input.gatewayUrl.replace(/\/+$/, '');
  const response = await fetchFn(`${root}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${input.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: input.model,
      messages: [{ role: 'user', content: input.prompt }],
      temperature: input.temperature,
      // LiteLLM defaults to an 8s upstream timeout, which heavy prompts routinely
      // exceed; forward the client budget (seconds) so the gateway waits with us.
      timeout: Math.ceil((input.timeoutMs ?? 300_000) / 1000),
    }),
    signal: AbortSignal.timeout(input.timeoutMs ?? 300_000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`chat/completions HTTP ${response.status}: ${text.slice(0, 300)}`);
  const payload = JSON.parse(text) as { model?: unknown; choices?: Array<{ message?: { content?: unknown } }> };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || content.length === 0) throw new Error('chat/completions returned no text content');
  // The gateway fallback chain may serve the request with a different deployment;
  // record which model actually answered, not just the requested name.
  return { text: content, servedModel: typeof payload.model === 'string' ? payload.model : null };
}

async function persistRun(repoRoot: string, record: StoredRun, prompt: string, secret: string): Promise<void> {
  const paths = outputPaths(repoRoot, record.group, record.caseId, record.run);
  await mkdir(paths.dir, { recursive: true });
  const serialized = JSON.stringify(record, null, 2);
  if (containsSecret(serialized, secret) || containsSecret(prompt, secret)) {
    throw new Error(`secret leaked into output for ${record.caseId} run ${record.run}; refusing to write`);
  }
  await writeFile(paths.file, serialized, 'utf8');
  await writeFile(paths.promptFile, prompt, 'utf8');
}

export interface HarnessResult {
  model: string | null;
  dryRun: boolean;
  records: StoredRun[];
}

export async function runHarness(options: HarnessOptions): Promise<HarnessResult> {
  const log = options.log ?? console.log;
  const config: JudgmentEngineConfig = await loadScannerConfig({
    rulesPath: new URL(`file://${path.join(options.repoRoot, 'config/rules.json')}`),
    domainsPath: new URL(`file://${path.join(options.repoRoot, 'config/domains.json')}`),
    warn: () => {},
  });
  const cases: PolicyCaseFixture[] = await loadPolicyCases(path.join(options.repoRoot, 'fixtures/policy-cases'));

  let apiKey = '';
  let model: string | null = null;
  if (!options.dryRun) {
    const gateway = await resolveGateway(options);
    apiKey = gateway.apiKey;
    model = gateway.model;
    log(`gateway model: ${model}`);
  }

  const records: StoredRun[] = [];
  for (const policyCase of cases) {
    for (const group of ['A', 'B'] as const) {
      const prompt = group === 'A'
        ? buildBaselinePrompt(policyCase.inputState)
        : buildAdvisoryPrompt(policyCase.inputState, config);
      for (let run = 1; run <= options.runs; run += 1) {
        if (options.resume) {
          const paths = outputPaths(options.repoRoot, group, policyCase.id, run);
          try {
            const existing = JSON.parse(await readFile(paths.file, 'utf8')) as StoredRun;
            // A pinned concrete model means the whole matrix must come from that one
            // deployment; ok cells collected on a different backend are stale evidence.
            const backendMatches = !options.model || existing.servedModel === options.model;
            if (existing.status === 'ok' && backendMatches) {
              const parsed = existing.rawText ? parseModelOutput(existing.rawText) : null;
              const refreshed: StoredRun = parsed
                ? { ...existing, parsed, evaluation: evaluateBehavior(parsed, policyCase.expectedHeavyPromptBehavior) }
                : existing;
              await persistRun(options.repoRoot, refreshed, prompt, apiKey);
              records.push(refreshed);
              log(`[resume] ${policyCase.id} group ${group} run ${run}: kept ok output, re-evaluated pass=${refreshed.evaluation?.pass}`);
              continue;
            }
          } catch {
            // No stored output yet: fall through and call.
          }
        }
        const base: StoredRun = {
          run, group, caseId: policyCase.id, model, dryRun: options.dryRun,
          status: options.dryRun ? 'dry_run' : 'call_failed', promptChars: prompt.length,
        };
        if (options.dryRun) {
          await persistRun(options.repoRoot, base, prompt, apiKey);
          records.push(base);
          log(`[dry-run] ${policyCase.id} group ${group} run ${run}: prompt saved (${prompt.length} chars)`);
          continue;
        }
        try {
          const completion = await callGateway({
            gatewayUrl: options.gatewayUrl, apiKey, model: model!, prompt,
            temperature: options.temperature, fetchImpl: options.fetchImpl, timeoutMs: options.timeoutMs,
          });
          const parsed = parseModelOutput(completion.text);
          const evaluation = evaluateBehavior(parsed, policyCase.expectedHeavyPromptBehavior);
          const record: StoredRun = { ...base, servedModel: completion.servedModel, status: 'ok', rawText: completion.text, parsed, evaluation };
          await persistRun(options.repoRoot, record, prompt, apiKey);
          records.push(record);
          log(`${policyCase.id} group ${group} run ${run}: decision=${parsed.decision} pass=${evaluation.pass}`);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes('secret leaked')) throw error;
          const record: StoredRun = { ...base, error: message.split(apiKey).join('[redacted-key]') };
          await persistRun(options.repoRoot, record, prompt, apiKey);
          records.push(record);
          log(`${policyCase.id} group ${group} run ${run}: FAILED ${record.error}`);
        }
      }
    }
  }
  return { model, dryRun: options.dryRun, records };
}