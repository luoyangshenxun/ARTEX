# C3 响应侧 continuation token 与多段续接流

核验日期：2026-11-27。对象仍是 `agy 1.5.18 windows-amd64` C3 样本，SHA-256 为 `a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d`。本轮补齐 [Subway 对照](subway-contract-diff.md) 中列出的缺口：响应里 continuation token 的位置。随后在自有 PoC 中实现了多段续接流。仍只做静态分析与本地 fixture，没有执行官方客户端，也没有访问 Google 服务。

机器可读结果见 [continuation stream contract](cli-continuation-stream.json) 与 [本轮验证记录](cli-continuation-stream-results.json)，复核脚本为 [verify-cli-continuation-stream.mjs](verify-cli-continuation-stream.mjs)。实现与测试在 [continuation.go](auth-transport-poc/continuation.go) 与 [continuation_test.go](auth-transport-poc/continuation_test.go)。

## 响应字段

| 项目 | C3 证据 |
|---|---|
| 字段 | `content_go_proto.Candidate.ContinuationToken`，`[]byte`，proto 字段号 15，JSON 名 `continuationToken`（protojson 下为 base64） |
| 读取位置 | `ccpaWireAdapter.processResponse` FILE 30464736 只取 `Candidates[0]`；FILE 30464925/30464929 读取候选 +0x70/+0x78/+0x80 处的切片 |
| finish reason | FILE 30464913 读取候选 +0x30；30465600 `cmp esi, 0x2`、30465613 `cmp esi, 0x12` |
| 枚举名 | 样本内嵌的 Candidate descriptor（FILE 82459350 起，紧跟 `continuation_token` 字段）：`MAX_TOKENS=2`、`CONTINUATION=18`、`TOO_MANY_TOOL_CALLS=19` |
| 内部映射 | `MAX_TOKENS → kind 2`，`CONTINUATION → kind 1`，其他非零值 → kind 3，未设置 → 0 |
| 有无内容 | 遍历 `Content.Parts`：`Part.Data` 是非 text 成员，或是非空 text（FILE 30465541 比较 `Part_Text` 类型），即算有内容；`thought` 与 `thoughtSignature` 不属于 `Data` |
| usage | `PromptTokenCount`(+8)、`CachedContentTokenCount`(+28)、`ThoughtsTokenCount`(+24)、`CandidatesTokenCount`(+12) 写入 `CandidateInput`，随后 CALL 30465184 进入 `RecordCandidate` |
| 无候选的响应 | 有 `promptFeedback.blockReason` 时视为有内容、finish kind 3；只有 usage 时，仅在本段已收到过候选后才记录 |

因此续接主要由服务端驱动：`CONTINUATION` 表示服务端要求续写，`MAX_TOKENS` 在有 token 且未超预算时同样续写。kind 1 正是上一轮未能命名的那个值。

## 是否需要请求开关

样本里出现的 `shouldEnableAutomaticContinuation` 属于内嵌的 `google.golang.org/genai` SDK，不在 CCPA 路径上。`max_nominal_continuations` 等是 agent 层配置。`openStreamGenerateContentWithOptions` FILE 38877568 只在 AICode 预测分流时走另一条路径；其余情况（包括 AICode 冷却期）都在 CALL 38879424 或 38879488 进入 `openCCPAContinuationStream`。本轮没有发现启用续接的请求字段。服务端是否会对 Subway 这类请求返回 token，仍需真实上游验证。

## leg 之间的控制流

- `tryContinueStream` 在 `evaluateLegEnd`（CALL 30474755）后，先检查 Continue（FILE 30474927），再检查 FromMidStreamError（FILE 30474944）。只有中途错误恢复才会记录日志 "Resuming stream generation from continuation checkpoint after mid-stream error (leg=%d, retry=%d/%d): %v"，并调用 `sleepForMidStreamRetry`（CALL 30475374）。其参数为 `midStreamRetryCount`、`midStreamRetryBaseBackoff` 和决策给出的延迟。服务端要求的续接不等待。
- `evaluateDialError` FILE 30380160 处理续接 leg 建连失败：错误为空时当作 `io.ErrUnexpectedEOF`；预算耗尽时无条件合成 MAX_TOKENS 结束（CALL 30380243）；可恢复时只做 `midStreamRetryCount++`（FILE 30380374），用同一个 token 重开，不累加 token 计数，也不增加 continuationCount。

## PoC 实现

`OpenContinuationStream` 接受一个 `LegOpener`，可直接接到现有的 `UpstreamTransport.Generate`。其行为如下：

- 每段都把原始 SSE 事件交给调用方；可续接的 finish reason 标记为 `Suppressed`。
- 段结束时按 `EvaluateLegEnd` 决策：用 `CloneRequestWithContinuationToken` 保留原有字段，只写入 base64 token，并通过回调生成新的 requestId。
- 建连失败时按 `EvaluateDialError` 决策。
- 最终以 `io.EOF`、原错误或合成 MAX_TOKENS 结束；每块都附带累计 usage 快照。

新增 8 个测试，其中 5 个经过真实的本地 HTTP/SSE、OAuth 刷新与代理路由：

| 测试 | 验证内容 |
|---|---|
| `TestServerContinuationSpansLegsWithCumulativeUsage` | `CONTINUATION` 被隐藏；第二段带 `continuationToken`，contents/tools/systemInstruction 不变，requestId 不同；usage 跨段累计，不等待 |
| `TestMidStreamCutResumesFromCheckpoint` | 截断在 checkpoint 之后时续接，等待 200ms（base 400ms 的一半），output 不重复计数 |
| `TestMidStreamCutAfterUncheckpointedOutputFails` | 截断前已有未 checkpoint 的输出时不续接，直接返回错误 |
| `TestContinuationLegDialRetryKeepsToken` | 续接 leg 返回 503 后用同一 token 重开，continuationCount 仍为 1 |
| `TestOutputBudgetLetsMaxTokensThrough` | 达到输出预算时 MAX_TOKENS 正常透出，不再续接 |
| 其余 3 个 | finish reason / 内容 / usage 映射、请求克隆、续接 leg 预算耗尽时合成结束 |

全部 33 个测试通过（原有 25 个不变）。

## 仍是假设或未覆盖

- 中途读失败映射为 `Unavailable` 且标记为中途错误：这是 fixture 的假设，`ccpahttp.normalizeHTTPError` 没有逐分支还原。
- 续接 leg 的 requestId 格式未还原，测试只验证每段不同。
- 无候选响应的 usage 回放（`replayUsageSnapshot`）没有实现。
- 服务端对续接请求的实际接受情况和 token 生命周期未经运行验证。
