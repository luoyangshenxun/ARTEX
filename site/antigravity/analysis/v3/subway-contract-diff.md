# Subway 源码与 C3 codec/retry 契约逐项对照

核验日期：2026-11-27。Subway 源码根为 `H:/orca/waysub/subway`，提交 `4dce3453f9bdb169eb5d05163ad048698050568b`（2026-11-26，工作区干净）。这是 waysub 分支，不是 [v2 对照](../subway-fingerprint-diff.md) 使用的生产 `f314f5d7` 摘录；本仓库内没有 `f314f5d7` 对象，两者差异未核对。官方侧仍是 `agy 1.5.18 windows-amd64` C3 样本的静态契约：[codec contract](cli-codec-continuation-contract.json) 与 [retry contract](cli-retry-contract.json)。本轮只读 Subway 源码，没有修改、编译或运行它，也没有发起真实请求。

机器可读结果见 [subway-contract-diff.json](subway-contract-diff.json) 和 [本轮验证记录](subway-contract-diff-results.json)；复核脚本为 [verify-subway-contract-diff.mjs](verify-subway-contract-diff.mjs)，它重新计算被引文件的 SHA-256 并逐行检查引用内容。

下文 `pkg/` 指 `backend/internal/pkg/antigravity/`，`service/` 指 `backend/internal/service/`。

## 结论

| 项目 | Subway 实现 | C3 契约 | 判定 |
|---|---|---|---|
| 用量快照语义 | 每个带 `usageMetadata` 的事件整体替换（`pkg/stream_transformer.go:116`，`service/antigravity_gateway_streaming.go:268`/`452`） | `UsageSnapshot` 是累计快照，只能替换 | 一致 |
| input/cache 计算 | `max(prompt - cached, 0)`，cache 单列（`pkg/stream_transformer.go:116`，`pkg/response_transformer.go:292`） | 第一段 leg 相同 | 一致（仅单 leg） |
| output 计算 | `candidates + thoughts`（`pkg/stream_transformer.go:117`） | 之前 leg 合计 + 当前 leg 的 thinking/response | 单 leg 一致；无多 leg |
| continuation | 请求/响应结构都没有 `continuationToken`（`pkg/gemini_types.go:6–24`，`134–147`）；后端 Go 源码中无 Antigravity continuation 实现 | 内层字段 21 `continuationToken`；MAX_TOKENS 和中途断流可续接，最多 32 次续接、3 次中途重试 | **缺失** |
| MAX_TOKENS | 直接映射为 Claude `stop_reason: max_tokens`（`pkg/stream_transformer.go:529`） | 可续接时压下 finish reason，自动开下一 leg | **行为不同** |
| 流中途错误 | 发 `stream_read_error` 事件并返回错误（`service/antigravity_gateway_streaming.go:244`） | 有 checkpoint、无未 checkpoint 输出、错误可重试且延迟 ≤60 秒时续接 | **缺失**；当前做法不会重放已输出内容，安全但不恢复 |
| 预流重试状态码 | 429/500/502/503/504/529（`service/antigravity_gateway_retry.go:725`） | 可重试分类覆盖 408/429/500/502/503/504；4xx 中只有 408/429；529 映射为 Unknown，不重试 | 不同：Subway 多 529、少 408 |
| 退避 | `1s << (n-1)`，上限 16 秒，±20% 抖动，最多 3 次（`service/antigravity_gateway_retry.go:834`/`841`，`service/antigravity_gateway_service.go:24`/`26`） | 中途续接：`base << min(n-1,6)`，上限 5 秒，取一半加 `[0, 一半)` 抖动，不低于 classifier 延迟 | 不同层，不可直接比较；官方首段请求的重试循环本轮未还原 |
| RetryInfo | `<7s` 原地等待重试 1 次，`≥7s` 或缺省（按 30 秒）限流模型并切换账号（`service/antigravity_gateway_service.go:32`） | transport 层 >240 秒不可重试；续接层 >60 秒不续接 | 策略不同；Subway 是多账号调度策略，非协议约束 |
| requestId | `"agent-" + uuid`（`pkg/request_transformer.go:184`） | 斜杠分段并做会话 UUID 后缀归一化（见 [2.35.2 变化](antigravity-2.35.2-changes.md)）；续接每 leg 由回调生成新 ID | **格式不同** |
| userAgent | 固定 `"antigravity"`（`pkg/request_transformer.go:185`） | 外层字段 6 存在；本轮未还原 C3 写入值 | 未核对 |
| JSON 命名 | `encoding/json` lowerCamelCase（`requestId` 于 `pkg/gemini_types.go:8`，`thoughtSignature` 于 `pkg/gemini_types.go:36`） | protojson lowerCamelCase | 一致 |
| 枚举编码 | 只发 `thinkingBudget`（`pkg/gemini_types.go:82`），`thinkingLevel` 只用于选择模型变体（`service/antigravity_gateway_claude.go:53–56`） | `thinkingLevel > 4` 时整份请求改为数字枚举 | Claude/compat 路径不触发；Gemini 原生透传路径未核对 |
| 默认字段 | `includeThoughts` 无 `omitempty`，false 也会发送（`pkg/gemini_types.go:81`） | protojson 默认省略零值 | 轻微差异，服务端接受性未验证 |
| thought signature | 字符串透传；缺签名时填 `skip_thought_signature_validator`（`pkg/request_transformer.go:483`） | `Part.ThoughtSignature` 为 bytes（protojson base64），仅按条件补 master 签名，不使用占位值 | 线上形式兼容；占位签名是官方没有的行为 |
| 响应缺 tool ID | `name-随机串`（`pkg/stream_transformer.go:379`，`pkg/response_transformer.go:134`） | `uuid.NewRandom` | 格式不同，影响仅限下一轮回传的 ID |

## 对接建议

1. 若要与官方 CLI 行为对齐，`CCPAClient` 需要新增：请求内层 `continuationToken`、响应侧 token 解析、每次生成独立的 orchestrator 状态（按 [retry.go](auth-transport-poc/retry.go) 的规则），以及续接 leg 的新 requestId。响应里 continuation token 的 wire 字段位置本轮仍未还原，这是实现前必须补的证据。
2. 在 continuation 落地前，保留 Subway 现有“中途出错即终止”的做法。它不重放已输出内容，与官方的“未 checkpoint 输出不能重放”约束一致。
3. 用量层不需要改语义：已是快照替换。引入多 leg 后，必须改为“input 固定第一段、output 跨 leg 累加”，否则续接会少计 output 或重复计 input。
4. 预流重试状态码（529、408）和 RetryInfo 阈值属于 Subway 自己的调度策略，契约只约束续接层；是否改动需要业务决定。
5. requestId 格式和占位签名是指纹差异，修改前应先在真实上游上验证接受性。

## 局限

- 对照对象是 waysub 分支 `4dce345`，生产 `f314f5d7` 未核对。
- 只引用了上述行，未审阅 Subway 全部 8883 行 Antigravity 包和相关 service 代码。
- 官方首段请求的重试循环、响应 continuation token 字段、userAgent 写入值和 `isRetryableAPIError` 完整顺序均未还原。
- 所有结论均为静态对照，没有运行时抓包或真实上游验证。
