# C3 错误分类、中途续接与用量快照规则

核验日期：2026-11-27。对象仍是 `agy 1.5.18 windows-amd64` C3 样本，SHA-256 为 `a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d`。本轮只做静态字节、直接调用边、Go 运行时类型和立即数分析，没有执行官方客户端、发起 OAuth 或向 Google 服务发送请求。

机器可读结果见 [retry evidence](cli-retry-contract-evidence.json)、[retry contract](cli-retry-contract.json) 和 [本轮验证记录](cli-retry-contract-results.json)。生成和复核脚本为 [trace-cli-retry-contract.mjs](trace-cli-retry-contract.mjs) 与 [verify-cli-retry-contract-delivery.mjs](verify-cli-retry-contract-delivery.mjs)。按这些规则写的隔离 fixture 在 [retry.go](auth-transport-poc/retry.go) 和 [retry_test.go](auth-transport-poc/retry_test.go)。

## 已还原的分类链

```mermaid
flowchart LR
    T["tryContinueStream<br/>FILE 30474592"] --> E["Orchestrator.evaluateLegEnd<br/>CALL 30474755"]
    N["openNextContinuationLeg"] --> D["Orchestrator.evaluateDialError<br/>CALL 30473754"]
    E --> R["canResumeOnError<br/>CALL 30379766"]
    E --> B["isContinuationBudgetExhaustedError<br/>CALL 30379620"]
    R -.classifier 回调.-> F["tryContinueStream.func1 / openNextContinuationLeg.func1"]
    F --> S["Stream.classifyTransportRetryError<br/>FILE 30472448"]
    S -.ProtoTransport 表 slot 24.-> C["ccpaHTTPTransport.ClassifyTransportError<br/>FILE 38876512"]
    C --> W["WithCapacityRetryAllowed<br/>CALL 38876585"]
    C --> H["ccpahttp.Transport.ClassifyTransportError<br/>CALL 38876608"]
    H --> U["utils.ClassifyAPIErrorStrictMidStream<br/>CALL 30500622"]
    U --> A["utils.isRetryableAPIError<br/>CALL 25556866"]
    A --> X["transports.ClassifyTransportStatus<br/>CALL 25566176"]
    S --> Y["transports.ExtractRetryDelay<br/>CALL 30472619"]
    T --> Z["sleepForMidStreamRetry<br/>CALL 30475374"]
```

实线是已按 `E8` opcode、相对位移和目标地址复核的直接调用；虚线是接口表或闭包回调。`ProtoTransport` 接口表位于 FILE 205650872，具体类型为 `*codeassistclient.ccpaHTTPTransport`，slot 24/32/40 分别是 `ClassifyTransportError`、`Stream`、`Unary`。本轮从 74 个选定函数中复核了 555 条直接 `CALL`，另有 73 个间接调用位置未逐一绑定。

`ccpahttp.(*Transport).ClassifyTransportError` 把 transport 配置的一个布尔字节（`[cfg+0x78]`，配置为空时取 0）作为 `strict` 传下去；`ClassifyAPIErrorStrictMidStream` 固定传 `dil=1`；`isRetryableAPIError` 在 CALL 25566176 前把自身 `isMidStreamError(err)` 的结果作为第四个参数。fixture 中这三个参数命名为 `strict`、`strictMidStream`、`assumeMidStream`，名称是按调用方符号和分支用途推断的。

`isRetryableAPIError` 有 10080 字节，本轮只记录它的直接调用和字面量：服务端过载原因（`PREFILL_QUEUE_OVERLOADED`、`DECODE_PREEMPTED`、`THROTTLED_TASK_LIMIT` 等）、硬配额判断（`IsHardQuotaExhaustedMessage`、`HasTransportHardQuotaStatus`、`isGeminiAPIQuotaError`）、`incomplete envelope: unexpected EOF`、网络错误、明文 502 和最终的 `ClassifyTransportStatus`。这些检查的先后顺序和返回值没有完整还原，因此 fixture 只实现 `ClassifyTransportStatus` 以下的部分。

## HTTP 状态和 canonical code

`AllowsRateLimitExceededHTTPStatus` FILE 22166624 和 `(*TransportError).CanonicalCode` 内联了同一张表：

| HTTP | code | HTTP | code |
|---|---|---|---|
| 400 | InvalidArgument (3) | 429 | ResourceExhausted (8) |
| 401 | Unauthenticated (16) | 499 | Canceled (1) |
| 403 | PermissionDenied (7) | 500 | Internal (13) |
| 404 | NotFound (5) | 501 | Unimplemented (12) |
| 408 | DeadlineExceeded (4) | 502、503 | Unavailable (14) |
| 409 | Aborted (10) | 504 | DeadlineExceeded (4) |
| 412 | FailedPrecondition (9) | 其他 | Unknown (2) |

`AllowsRateLimitExceededHTTPStatus` 只对 code 4/8/14 返回真；13 仅在非 strict 时返回真（FILE 22166930 `cmp eax, 0xd`）。

## ClassifyTransportStatus

`classifyTransportStatus` FILE 22167776 只处理能 `errors.As` 到 `*transports.TransportError` 的错误：

1. HTTP 400–499 且不是 408/429：判定不可重试（FILE 22167953 `cmp rcx, 0x64`）。
2. code 不在 {1,3,5,6,7,9,10,11,12,15,16} 内，且不是 strict 下的 13：若 HTTP 状态允许并且 ErrorInfo reason 为 `RATE_LIMIT_EXCEEDED`，可重试，原因文本为 "The model API is currently overloaded and may experience intermittent errors."。
3. code 为 0 或 2：不可重试；HTTP 小于 400 时标记为未处理。
4. 非 `strictMidStream` 且错误属于中途断流时，code 4/8/13/14 可重试，原因为 "The stream was interrupted. Please continue the task you were working on."。
5. 其余按 code：4 → "Shorten your output to avoid hitting the context deadline timeout again..."；8 → overloaded；13 → strict 时不可重试，否则 "The model encountered an internal error."；14 → "The model is currently unreachable."。

外层 `ClassifyTransportStatus` FILE 22166976 在可重试时调用 `applyRetryDelay`：中途断流统一换成 stream-interrupted 分类；服务端 RetryInfo 大于 240 秒（FILE 22168923 `mov rdx, 0x37e11d6000`）直接变为不可重试，否则延迟取分类延迟和 RetryInfo 的较大值。

## 续接判定

字段名来自 `*continuation.Orchestrator` 和 `*continuation.legState` 运行时类型。上一轮已确认 `openCCPAContinuationStream` 把 `MaxContinuationAttempts` 设为 32、`MaxMidStreamRetries` 设为 3。

`canResumeOnError` FILE 30378464 必须同时满足：

- `hasUncheckpointedChunks` 为假，且已有 `latestContinuationToken`（FILE 30378502 / 30378511）；
- 当前 leg 没有 finish reason，或 finish reason 已被暂时压下；
- `maxContinuationAttempts > 0`、`continuationCount <= maxContinuationAttempts`、`midStreamRetryCount < maxMidStreamRetries`（FILE 30378560 / 30378576）；
- `ctx.Err()` 为空，错误不是 `io.EOF`、`context.Canceled` 或 ResourceExhausted；
- classifier 回调返回可重试，且延迟不超过 60 秒（FILE 30378767 `mov rcx, 0xdf8475800`）。

`Stream.classifyTransportRetryError` 先排除 ResourceExhausted，再调用 transport 分类，并取分类延迟与 `ExtractRetryDelay` 的较大值。`sleepForMidStreamRetry` 的等待为 `base << clamp(attempt-1, 0, 6)`，上限 5 秒（FILE 30380895），再取一半加 `[0, 一半)` 的随机抖动，最后不低于 classifier 给出的延迟。

`evaluateLegEnd` FILE 30378912 分三种结束：

| 结束方式 | 条件 | 结果 |
|---|---|---|
| EOF/nil | 正在从中途错误恢复、新 leg 没收到 candidate、且没有被压下的 MAX_TOKENS | 视为错误，使用 `lastMidStreamErr`，为空时用 `io.ErrUnexpectedEOF` |
| EOF/nil | 有 checkpoint、无未 checkpoint 输出、尝试次数未满、finish kind 为 1 或 2、输出未达 `initialMaxOutputTokens` | 开新 leg，已用 token 加上整段 leg 的计数（FILE 30379305/30379309） |
| EOF/nil | 上一条不满足但 MAX_TOKENS 曾被压下 | 清除状态，交由 `NewSyntheticMaxTokens` 合成结束 |
| 错误 | 已有续接或正在恢复、无未 checkpoint 输出、`isContinuationBudgetExhaustedError` 为真 | 合成 MAX_TOKENS 结束，不向上抛错 |
| 错误 | `canResumeOnError` 为真 | `midStreamRetryCount++`（FILE 30379790），已用 token 只加 checkpoint 计数（FILE 30379877），开新 leg |
| 错误 | 其他 | 原错误返回 |

`isContinuationBudgetExhaustedError` FILE 30381376 只接受 InvalidArgument 或 OutOfRange（FILE 30381575 `code | 8 == 11`），消息小写后需包含 `max_output_tokens` 和 `has already been exhausted`，或包含 input token 超限、`more than the max tokens limit allowed` 两句之一。

## 用量快照

`RecordCandidate` FILE 30377280 的关键规则：

- 收到新的、与上次不同的 continuation token 时，`midStreamRetryCount` 清零（FILE 30377752）；只有内容没有 token 时置 `hasUncheckpointedChunks`。
- 所有 token 计数先截为非负；input 为 `prompt - cached`。第一段 leg 记录 input/cache，后续 leg 复用第一段的值（FILE 30378053/30378060），不会把续接请求重复发送的上下文再计一次。
- thinking/response 输出为“之前各 leg 合计 + 当前 leg”；`TotalTokenCount = output + input + cache`。
- 可继续的 MAX_TOKENS 会设置 `SuppressFinishReason`（FILE 30378396），客户端看不到这次中间结束。

所以 `UsageSnapshot` 是累计快照：消费方只能取最后一个快照或直接替换，不能逐事件相加。

## fixture 覆盖

[retry_test.go](auth-transport-poc/retry_test.go) 新增 12 个测试，覆盖 HTTP 到 code 的映射、分类原因与 240 秒上限、硬配额/明文 502/预算耗尽消息、classifier 延迟合并、退避上下限、checkpoint 后恢复不重复计数、未 checkpoint 输出不恢复、60 秒恢复上限和重试次数、空恢复 leg 重新抛错、MAX_TOKENS 续接与预算停止、续接后预算耗尽合成结束。原有 13 个认证/transport 测试保持不变。

这些测试只证明 fixture 与本文件记录的静态规则一致，不证明官方客户端运行时行为，也没有覆盖 `isRetryableAPIError` 的完整顺序。

## 对精简方案的影响

模块划分不变：`AuthProvider` 与 `CCPAClient` 两个模块即可。`CCPAClient` 内部需要每次生成独立的 orchestrator 状态，并且对外的 usage 必须按快照替换。中途恢复依赖服务端 continuation token；未 checkpoint 的输出不能重放，429 不在流内重试。

复核命令：

```powershell
node H:/orca/rea/site/antigravity/analysis/v3/verify-cli-retry-contract-delivery.mjs
```

复核还会重新打开既有四个事务角色，执行历史回滚副本，并重复三个历史探针。它们是历史报告的回滚证据，不是官方认证或生成请求的运行验证。
