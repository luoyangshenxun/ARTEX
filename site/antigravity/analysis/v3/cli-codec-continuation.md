# C3 codec、续接、签名与用量边界

核验日期：2026-11-27。对象仍是 `agy 1.5.18 windows-amd64` C3 样本，SHA-256 为 `a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d`。本轮只做静态字节、函数调用边和 Go 运行时类型分析，没有执行官方客户端、发起 OAuth 或向 Google 服务发送请求。

机器可读结果见 [codec/continuation evidence](cli-codec-continuation-evidence.json)、[codec contract](cli-codec-continuation-contract.json) 和 [本轮验证记录](cli-codec-continuation-results.json)。生成和复核脚本为 [trace-cli-codec-continuation.mjs](trace-cli-codec-continuation.mjs) 与 [verify-cli-codec-continuation-delivery.mjs](verify-cli-codec-continuation-delivery.mjs)。

## 已还原的链路

```mermaid
flowchart LR
    G["CodeAssistClient.GenerateStream"] --> B["ccpa.BuildRequest<br/>FILE 30421376"]
    G --> O["openStreamGenerateContentWithOptions"]
    O --> A["openCCPAContinuationStream<br/>FILE 38880000"]
    B --> D["processToolCalls / processToolMessages"]
    B --> E["attachMasterMessageThoughtSignature"]
    A --> F["continuation.NewStream<br/>CALL 38880684"]
    F -.装配 adapter.-> W["ccpaWireAdapter.processResponse"]
    R["ResponseStream.receiveLocked"] -.接收器接口.-> S["Stream.Recv"]
    S --> H["recvDirect"]
    S --> I["recvHoldLastChunk"]
    H --> J["tryContinueStream"]
    I --> J["tryContinueStream"]
    J --> K["openNextContinuationLeg"]
    K -.已绑定 clone 回调.-> L["cloneCCPARequestWithContinuationToken"]
    K -.Transport 接口.-> T["ccpahttp.Transport.Stream"]
    T --> C["MarshalRequest → protojson"]
    R --> V["ccpa.ConvertResponse"]
    W --> Q["RecordCandidate / applyUsageOutcome / replayUsageSnapshot"]
```

实线表示已核对的直接调用关系，虚线表示接口或装配后回调；不是运行轨迹。本轮从 79 个选定函数中复核了 935 条直接 `CALL` 指令；每条边都重新检查了 `E8` opcode、相对位移和目标地址。共记录 68 个间接调用位置，下面只对装配证据充分的回调给出条件绑定，未把全部间接调用认定为已解析。

## 请求与 JSON 编码

外层 `v1internal.GenerateContentRequest` 的运行时类型位于 FILE 203704424，schema 含 `project`、`request_id`、嵌套 `request`、`model`、`user_prompt_id`、`user_agent`、`request_type`、`enabled_credit_types`。这不代表每条请求都会非空设置全部字段。

沿外层 `Request` 字段的真实类型指针，实际内层是 FILE **204841736** 的 master 请求；同一二进制里还有 FILE 204819248 的同名版本，不能混用。实际 `GenerationConfig` 在对象 +168，`SessionId` 在 +192，`ContinuationToken` 在 **+272**，其 protobuf 字段号为 21。响应和 usage 也按指针链消歧，全部指针及字段 tag 已写入 contract，证据级别 E3。

`ccpahttp.MarshalRequest` 在 FILE 30482240，直接 CALL 30482432 到 `protojson.MarshalOptions.marshal`。options 的 48 字节区间先清零；类型字段证明 `UseProtoNames` 在 +25，`UseEnumNumbers` 在 +26，而本函数只按 `thinkingLevel > 4` 的条件设置后者（FILE 30482380）。所以该函数路径使用 protobuf JSON 的 lowerCamelCase 名称，例如 `requestId`、`userPromptId`、`continuationToken`；默认不补齐未设置字段。不能用 Go 的 `encoding/json` struct tag 推断这里实际发 snake_case，证据级别 E2/E3。没有实际发送请求验证服务端接受行为。

## 工具调用和 thought signature

`ccpa.BuildRequest` 直接调用 `processToolCalls`（CALL 30423575）、`processToolMessages`（CALL 30424075）和 `attachMasterMessageThoughtSignature`（CALL 30428141）。前者调用 `encoding/json/v2.Unmarshal` 解析函数调用参数，并创建 function-call part；工具结果则用 `ChatMessagePrompt.ToolCallId`（对象 +112）查找先前保存的调用名称，再选结构化或字符串 function-response part。查表 CALL 在 30435082；目标缺失有错误分支，而不是随意猜工具名称。

| 签名/ID 路径 | 本轮直接观察，均为 C3 E2/E3 |
|---|---|
| 请求工具调用签名 | FILE 30433795 读 `ChatToolCall.ThinkingSignature`（+104，字节切片），30433850 写 master `Part.ThoughtSignature`（+48，字节切片） |
| 响应工具调用签名 | FILE 30448596 读 master part +48；30448854 写回 `ChatToolCall.ThinkingSignature` +104 |
| message 级补签名 | `attachMasterMessageThoughtSignature` FILE 30434400：优先找非 thought 且非 function-call part，再尝试 function-call part，最后首 part；已有签名即保留，候选分支选择后不会继续给其他 part 补签名 |
| 补签名的调用条件 | FILE 30428089 检查配置布尔值，30428107 检查签名字节切片；不能无条件调用 |
| 响应工具调用缺 ID | CALL 30448431 进入 `uuid.NewRandom`，生成 UUID；已有 ID 则走保留路径 |

`ChatToolCall` 同时存在 string `ThoughtSignature` 和 bytes `ThinkingSignature`。这次追到的 master part 往返使用后者；不能把两个字段按名字相似合并。本轮证明的是二进制内部映射，没有实现多轮签名缓存、外部 API 适配或将签名绑定到真实账号的运行验证。

## continuation 和中途重试

`continuation.Orchestrator` 持有最新 continuation token、之前各 leg 的 thinking/response token、上一份 usage snapshot、续接次数、中途重试次数、最大次数和 `hasUncheckpointedChunks` / `resumingFromMidStreamError` 状态。配置类型同时有 `MaxContinuationAttempts`、`MaxMidStreamRetries` 和退避时长。

`Stream.Recv` 在 direct 和 hold-last-chunk 两条路径之间选择，两条路径均会进入 `tryContinueStream`。`NewStream` 计算 `HoldLastChunkForEOF || OnLegEndChunk != nil || OnTrailingEOF != nil`（FILE 30470513–30470554）。C3 这处 `openCCPAContinuationStream` 没有设置这三个配置，因此**这里静态装配为 direct 模式**；不能因为通用代码含 hold 分支就声称本路径一定暂存末块。

此构造函数明确写入最大续接次数 **32**（FILE 38880558）和最大中途重试次数 **3**（38880566）；这些是官方样本此路径的常量，不是 Subway 应照搬的运维建议。`canResumeOnError` 首先检查 continuation token、未检查点输出、次数和结束状态，然后才进入错误分类；完整分类回调仍未解决。因此“不明结果下盲目重放”仍不成立。

`openNextContinuationLeg` 在 FILE 30472845 调用 next-request-ID 回调，在 30473456 调 clone-with-token 回调，再装配下一条流。C3 对 clone 回调的装配指向 FILE 205911392 的函数值，其入口解到 `cloneCCPARequestWithContinuationToken` FILE 30463616；processResponse / synthetic-max-tokens 回调也分别解到 30482080 / 30482176。这里用原字节的**有符号** RIP 位移核验，修正工具预览将负位移显示成无符号值的问题。

clone 函数复制外层大部分字段，显式替换 `requestId` 和内层 request；内层先以 reflection 复制排除五字段后的其余内容，再直接复制 `contents`、`tools`、`systemInstruction`，用 `proto.Clone` 复制 generation config，并写入新的 token bytes。因此它**保留原上下文及工具/系统指令**，不是发一个只含 token 的空请求，也不是完整重跑一遍 agent 对话。每 leg 的 ID 来自回调，不能假设沿用旧 ID；回调实际格式仍未还原。

这与上一轮本地原型的“半截 SSE 不重放”有关键差别：官方有明确的 continuation leg 机制，可以在已检查点的条件下建立新请求。原型目前没有实现这个机制，因此不能把原型结果当成官方续接兼容。

## 用量和响应转换

`ResponseStream.receiveLocked` 直接进入 `ccpa.ConvertResponse`。响应流对象持有 `sentInitialUsage`、`lastResponseID`、当前消息和错误；`ccpaWireAdapter` 持有 prompt/cache/tool-use/candidates 的 modality token details。其 `processResponse` 直接串起 `RecordCandidate`、`applyUsageOutcome` 和 `replayUsageSnapshot`，说明用量处理包含跨响应与续接 leg 的状态。

`RecordCandidate` FILE 30377280 还原出的正常 usage 路径为：

- 首 leg 非缓存输入为 `max(prompt - cached, 0)`，缓存输入为 `max(cached, 0)`；在 FILE 30378053 / 30378060 保存初始计数。
- 续接后继续使用已保存的初始输入/缓存；thinking 和 response 输出分别加上之前 leg 的计数（FILE 30378111 / 30378124）。
- `UsageSnapshot` 保存上述归一化累计值，adapter 再写回响应并可在无新候选时重放快照。

因此不能对每个 SSE 事件的 `totalTokenCount` 直接求和，否则累计快照会重复计费。这个结论针对已追到的 token snapshot；还没有还原 consumed credits、全部异常计数和与 Subway 账单的最终映射，也没有真实用量数值。

## 对精简方案的影响

对外仍可维持两个 Go 模块：`AuthProvider` 管 token source 与持久化；`CCPAClient` 同时持有 codec、HTTP/代理/SSE、每次生成独立的 continuation/usage 状态。这不要求增加四个服务或每账号启动一个 CLI 进程。上一轮只验证了认证和基础 transport 的自有本地原型；本轮确认 codec 与有状态续接必须包含在通讯模块内。

本轮没有实现新的 codec 或 continuation adapter，也没有修改 Subway 源码，因此没有新增“官方兼容”fixture。下一步先在同一 C3 样本上补错误分类回调和隔离的 token/usage fixture；生产接入仍需绑定 Subway 实际源码根目录，逐字段对照 request transformer。

复核命令：

```powershell
node H:/orca/rea/site/antigravity/analysis/v3/verify-cli-codec-continuation-delivery.mjs
```

复核还会重新打开既有四个事务角色，执行历史回滚副本，并重复三个历史探针：BASELINE `2.32.0 / cl 1020486441 / v1`，MODIFIED `2.35.2 / cl 1029311855 / v3`，ROLLBACK 恢复 BASELINE。它们是历史报告的回滚证据，不是官方认证或生成请求的运行验证。
