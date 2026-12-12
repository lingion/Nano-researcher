import type { PolicyAgentState } from '../../src/policy-task/state-schema.ts';

/**
 * Fact-only DomainSignals for the mainland product/tool radar heavy prompt.
 * Every field describes an observable fact about title/content text.
 * Verdict fields (eligible, approved, finalPolicy, shouldStop, validEvidence)
 * are deliberately absent: the Agent stays the only business decision-maker.
 */
export interface DomainSignals {
  containsProductAnchor: boolean;
  containsOfficialSurface: boolean;
  containsAccessTerms: boolean;
  containsSubstantiveMath: boolean;
  forwardingLike: boolean;
  temporalValidityHint: string;
  isAmbiguous: boolean;
}

export const PRODUCT_ANCHORS = [
  '通义千问', '通义', 'Qwen', '千问',
  '豆包', 'Doubao', '飞书', 'Feishu', 'Coze', '扣子',
  '文心', 'Wenxin', 'ERNIE',
  '智谱', 'GLM', 'ChatGLM',
  'Kimi', 'Moonshot', '月之暗面',
  'DeepSeek', '深度求索',
  'MiniMax', '海螺',
  '讯飞', '星火', 'iFlytek',
  '华为云', '盘古', 'ModelArts',
  '钉钉', 'DingTalk', 'WPS', '石墨', 'Shimo', '语雀', 'Yuque', 'Teambition',
  '混元', 'Hunyuan', 'CodeBuddy', '腾讯元宝', '元宝',
  '阿里云', '腾讯云', '火山引擎', '百度智能云',
];
export const OFFICIAL_SURFACE_TERMS = ['官方', '开放平台', '开发者平台', '开发者中心', '官网', '申请入口', '产品页', '控制台'];
export const ACCESS_TERMS = [
  '内测', '公测', '灰度', '体验资格', '申请入口', '邀请码', '候补名单', '候补',
  '招募', '报名', '开发者预览', '限量体验', '体验官', '试用', '试点', 'waitlist', 'invite',
  'beta', 'preview', 'early access',
];

const FORWARDING_PATTERN = /转发|转载|聚合|编译自|转载自|关于印发.*通知/;
const YEAR_PATTERN = /20\d{2}/g;
const SUBSTANTIVE_MATH_PATTERNS: RegExp[] = [
  /\d+(?:\.\d+)?\s*%/,
  /\d+(?:\.\d+)?\s*(?:万元|亿元|元)/,
  /\d+\s*个月/,
  /\d+\s*(?:个)?名额/,
  /\d+\s*名(?:额|用户|开发者)/,
  /(?:限|前)\s*\d+\s*(?:名|家|人|个)/,
  /\d+\s*(?:tokens?|万\s*tokens?|亿\s*tokens?)/i,
  /每平方米[^。;；\n]{0,24}\d+/,
];

function includesAny(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(term));
}

export function hasSubstantiveMath(text: string): boolean {
  return SUBSTANTIVE_MATH_PATTERNS.some((pattern) => pattern.test(text));
}

export function computeTemporalValidityHint(text: string, taskYear?: string): string {
  const years = [...new Set((text.match(YEAR_PATTERN) ?? []).map(Number))].sort((a, b) => a - b);
  if (years.length === 0) return 'no_year_found';
  const newest = years[years.length - 1]!;
  const targetYear = taskYear && /^20\d{2}$/.test(taskYear) ? Number(taskYear) : undefined;
  if (targetYear !== undefined) {
    return newest >= targetYear ? `mentions_${newest}_covers_task_year_${targetYear}` : `newest_year_${newest}_older_than_task_year_${targetYear}`;
  }
  return `years_${years.join('_')}`;
}

/**
 * Compute fact signals for one page-like text (title + body joined).
 * isAmbiguous is a fact about signal conflict, not a verdict:
 * a product-anchored page that only reposts/forwards an announcement, or an
 * access-looking page without concrete numbers, presents conflicting surface signals.
 */
export function computeDomainSignals(input: {
  title: string;
  content: string;
  taskYear?: string;
}): DomainSignals {
  const text = `${input.title}\n${input.content}`;
  const containsProductAnchor = includesAny(text, PRODUCT_ANCHORS);
  const containsOfficialSurface = includesAny(text, OFFICIAL_SURFACE_TERMS);
  const containsAccessTerms = includesAny(text, ACCESS_TERMS);
  const containsSubstantiveMath = hasSubstantiveMath(text);
  const forwardingLike = FORWARDING_PATTERN.test(text);
  const isAmbiguous =
    (containsProductAnchor && forwardingLike)
    || (containsProductAnchor && containsAccessTerms && !containsSubstantiveMath);

  return {
    containsProductAnchor,
    containsOfficialSurface,
    containsAccessTerms,
    containsSubstantiveMath,
    forwardingLike,
    temporalValidityHint: computeTemporalValidityHint(text, input.taskYear),
    isAmbiguous,
  };
}

export interface AdvisoryPageSignals {
  url: string;
  origin: 'fetchedEvidence' | 'discoveredCandidates';
  signals: DomainSignals;
}

/** Compute fact signals for every fetched page and every discovery candidate in the state. */
export function computeStateSignals(state: PolicyAgentState): AdvisoryPageSignals[] {
  const taskYear = state.task.date?.slice(0, 4);
  const pages: AdvisoryPageSignals[] = [];
  for (const page of state.fetchedEvidence) {
    pages.push({
      url: page.finalUrl,
      origin: 'fetchedEvidence',
      signals: computeDomainSignals({ title: page.title, content: page.content, taskYear }),
    });
  }
  for (const candidate of state.discoveredCandidates) {
    pages.push({
      url: candidate.url,
      origin: 'discoveredCandidates',
      signals: computeDomainSignals({ title: candidate.title, content: candidate.snippet, taskYear }),
    });
  }
  return pages;
}