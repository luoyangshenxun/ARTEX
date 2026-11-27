# Subway＋官方 agy：200+ 并发服务技术方案

日期：2026-11-27。状态：设计稿，可用于拆分开发任务和组织压测；尚未部署。

适用目标是通过统一网关，为多个获授权的用户提供官方 CLI 驱动的 agent 服务。网关负责用户、预算、调度和对外协议，官方 `agy` 负责其认证、agent 执行和上游通信。本方案选择 ACP 子进程接口，不修改客户端二进制，也不在网关重建 Antigravity 指纹。

配套文件：[配置示例](cli-gateway-200-plus.config.example.json)、[交付核验记录](cli-gateway-200-plus-verification.json)。配置字段是本方案定义的接口，后续需要实现加载器；它不是现有 Subway 已支持的配置文件。

## 1. 目标、证据和上线门槛

### 1.1 “200 并发”的三个口径

| 口径 | 本方案中的含义 | 容量依据 |
|---|---|---|
| 在线连接数 | 持有 HTTP/SSE 连接的用户数 | 网关连接、缓冲、带宽和文件描述符 |
| 驻留会话数 | CLI 中仍保留上下文的会话数 | 活跃与空闲 worker 的完整进程树内存 |
| 执行并发数 | 已进入 agent 执行、尚未结束的任务数 | 执行槽位、CPU、内存、工具及上游可用容量 |

最终目标为 200 个同时执行的任务，并允许继续横向增加执行节点。首期部署以 200 个在线连接为压测目标，从 16–32 个执行槽位逐步放量。排队任务不计入执行并发，在线连接也不等于已分配 CLI 会话。

### 1.2 当前已知与待验证项

| 项目 | 当前依据 | 对设计的影响 |
|---|---|---|
| `agy acp` | 官方文档 [S1]；C3 中有 ACP JSON-RPC、session new/prompt 符号 [L1] | 选择 ACP 为主要驱动 |
| headless 常驻输入 | 官方文档说明同一进程处理连续对话，usage 为会话累计值 [S2] | 仅作独立会话的备选驱动 |
| CLI 版本 | 本地静态样本 C3 为 Windows amd64 `agy 1.5.18` [L1] | 固定版本和 SHA，升级先验证 |
| Linux CLI 生产可用性 | 官方安装页列出 Linux CLI 安装入口 [S9]；本地未分析 Linux CLI | Linux 镜像、架构、认证、子进程和沙箱必须单独验收 |
| 同进程多会话并发 | ACP 定义独立会话；当前 `agy` 并行正确性未实测 | 首期一个 worker 同时执行一个任务 |
| 会话加载、恢复和迁移 | 需要协商 ACP 能力，并验证具体版本 [S4] | 默认禁止自动恢复和跨节点迁移 |
| 资源与吞吐 | 本地未执行官方客户端，内存、CPU、延迟均无实测 [L2] | 下文机器配置为试点与预算假设 |
| 上游额度 | 官方说明额度与实际 agent 工作量有关 [S3] | 账号预算与本地执行槽位分别控制 |

上线前必须得到确定结果：所选账号/团队授权适用于服务对象；生产操作系统有可用的官方 CLI；无交互认证与续期可用；会话与工具隔离通过；账号实际允许的并发和额度能够支撑目标。任一条件未满足时，只开放已经通过验收的容量。

## 2. 总体架构

```mermaid
flowchart TB
    U[调用方：每人独立 API Key] --> LB[负载均衡 / Nginx]
    LB --> G1[Subway Gateway A]
    LB --> G2[Subway Gateway B]
    G1 --> D[调度模块]
    G2 --> D
    D --> PG[(PostgreSQL：任务与会话权威状态)]
    D --> R[(Redis：分发、限流、事件短缓存)]
    D --> W1[Worker Supervisor 节点 A]
    D --> W2[Worker Supervisor 节点 B]
    D --> WN[Worker Supervisor 节点 N]
    W1 --> A1[隔离运行环境 / agy acp]
    W2 --> A2[隔离运行环境 / agy acp]
    WN --> AN[隔离运行环境 / agy acp]
    A1 --> UP[官方服务]
    A2 --> UP
    AN --> UP
```

网关与执行节点分开部署。调度模块首期可以与网关共进程，通过数据库原子认领任务，避免提前引入独立调度集群。Worker Supervisor 与网关之间采用内部 gRPC/mTLS，Supervisor 与 `agy` 之间采用 stdin/stdout ACP JSON-RPC。

使用 Go 实现网关适配、调度模块和 Supervisor，便于与 Subway 后端整合。当前分析仓库没有 Subway 完整源码；下文组件名、表名和路由均为拟新增设计，需要在取得真实源码后映射到现有账户、鉴权、计费模块。

## 3. 组件职责与信任边界

| 组件 | 职责 | 持有的数据 |
|---|---|---|
| Gateway | 用户鉴权、请求校验、创建任务、SSE、取消、结果读取 | 用户 API Key 的哈希及授权结果；不向调用者暴露上游凭证 |
| 调度模块 | 用户公平排队、账号资格筛选、会话绑定、认领与预算预留 | 账号标识、容量、租约、会话路由 |
| Supervisor | 准备隔离环境、启动 CLI、ACP 协商、转发事件、取消、回收完整进程树 | 当前节点被授权使用的凭证 |
| PostgreSQL | 任务、会话、预算、幂等与审计的权威记录 | 持久数据；凭证仅存外部 secret 引用 |
| Redis | 分发通知、快速限流、节点心跳缓存、短期事件重放 | 可重建状态；不作为任务是否执行过的唯一依据 |
| Secret 管理 | 保存凭证、限制节点读取权限、轮换与撤销 | 加密凭证及访问审计 |

用户 API Key 与官方账号凭证是两套身份。客户端不能选择任意 `account_id`、提供服务器文件路径，或直接控制 CLI 参数、环境变量、MCP 配置。

## 4. 账号、用户、会话与 worker

### 4.1 路由规则

每段对话保存以下关联：

```text
tenant_id + user_id + conversation_id
    -> account_id
    -> worker_id + worker_generation
    -> acp_session_id
    -> workspace_id
```

`conversation_id` 使用网关生成的随机标识。所有读取、续聊、取消和事件重连都校验所属 tenant/user，不能仅凭会话 ID 访问。锁和限额使用结构化字段或无歧义编码，避免字符串拼接发生碰撞。

新对话按账号授权范围、可用预算、账号并发上限和节点资源选择去向。已有对话固定使用原账号与原会话；账号失效时结束或暂停该对话，提供明确错误。换账号作为新对话处理，不隐式重放历史工具调用。

### 4.2 首期进程隔离模型

首期 worker 在其生命周期内绑定一组账号、tenant/user 和 conversation：

- 一个 worker 同时执行一个任务，同一对话的轮次串行化。
- 不同不互信用户使用不同 worker、工作目录与操作系统权限边界。
- 一个账号可以授权多个 worker，但所有 worker 共享该账号的独立并发与额度限制。
- worker 不通过修改登录状态切换账号；重新分配给另一对话时销毁旧运行环境。
- 后续只有在实测证明状态、权限、取消和事件路由均隔离后，才考虑同信任域的同进程多 session。

账号环境与工具沙箱分层：默认 OS keyring、用户配置和登录状态可能被 CLI 复用 [S6]，只更换 `cwd` 或 `HOME` 不足以证明隔离。共享凭证模式若无法阻止不可信工具读取账号凭证，不开放该账号的多人工具执行；可选择每用户独立授权，或使用经验证可禁用工具的文本服务模式。

### 4.3 空闲会话与资源回收

在线连接、驻留会话分别限额。试点最多 32 个执行 worker，加 8 个空闲 worker，共 40 个驻留进程；每节点初始上限分别为 16 和 20。

空闲回收必须满足以下任一条件：

1. 当前版本的保存、加载和恢复功能已通过验证，可安全挂起该会话。
2. 对话已结束，或达到用户明确知晓的会话期限，可以关闭。

未验证恢复时，不承诺低成本保留 200 段长期 CLI 上下文。驻留配额耗尽则拒绝新会话或排队等待，返回容量状态。不能销毁进程后仅凭聊天文本重建并宣称完整恢复了工具、签名和 agent 状态。

## 5. 对外接口与兼容范围

优先新增原生任务接口，将 agent 生命周期显式暴露：

| 接口 | 行为 |
|---|---|
| `POST /api/v1/agent/conversations` | 创建会话记录；按策略预留驻留容量 |
| `POST /api/v1/agent/tasks` | 提交一轮任务，返回 `202`、`task_id`、排队状态 |
| `GET /api/v1/agent/tasks/{task_id}` | 查询状态及最终结果 |
| `GET /api/v1/agent/tasks/{task_id}/events` | SSE；支持有界重连窗口 |
| `POST /api/v1/agent/tasks/{task_id}/cancel` | 请求取消，幂等返回当前状态 |
| `DELETE /api/v1/agent/conversations/{id}` | 关闭会话并回收资源 |

所有写请求携带用户级 `Idempotency-Key`。同用户、同 key、同规范化请求哈希返回同一 task；key 相同但内容不同返回 `409`。幂等记录建议保留 24 小时，超过保留期后不承诺去重。

提交任务示例，`MODEL_ALIAS` 由服务端模型白名单解析：

```http
POST /api/v1/agent/tasks
Authorization: Bearer USER_API_KEY
Idempotency-Key: REQUEST_KEY
Content-Type: application/json

{
  "conversation_id": "CONVERSATION_ID",
  "model": "MODEL_ALIAS",
  "input": [{"type": "text", "text": "分析这个项目的入口结构"}],
  "disconnect_policy": "continue"
}
```

```json
{
  "task_id": "TASK_ID",
  "conversation_id": "CONVERSATION_ID",
  "status": "QUEUED",
  "events_path": "/api/v1/agent/tasks/TASK_ID/events"
}
```

鉴权失败返回 `401`，用户无权访问资源统一返回 `404`；能力或参数不支持返回 `400`，幂等内容冲突返回 `409`，用户/服务限额返回 `429`，执行集群不可用返回 `503`。错误体包含稳定 `code`、`task_id`（如已有）和 `retryable`；不能向客户端回传内部路径、凭证或完整上游错误。

`/v1/chat/completions` 作为第二阶段兼容层，明确支持的内容、模型、参数和流式事件。客户端通过扩展 metadata 或约定 header 携带显式 conversation ID；不通过比较 messages 文本猜测会话。未知参数、未支持的结构化输出、多模态或工具语义返回明确错误，避免静默忽略。

ACP agent 更新不等同于通用 completion token；外部 `tool_calls` 与 CLI 自己执行工具也不是天然一一对应。逐项实现映射和契约测试，不能将目前静态发现的接口声明为完整 OpenAI API 兼容。

## 6. 请求处理与执行确认

一次原生任务的执行过程：

1. Gateway 校验身份、请求大小、会话归属、模型策略和预算资格。
2. PostgreSQL 事务内创建 task、幂等记录和 outbox 事件。
3. outbox dispatcher 将通知写入 Redis Streams。消息可以重复投递，task 是执行依据。
4. 调度器选择候选账号、节点；数据库事务中检查并原子认领任务，预留并发与预算，生成递增 fencing token。
5. Supervisor 校验 task、token 和自身 generation，准备或复用该会话的隔离环境。
6. ACP 初始化、能力与认证检查完成后，记录 RUNNING，再发送 prompt。
7. CLI 的更新经过标准化、脱敏和大小限制，转发给 Gateway；最终结果与用量写入数据库。
8. 终态通过 compare-and-set 写入一次，结算预算；已确认停止的任务释放槽位，结果不明的任务保留隔离占用并核对；重复通知读取已有结果。

数据库提交完成前不向 CLI 发送 prompt。Redis 消息确认丢失、消费者重启、队列重领均不得直接触发第二次执行。系统目标是“已识别任务最多一个有效执行拥有者”，不声称对外部模型和工具提供端到端 exactly-once。

内部 RPC 至少提供 `GetCapabilities`、`StartTask`、`WatchTask`、`CancelTask`、`DrainNode`。每次操作携带 task、tenant/user、node、worker generation 和 fencing token，Supervisor 验证 mTLS 调用方及当前数据库授权。`StartTask` 的重复调用返回既有执行状态，不重新发送 prompt。

## 7. 调度、限额与背压

### 7.1 两级公平调度

先按 tenant/user 做加权轮转，再为该用户选合格账号和节点。默认用户权重为 1，单用户同时执行 1 个任务。付费等级可以提高权重或用户并发上限，但不能突破账号或全局容量。

账号初始执行上限为 1，是保守试点值；只有官方授权、可用配额与实测结果支持时才提高。初始 32 个机器槽位不保证能放行 32 个上游任务。

账号候选排序以可用并发、预算余量和队列等待为依据。已有对话不参与换号排序；账号冷却、额度不足时，其会话等待恢复或返回明确状态。

### 7.2 独立的 admission 条件

任务必须同时满足：

- 用户与 tenant 的预算、执行并发和排队上限。
- 会话无其他活动任务，或本轮按序排队。
- 账号处于 READY，授权、额度和账号执行槽位可用。
- 节点资源水位、进程数、驻留容量和版本符合要求。
- 当前请求所需能力已通过验证。

执行并发上界由机器槽位、账号允许容量、实际服务速率与资源水位共同决定。多个 worker 或 API Key 不作为扩展同一上游额度的依据；若采用正式 Gemini API，限额按项目而不是 API Key 计算 [S7]。

### 7.3 建议初始策略

| 项目 | 试点值 | 处理方式 |
|---|---:|---|
| 全局执行槽位 | 32 | 随压测逐级提高 |
| 每 worker 执行槽位 | 1 | 首期关闭同进程并行 |
| 每账号执行上限 | 1 | 后续按获准容量单独配置 |
| 每用户执行上限 | 1 | 可按服务等级调整 |
| 全局排队上限 | 256 | 满时返回 `429` 与重试建议 |
| 每用户排队上限 | 4 | 避免单用户占满队列 |
| 最大排队时间 | 30 秒 | 超时结束，不继续偷偷执行 |
| 默认单任务期限 | 300 秒 | 按允许的任务类型调整 |
| 请求体上限 | 1 MiB | 大文件走受控独立存储接口 |

预算先预留、后结算。CLI 若没有可强制执行的 token/credit 上限，预留只是估计，须明确可能超支；严格硬预算套餐仅开放已经证实能强制终止和计量的能力。

## 8. ACP 驱动与权限

Supervisor 启动固定版本的 `agy acp`，仅通过白名单设置 argv/env。stdout 用于协议，stderr 单独采集并脱敏；设置最大帧、最大待处理请求和缓冲上限。协议解析错误使 worker 停止接新任务。

握手阶段执行 ACP 初始化，读取 agent 实际声明的能力，再验证认证和 session 创建。load/resume、模型选择、usage、工具、取消和内容类型逐项记录在版本能力矩阵中。官方滚动文档与固定样本不一致时，以实际版本握手和兼容测试结果为准 [S1][S4]。

首期权限策略：

- 用户请求不能启用任意工具或提升权限。
- 默认拒绝未经允许的文件、shell、网络及 MCP 权限请求；不能自动同意所有弹窗。
- 平台策略需要的硬限制若无法由 CLI 或 OS 边界强制执行，则不接纳该任务类型。
- workspace 使用服务器生成的路径，校验真实路径、符号链接与挂载边界。
- 外部 URL、工具网络、子进程均纳入 egress/资源策略。

CLI 可能启动 `language_server` 等子进程，资源统计与回收覆盖整个进程树。Linux 通过经过验收的 cgroup/sandbox 实现，Windows 通过受限运行身份、VM 和 Job Object 等实现，macOS 另选受支持的隔离方式。生产 OS 没有通过验证前，不把 Linux Docker 镜像当成可直接运行的既有交付。

## 9. 状态、租约和故障恢复

### 9.1 任务状态

```mermaid
stateDiagram-v2
    [*] --> QUEUED
    QUEUED --> LEASED
    QUEUED --> FAILED: admission 或排队超时
    QUEUED --> CANCELLED
    LEASED --> RUNNING
    LEASED --> QUEUED: 证实尚未发送 prompt
    RUNNING --> SUCCEEDED
    RUNNING --> FAILED
    RUNNING --> CANCEL_REQUESTED
    CANCEL_REQUESTED --> CANCELLED: 确认停止
    CANCEL_REQUESTED --> UNKNOWN_OUTCOME: 无法确认
    RUNNING --> UNKNOWN_OUTCOME: 节点丢失或结果不明
```

租约建议 60 秒，心跳 10 秒；Supervisor 连续 20 秒无法续约时停止新动作，并开始取消和进程回收。使用数据库时间处理租约，fencing token 由数据库递增生成，所有事件、结算和终态更新携带该 token。

fencing 只能拒绝旧拥有者继续修改网关状态，不能撤回已发送的模型请求或外部工具副作用。RUNNING 任务租约过期后标记结果不明，不自动转发给另一节点再执行一次。

UNKNOWN_OUTCOME 的租约到期不等于释放了上游执行容量。对应 worker/账号容量进入隔离状态，直到确认进程与任务停止，或按明确的上游期限和人工核对流程解除；不能因超时直接补发同一任务。

### 9.2 故障处理

| 故障 | 处理 |
|---|---|
| 未发送 prompt 的领取失败 | 确认无执行后重新排队 |
| 生成中 CLI 崩溃或节点丢失 | 标记 UNKNOWN_OUTCOME，保留已知事件和用量，不自动重跑 |
| Gateway 重启 | task 继续存在；客户端凭同一 task ID 查询/重连 |
| 用户取消 | 发送 ACP cancel；等待确认，超时回收进程树并标记已确认或不明结果 |
| Redis 故障 | 暂停新分发，DB outbox 保留；现有任务在 DB 租约有效时继续或按策略取消 |
| PostgreSQL 故障 | 停止新认领、续约失败时 fail closed；防止双重执行 |
| 上游限流 | 按反馈退避并限制新接纳，遵循任务总期限 |
| 认证失效、授权拒绝 | 账号停止接新任务并通知运维，不自动换号重复原任务 |
| 客户端断线 | 按明确的任务策略继续或取消；与 TCP 断开分开建模 |

原生异步任务默认 `continue`，客户端可重连；同步兼容接口默认 `cancel_on_disconnect`，留 2 秒重连宽限。取消请求先记为 CANCEL_REQUESTED，只有确认执行停止后才记 CANCELLED。默认 grace 为 10 秒，随后有 5 秒进程树回收窗口；外部工具结果仍不确定时保留 UNKNOWN_OUTCOME [S5]。

## 10. 流式链路与结果保存

Supervisor 与拥有该流的 Gateway 建立内部流，使用有界缓冲与背压。Redis 保存有限时间和容量的事件缓存，PostgreSQL 保存权威终态、最终文本及用量；不按每个 token 单独写 SQL。

SSE 事件使用 `task_id + monotonic_sequence`，至少包含 queued、started、content、tool_status、usage、completed、error。心跳 15 秒，不计入模型文本。首个 SSE 响应后，通过事件表达错误；HTTP 状态不能再修改。

事件重放初始窗口为 5 分钟，每任务最多 1 MiB，全局缓存预算 256 MiB。达到限制先淘汰旧事件，保留终态。超过窗口返回 `event_history_expired` 或最终结果快照；不假装无损重连，更不重新生成补齐事件。最终结果另有大小上限与存储策略。

Nginx 为流式路由关闭响应缓冲和缓存，设置读取超时 75 秒，并关闭该路由的请求自动重试。`proxy_read_timeout` 指连续两次读取间的超时，不是任务总期限；任务期限由网关单独控制 [S8]。

## 11. 数据模型

优先复用 Subway 已有 tenant、用户、API Key 和账号表。拟新增或扩展：

| 表/记录 | 关键字段与约束 |
|---|---|
| `agent_conversations` | tenant/user、account、worker/generation、ACP session、workspace、状态、版本能力、最后活动时间 |
| `agent_tasks` | task ID、conversation、请求哈希、状态、deadline、lease owner/expiry、fencing token、结果引用 |
| `agent_idempotency` | tenant/user/key 唯一、request hash、task ID、过期时间 |
| `agent_outbox` | task ID、事件类型、发布状态；允许重复发布 |
| `agent_workers` | node、PID/进程组标识、CLI version/SHA、OS、generation、健康和资源 |
| `agent_account_capacity` | account ID、资格状态、允许并发、占用数、预算与冷却状态 |
| `agent_usage_ledger` | task/turn、计量来源、可信度、原始计数引用、结算版本 |
| `agent_audit_events` | 身份、策略决定、权限/取消/账号管理动作；不存凭证明文 |

数据库原子更新保证认领、占用、释放和终态结算只发生一次。Redis 中的快速计数只用于提前拒绝，允许由数据库重建。所有锁采用固定顺序与短事务，RPC 和 CLI 执行放在事务外。

## 12. 配置、容量与成本预算

### 12.1 起步配置

以下为工程预算，不是已验证吞吐：

| 组件 | 初始资源 | 说明 |
|---|---|---|
| Gateway＋调度模块 | 2 × 4 vCPU / 8 GiB | 多副本，滚动升级；目标验证 200+ 流式连接 |
| Redis | 托管高可用，2 vCPU / 4 GiB 起 | 缓存、排队通知、限流 |
| PostgreSQL | 4 vCPU / 16 GiB，100 GiB SSD 起 | 按日志、结果和保留期限调整存储 |
| Worker 节点 | 2 × 16 vCPU / 64 GiB | 初始各 16 执行槽位、20 驻留 worker |
| Workspace | 本地 SSD＋独立容量限制 | 大结果与需要保留的工件进入对象存储 |
| 监控 | 接入已有 metrics、日志和 tracing | 没有既有平台时独立预算 |

网关可运行于已支持的 Linux 环境；worker 的 OS 由 CLI 和隔离验收结果决定。不要在未核实支持时采购特定 OS 的大量节点。云成本还包含数据库/Redis 高可用副本、盘、网络和监控；此处没有供应商报价。

### 12.2 实测后的扩容公式

设每节点 CPU 为 `V`、内存为 `M`，扣除系统和 Supervisor 基线后可分配内存为 `M_available`。活跃 worker 的完整进程树内存 P95 为 `m_active`，空闲 worker 为 `m_idle`，活跃任务 CPU P95 为 `c_active`。

```text
N_active × m_active + N_idle × m_idle <= M_available
N_active × c_active <= V × target_cpu_utilization
N_active <= 实测通过的单节点执行上限
N_active <= 账号与上游允许的可用并发
```

峰值、长上下文和工具并行任务需额外压力测试，不能只凭 P95 平均组合采购。初始 CPU 目标水位设 65%，内存目标水位设 75%，作为调整和报警起点。

条件化预算示例：

- 假设实测活跃进程树 P95 为 1.5 GiB、CPU P95 为 0.3 核。
- 假设 32 vCPU / 128 GiB 节点在长任务与工具场景下，通过每节点 50 路验收。
- 每节点预留 8 个空闲 worker，假设空闲进程树 P95 为 0.5 GiB。
- 50 路活跃加 8 路空闲约占 79 GiB；CPU 约 15 核，仍需验证峰值与共享开销。
- 4 节点提供 200 槽位，加 1 节点容量余量，预算为 5 × 32 vCPU / 128 GiB。

上述数值均为假设。N+1 预留的是容量，不表示丢失节点上的 agent 会话可以无损恢复。若实测每节点只能稳定 25 路，则运行 200 路需 8 个工作节点，再单独计算故障余量。

### 12.3 上游吞吐和额度

按稳定状态 Little 定律，平均执行并发 `C`、平均任务耗时 `T` 秒，对应完成速率约 `60 × C / T` 个任务/分钟。`C=200、T=30` 时约为 400 个任务/分钟。

这不是 400 个模型请求的承诺：一个 agent 任务可能有多轮思考和工具调用。若采用正式 API，需按实际模型调用数、输入 token、输出及相应项目限额单独预算 [S7]。若采用 Antigravity CLI，使用其实际可提供的额度与 usage 进行核算，不把 API TPM 公式直接套到订阅配额。

## 13. 计量、账单与可观测性

用量账单必须标记来源：`provider_reported`、`cli_reported` 或 `estimated`。ACP 当前版本未暴露可靠 usage 时，不伪造精确 token/credit 账单；选择已声明的估算计费或暂停相应套餐。

headless streaming result 的 usage/duration 是会话累计计数 [S2]。按会话、进程 generation 和计量来源记录基线，逐轮取差值；重启、计数回退或缺失字段时标记不连续。不能把 headless 的计量语义未经验证直接套到 ACP。

先预留用户预算，任务终态幂等结算；失败、取消、UNKNOWN_OUTCOME 也可能已经消耗上游资源，保留待核对账目。对外 token 数与上游计费单位分别保存，避免混用。

最少监控：

- Gateway：在线连接、接纳/拒绝、SSE 缓冲和断线重连。
- 调度：队列长度/等待、各层占用、驻留上限、超时和不公平等待。
- Worker：全进程树 CPU/内存、启动耗时、活跃/空闲、崩溃和取消回收时间。
- 账号：可用性、额度、限流和认证状态；日志不含 token。
- 体验：排队、启动、首个 agent 内容事件、完成耗时分别统计 P50/P95/P99。
- 一致性：过期租约、重复投递、被 fencing 拒绝的更新、UNKNOWN_OUTCOME、未结算账目。

日志只包含 tenant/user 的受控标识、task、conversation、worker generation 和 trace ID。原始 prompt、文件内容、凭证及完整工具输出默认不进入普通日志。

## 14. 安全、部署与升级回退

每个运行环境只取得当前所需凭证；节点与 secret 管理之间设置最小权限。密钥不出现在命令行、配置样例、镜像、Git、trace 或崩溃日志。用户工作目录、输出、缓存和临时文件设置容量及保留期限。

公网用户不能访问 Supervisor、数据库、Redis、CLI 管理端口或默认监听的内部服务。节点间 mTLS，校验服务身份与 task 归属。内部 URL、metadata 服务和宿主机 socket 不向不可信工具开放。

升级步骤：

1. 下载固定平台/版本的官方 CLI，校验来源和 SHA；不自动使用滚动 latest 替换现有进程。
2. 在无生产账号或获授权测试账号环境完成能力与契约测试。
3. 新节点运行新版本，先接少量新会话；已有会话继续使用原版本。
4. 持续观察协议错误、隔离、取消、计量与资源指标，通过后扩大。
5. 回退时停止新版本接单，保留旧版本容量；已有任务先 drain 或按明确策略取消。

同一会话不做未经验证的 CLI 跨版本恢复。网关/适配器保留前一兼容版本；数据库采用可兼容的增量迁移，破坏性字段删除单独安排。回退不会撤销已经发生的上游调用或工具副作用。

## 15. 分阶段交付与验收

| 阶段 | 交付 | 放量条件 |
|---|---|---|
| P0：单 worker 纵向验证 | 固定 OS/CLI、ACP 驱动、认证、创建会话、事件、取消、完整进程树监控 | 获授权账号完成实际闭环；记录能力与资源 |
| P1：多人试点 | 原生任务 API、用户隔离、粘性会话、限额、公平队列、幂等、账单 | 16→32 并发验证；无跨用户数据访问 |
| P2：分布式执行池 | 多节点、租约/fencing、故障状态、drain、恢复策略 | 64→100 并发；故障注入与资源水位通过 |
| P3：200+ 容量验收 | 足够账号授权容量、执行节点、观测和运维流程 | 分层测试及真实上游验收全部通过 |
| P4：可选兼容层 | 已声明范围的 Chat Completions 映射 | 内容、工具、流式、错误、用量逐项契约测试 |

压测分两类，报告分别列出：

- 模拟 ACP/受控假上游：验证 200–500 连接、队列、背压、事件与故障处理，不消耗正式模型额度。
- 获授权真实 CLI：验证认证、上下文、工具、取消、资源和上游容量。模拟通过不计作真实 200 并发通过。

真实上游按 1→8→16→32→64→100→200 逐级推进；每级覆盖短文本、长上下文、工具任务和长时间占槽。建议目标并发下连续运行至少 60 分钟，另做 4 小时混合负载观察内存增长；具体时间按获准额度安排并记录。

验收至少包含：

| 类别 | 必须记录或达到的结果 |
|---|---|
| 容量口径 | 200 个 RUNNING 任务与 200 个在线连接分别证明；队列不能冒充执行 |
| 隔离 | 跨用户读取/取消、路径逃逸、会话串线和凭证泄露测试均被阻止 |
| 一致性 | 重复请求/消息只形成一个 task；已执行任务不因重领自动再次调用 CLI |
| 故障 | 杀网关、杀 worker、断 Redis/DB、租约过期后状态正确，无未控制重复执行 |
| 取消 | 已确认停止才结为 CANCELLED；子进程无泄漏，结果不明有明确标识 |
| 流式 | 慢客户端不会导致无限缓冲；缓存缺口可识别，断线不触发重复生成 |
| 账单 | 终态重复通知不重复结算；累计 usage、重启和未知结果有正确处理 |
| 资源 | 实测 CPU、内存峰值与增长率；满足约定水位，提交每节点槽位依据 |
| 体验 | 分别报告排队、冷启动、首内容事件与完成耗时，不混成一个平均数 |

建议服务指标在 P0 实测后确定。网关自身故障率、排队期限和资源水位可先设目标；真实模型首内容延迟与完成时间应按模型、任务类型、上下游分段报告。未取得真实数据前，不对外承诺“200 路均在固定秒数内出字”。

## 16. 开发拆分与完成定义

开发可按以下接口并行，集成顺序以 P0 纵向闭环优先：

1. 网关：原生路由、鉴权、幂等、状态查询、SSE、取消。
2. 调度与状态：数据库迁移、outbox、公平队列、原子认领、预算、租约。
3. 执行节点：Supervisor RPC、OS 隔离、ACP driver、资源采集与回收。
4. 运营：账号资格与额度管理、节点 drain、告警、审计和账单核对。
5. 验证：假 ACP、真实版本契约、隔离/故障注入、分级容量报告。

本次完成定义是技术方案、配置示例和文档核验落库。工程完成定义是通过对应阶段的真实验收；二者分别记录。本次不创建账号、不运行官方客户端、不部署、不修改线上 Subway。

## 17. 依据与追溯

官方资料核对日期：2026-11-27。文档可能滚动变化，生产应保存固定版本的能力验证记录。

| 标识 | 来源 | 支撑范围 |
|---|---|---|
| S1 | `https://antigravity.google/docs/cli/acp` | `agy acp`、stdin/stdout JSON-RPC、认证和工作目录 |
| S2 | `https://antigravity.google/docs/cli/headless` | 常驻输入、连续对话、累计 usage/duration |
| S3 | `https://antigravity.google/docs/plans` | agent 工作量、账号/团队额度与授权方案 |
| S4 | `https://agentclientprotocol.com/protocol/v1/session-setup` | 独立会话、加载/恢复的能力协商 |
| S5 | `https://agentclientprotocol.com/protocol/v1/prompt-turn` | prompt 生命周期、更新、权限和取消 |
| S6 | `https://antigravity.google/docs/install/` | CLI 复用凭证、系统 keyring、API Key 与 ADC 认证路径 |
| S7 | `https://ai.google.dev/gemini-api/docs/rate-limits` | 正式 API 按项目的限额，RPM/输入 TPM 等口径 |
| S8 | `https://nginx.org/en/docs/http/ngx_http_proxy_module.html` | 代理缓冲、读取超时和请求重试 |
| S9 | `https://antigravity.google/docs/getting-started?tab=cli` | 官方 CLI 安装和环境准备；生产 OS 仍需本地验证 |
| L1 | [CLI 可行性静态证据](cli-gateway-feasibility-evidence.json) | C3 版本/SHA、ACP/headless 符号、未执行状态 |
| L2 | [开销核对记录](cli-gateway-cost-evidence.json) | 尚无资源与性能实测、计量约束 |

硬件、阈值、路由、数据库表和调度策略是本方案的工程设计；官方资料没有承诺本文配置能够运行 200 个任务。
