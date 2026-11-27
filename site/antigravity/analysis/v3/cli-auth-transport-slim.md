# 精简方案：单独抽离认证与上游通信

2026-11-27。接续 [200+ 并发完整方案](cli-gateway-200-plus.md)；本文件作为下一步优先实现方向。状态：接口设计，未实现、未执行官方客户端。

推荐复用 Subway 的用户鉴权、账号池、调度、限额、API/SSE 和计费，只新增 `AuthProvider` 与 `UpstreamTransport` 两个模块。先在同一 Go 进程内调用；需要复用官方原生实现时，再验证能否将这两个能力放进小型 bridge。

```mermaid
flowchart LR
    S[Subway：鉴权 / 账号池 / 调度 / 计费] --> T[UpstreamTransport]
    T --> A[AuthProvider]
    T --> G[官方服务]
```

## 1. 模块边界

| 模块 | 负责 |
|---|---|
| `AuthProvider` | 按账号加载凭证、必要时刷新、给本次请求附加授权、报告需重新登录状态 |
| `UpstreamTransport` | 端点、请求编码、条件头、连接复用、代理、流式读取、取消与错误分类 |
| Subway | 对外 API、请求语义转换、会话归属、账号选择、并发/预算、响应转换与计费 |

用户 API Key 留在 Subway；refresh token 由认证模块管理，使用 secret 引用。访问令牌只在内部请求上使用，不新增公开的 token 导出接口。

建议目录与接口如下，均为拟新增设计，需要在真实 Subway 源码上对接：

```text
internal/pkg/antigravity/
  auth/          # credential store、refresh、授权与失效处理
  transport/     # codec、headers、endpoint、HTTP/SSE、代理与取消
```

| 内部接口 | 契约 |
|---|---|
| `Authorize(ctx, accountRef, request)` | 在确定目标 host 后，为本次请求附加授权；不修改共享 headers |
| `Invalidate(ctx, accountRef, reason)` | 区分 token 失效、撤销、scope 不足和服务拒绝 |
| `Generate(ctx, accountRef, input)` | 接收既有转换层的结构化输入，返回流和响应元数据 |
| `Models(ctx, accountRef)` | 查询可用模型，沿用相同认证、代理和端点策略 |

`input`、流类型和错误结构优先复用现有 Subway 类型。wire body 的最终构造只保留一份，集中到 transport 的 codec；旧请求转换层迁移时明确边界，避免两边重复包装。

## 2. “抽离”的两种实现

| 实现 | 做法 | 当前判断 |
|---|---|---|
| `native_http` | 将 Subway 现有认证与 HTTP 实现按上述边界重构，依据已分析协议补齐 | 最直接的轻量实现；协议与版本兼容仍由项目维护 |
| `official_bridge` | 通过经过验证的官方接口或原生 bridge，仅复用认证与传输能力 | 保留为验证目标；尚未证明可脱离完整 agent 独立调用 |

这两个实现可以共用接口，但不能把独立重实现称为“复用了官方客户端实现”。如果保留官方实现是硬要求，应先验证 `official_bridge`，验证失败时报告限制，不自动改成自实现。

已有静态证据确实提供了拆分线索：

| 样本 / 文件 | 函数 | 零起始文件字节偏移 | 能证明什么 |
|---|---|---:|---|
| C3 / `native-refactor.json` | `ccpa.BuildRequest` | 30421376 | CLI 二进制含独立请求编码函数，E3 符号证据 |
| C3 / 同上 | `ccpahttp.(*Transport).Stream` | 30493184 | CLI 含独立传输函数，E3 |
| C3 / 同上 | `ccpahttp.(*Transport).Unary` | 30495360 | CLI 含非流式传输函数，E3 |
| M3 / `generation-callers.json` | `GenerateStream → ccpa.BuildRequest` | 37704244 | Hub 中有已追踪的实际调用边，E2 |

C3 为 Windows amd64 agy 1.5.18；M3 为 macOS arm64 Hub 2.35.2。以上证明模块存在，没有证明这些函数是可供外部加载的 SDK 接口，也没有证明 CLI 可以绕过初始化直接调用它们。

ACP 是当前已确认的官方 agent 通信入口 [S1]。它仍包含会话和 agent 生命周期，不能直接当作纯 HTTP transport。官方还有 SDK 文档 [S2]，但本轮未验证其中存在满足本方案的低层认证/传输入口。

## 3. 认证与通信的最小实现要求

- 刷新采用每账号 singleflight；多实例部署时复用现有存储锁及版本化更新，避免并发覆盖凭证。Subway 与 bridge 中只能有一个刷新拥有者。
- token 按账号与授权范围隔离；明确过期时间、提前刷新窗口和不可恢复的授权错误。`403` 不统一当作 token 过期。
- 所有出站请求先检查 endpoint/action 白名单，再附加认证；调用方不能传任意 URL。
- 复用连接池，依据代理和 TLS 配置隔离 client；认证放在请求级，不通过修改共享 client 状态切换账号。
- `context` 的取消与期限贯穿授权、HTTP、流式读取；调用方关闭响应体，慢客户端触发有界背压。
- 保留工具结果与签名的既有传递语义，transport 不改写、不伪造；必要的会话关联仍由 Subway 管理。
- 已发送请求发生断流或结果不明时，不自动换号重发。记录任务结果与用量不确定性，防止重复工具副作用。

## 4. 对 200+ 并发的影响

采用 `native_http` 时，并发单位变成请求与连接，可以复用 Go HTTP client；不再把“200 路请求”直接换算成“200 个 CLI 进程”。仍需实测长连接、连接池、缓冲、取消、真实上游额度和多账号正确性。

采用 `official_bridge` 时，能否让多个请求共用一个认证/传输实例，取决于实际线程安全、账号状态与官方接口能力；尚不能承诺减少到几个进程，或给出节省比例。

原方案的执行节点采购假设暂不沿用。先在现有 Subway 测试环境验证 1→16→32→64→200 路，采集 CPU、完整进程树内存、首事件延迟、连接数、失败率和实际额度，再决定扩容。

## 5. 最短落地路径

1. 明确实现选择：需要“轻量重构”，还是必须“运行官方实现”。优先复用已有 Subway 代码；后者先做 bridge 可行性验证。
2. 固定样本，继续定位认证依赖、初始化条件和可用接口；验证能否只完成授权、模型查询和一次流式生成。
3. 在真实 Subway 源码中接入两个内部接口，保留现有账号池、用户鉴权、计费及 SSE；不新增独立任务平台。
4. 用获授权测试账号验证刷新、流式、取消、代理、工具签名与账号隔离；通过后逐级压测。

第一阶段验收是“一次授权＋一次流式生成＋可取消＋不串账号”，并说明使用的是官方实现还是自实现。当前仓库是分析项目，没有完整 Subway 后端；此次交付为精简设计，运行验证仍未完成。

## 依据

- [原始符号清单](native-refactor.json)、[已追踪调用边](generation-callers.json)、[CLI 可行性记录](cli-gateway-feasibility-evidence.json)。
- [交付核验记录](cli-gateway-200-plus-verification.json)，精简版检查保存在 supplements 中。
- S1：`https://antigravity.google/docs/cli/acp`。
- S2：`https://antigravity.google/docs/sdk`。
- S3：`https://antigravity.google/docs/install/`，认证与系统 keyring 说明。

已公开完整方案和配置样例保留为历史设计；实施以本精简版及其实际验证结果为准。
