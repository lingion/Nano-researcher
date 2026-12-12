# Nano-researcher v0.2.0

> The generic research runtime becomes the default, domain-portable research lands, and the decision protocol gets a correctness pass.

## What's New

### Generic runtime by default

The generic research agent is now the default runtime, with the full handoff completed: protocol-preserving model decisions, canonical decision preservation, and runtime business-decision gates removed (the model decides; the runtime executes, records, and renders).

### Domain-portable research

Research domains live in `domains/*.md` documents; `domains/general.md` resolves as the default and every domain runs the full engine.

### Dated hotspot / early-access radar

Live audits support dated hotspot targets with evidence gates, terminal-target enforcement, browser fallback with static network fetch, date windows, freshness/access metadata in fetch-fusion, and streamed audit events to a local log. Audit stages are bounded and the model has a fallback path.

### Heavy Prompt A/B baseline harness

A reproducible A/B baseline for the heavy prompt lands in `scripts/prompt-ab/`: five radar-domain policy cases, a fact-only DecisionContext advisory layer (group B = advisory prefix + byte-identical group A prompt), real gateway calls at temperature 0, and a seven-metric per-case comparison report. Runs record the backend that actually answered (`servedModel`), a pinned `--model` re-collects stale cells from other backends on `--resume`, and the client timeout budget is forwarded to the gateway so heavy prompts are not cut off by its 8-second upstream default.

The judgment-engine domain config is realigned to the radar: primary official surfaces are now the domestic vendor domains (Alibaba Cloud, Tencent Cloud, Volcengine, Feishu, DingTalk, Zhipu, Moonshot, DeepSeek, MiniMax, iFlytek, Huawei Cloud, WPS and more) instead of legacy local-policy bureaus, and official suffixes stay on label boundaries (`.com.cn` / `.org.cn` / `.gov.cn`, never bare `.cn`).

## Fixes

- Composite `search+fetch` continuations are no longer rejected wholesale.
- A single page reached via redirect no longer counts as two evidence sources (it could satisfy `minFetchedPages=2` on its own).
- Official-domain checks use label boundaries: lookalike domains such as `evilgov.cn` no longer pass as trusted official sources (four bare `endsWith('gov.cn')` sites fixed, including the PDF path).
- Runtime error state, protocol state, and transport errors are preserved and surfaced instead of being swallowed.
- Decision-protocol validation is tightened; report signal imports are consistent.

## Performance

- Context-budget selection is incremental instead of re-serializing every prefix each round (linear vs quadratic in page count); 300 randomized fuzz cases are byte-identical to the old implementation, and the budget-boundary regression test locks the kept prefix.

## Verification

- Tests: pnpm test 535 pass; golden fixtures unchanged; pnpm build clean.

---

# Nano-researcher v0.2.0

> 通用研究运行时成为默认,领域可移植研究落地,决策协议完成一轮正确性修复。

## 新增

### 通用运行时默认化

通用研究代理成为默认运行时,交接完整落地:模型决策保协议、规范决策保留、运行时业务裁决闸移除(模型裁决;运行时执行、记录、渲染)。

### 领域可移植研究

研究领域以 `domains/*.md` 文档承载;`domains/general.md` 为默认解析目标,全部领域走完整引擎。

### 带日期的热点/抢先体验雷达

live audit 支持带日期热点目标:证据闸、终态目标强制、浏览器兜底静态网络抓取、日期窗口、fetch-fusion 新鲜度/可达性元数据、审计事件流式写本地日志。审计阶段有界,模型有兜底路径。

### Heavy Prompt A/B 基准设施

可复现的 heavy prompt A/B 基准落地 `scripts/prompt-ab/`:五个雷达域案例、纯事实 DecisionContext advisory 层(组 B = advisory 前缀 + 逐字节不变的组 A prompt)、温度 0 真实网关调用、七项指标逐 case 比较报告。运行记录实际应答后端(servedModel),钉定 --model 时 --resume 会重采来自其他后端的陈旧格,客户端超时预算透传给网关,heavy prompt 不再被其 8 秒上游默认超时切断。

判定引擎域配置对齐雷达:primary 官方面换为国内厂商域名(阿里云、腾讯云、火山引擎、飞书、钉钉、智谱、月之暗面、DeepSeek、MiniMax、讯飞、华为云、WPS 等),不再停留于地方政策局委;官方后缀保持标签边界(.com.cn / .org.cn / .gov.cn,不把裸 .cn 当官方)。

## 修复

- `search+fetch` 复合续跑不再被整轮拒绝。
- 重定向到达的同一页不再计为两个证据源(此前单页即可满足 `minFetchedPages=2`)。
- 官方域判定加标签边界:`evilgov.cn` 这类仿冒域不再被判可信官方源(修复四处裸 `endsWith('gov.cn')`,含 PDF 路径)。
- 运行时错误态、协议态与传输错误被保留并 surfaced,不再吞掉。
- 决策协议校验收紧;报告信号导入一致。

## 性能

- 上下文预算选择改增量累计,不再每轮对每个前缀全量重序列化(页数线性替代平方);300 组随机 fuzz 与旧实现逐字节等价,预算边界回归测试锁住保留前缀。

## 验证

- 测试:pnpm test 535 通过;golden fixture 零改动;pnpm build 零错误。