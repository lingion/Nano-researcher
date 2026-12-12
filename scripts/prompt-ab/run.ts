/**
 * Heavy Prompt A/B baseline harness CLI.
 *
 *   pnpm exec tsx scripts/prompt-ab/run.ts --dry-run          # save prompts only, no upstream calls
 *   pnpm exec tsx scripts/prompt-ab/run.ts                    # real gateway calls, 2 runs per case per group
 *   pnpm exec tsx scripts/prompt-ab/run.ts --compare-only     # regenerate outputs/prompt-ab-comparison.md
 *
 * Credentials come only from ~/litellm-gateway/config.yaml (general_settings.master_key).
 * The gateway uses a local self-signed certificate; TLS verification is relaxed for
 * 127.0.0.1 only. No other upstream is ever contacted by this harness.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runHarness } from './harness.ts';
import { writeComparisonReport } from './report.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function parseArgs(argv: string[]): { dryRun: boolean; compareOnly: boolean; resume: boolean; runs: number; model?: string; gatewayUrl: string } {
  const options = { dryRun: false, compareOnly: false, resume: false, runs: 2, model: undefined as string | undefined, gatewayUrl: 'https://127.0.0.1:4000' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--compare-only') options.compareOnly = true;
    else if (arg === '--resume') options.resume = true;
    else if (arg === '--runs') options.runs = Number(argv[++index]);
    else if (arg === '--model') options.model = argv[++index];
    else if (arg === '--gateway-url') options.gatewayUrl = argv[++index]!;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(options.runs) || options.runs < 1) throw new Error('--runs must be a positive integer');
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!options.compareOnly && !options.dryRun && new URL(options.gatewayUrl).hostname === '127.0.0.1') {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }
  if (!options.compareOnly) {
    const result = await runHarness({
      repoRoot,
      dryRun: options.dryRun,
      resume: options.resume,
      runs: options.runs,
      model: options.model,
      gatewayUrl: options.gatewayUrl,
      temperature: 0,
    });
    const ok = result.records.filter((r) => r.status === 'ok').length;
    const failed = result.records.filter((r) => r.status === 'call_failed').length;
    const dry = result.records.filter((r) => r.status === 'dry_run').length;
    console.log(`done: model=${result.model ?? 'none'} ok=${ok} failed=${failed} dryRun=${dry}`);
  }
  const reportPath = await writeComparisonReport(repoRoot, options.runs);
  console.log(`comparison report: ${reportPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});