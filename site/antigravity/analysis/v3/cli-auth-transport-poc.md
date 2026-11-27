# AuthProvider + UpstreamTransport 本地链路验证

日期：2026-11-27。接续 [C3 完整静态链路](cli-auth-transport-chain.md) 与 [精简方案](cli-auth-transport-slim.md)。本轮把两个模块做成独立 Go 原型，并在本机假上游运行。目标样本仍为 C3 `Antigravity-CLI-1.5.18-windows-x64.exe`，原文件 SHA-256 为 `a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d`。

已验证自有实现能够完成：凭证读取 → 过期判断 → 单账号刷新合并 → refresh token 轮换写回 → 同账号代理发生成请求 → SSE 逐事件读取 → 取消上游连接。所有凭证、项目、签名和响应均为测试数据；未执行官方客户端。本轮证据属于本地原型的行为观测，不能升级为官方 CLI 的运行证据。

## 模块与链路

```mermaid
sequenceDiagram
    participant C as 测试调用者
    participant T as UpstreamTransport
    participant A as AuthProvider
    participant S as 内存 CAS Store
    participant P as 账号专属本地代理
    participant U as 本地假上游
    C->>T: Generate(ctx, accountRef, input)
    T->>A: 获取凭证
    A->>S: Load(accountRef)
    opt 过期或首次 401
        A->>P: refresh_token 请求
        P->>U: POST /token
        U-->>A: access token + 轮换 refresh token
        A->>S: CompareAndSwap(revision, next)
    end
    A-->>T: 已保存的有效凭证
    T->>P: 相同账号的生成请求
    P->>U: POST streamGenerateContent?alt=sse
    U-->>C: SSE，按需读取
    C->>T: 取消 context 或关闭 Stream
    T->>U: 取消 HTTP 请求
```

| 文件 | 已实现的职责 |
|---|---|
| [auth.go](auth-transport-poc/auth.go) | 按账号读取凭证、合并刷新、等待可取消、处理轮换、CAS 写回；失效或存储失败即停止生成 |
| [transport.go](auth-transport-poc/transport.go) | 包装测试 JSON、注入请求级凭证、HTTP 发送、401 有限重试、错误分类、SSE、关闭与取消 |
| [chain_test.go](auth-transport-poc/chain_test.go) | 本地 token/生成服务器、每账号独立 HTTP 正向代理、内存存储、故障场景 |
| [go.mod](auth-transport-poc/go.mod) | 独立模块，仅用 Go 标准库，不修改项目根模块 |

`AuthProvider` 的刷新门限是同一 provider 实例内的每账号串行门，不是跨副本锁。账号配置固定携带自己的 `http.Client`，刷新和生成共用该 client；不在请求期间改环境代理。生成 body 与 request ID 在一次 401 重试中保持原样。返回流由调用者拉取，没有无界事件队列；每行上限 256 KiB，每事件上限 1 MiB。

测试入口只接受带显式端口的 loopback IP，不跟随重定向。UA 固定为原型自己的 `artex-auth-transport-poc/1`。这些约束用于限定实验，后续真实适配需要单独设计。

## 已观察到的行为

13 个顶层测试及 7 个子测试通过；命令、完整 stdout/stderr、退出状态、观察日志和文件哈希见 [验证记录](cli-auth-transport-poc-results.json)。

| 场景 | 观察结果 |
|---|---|
| 两账号，各 16 个调用同时开始 | 32 次生成成功；A/B 各刷新一次；两次轮换写回；代理共收到 34 次请求，账号、项目、出口逐条匹配 |
| 重建 provider 后读取同一内存 store | 过期凭证再次刷新，保存的 refresh token 被重新加载，revision 增至 2；没有测试进程重启或磁盘恢复 |
| 首次 401 / 持续 401 | 最多两次生成、一次刷新；成功重试的 body 与 request ID 不变；持续失败返回最终 401 |
| 16 个迟到的旧 token 拒绝结果 | 使用已经刷新的凭证，没有额外刷新 |
| 403 `TOS_VIOLATION` | 一次生成、零刷新，返回分类错误 |
| `invalid_grant`、存储失败、CAS 冲突 | 返回凭证错误，均未发出生成请求 |
| 某账号刷新被阻塞 | 该账号等待者可超时；另一账号仍可完成刷新 |
| 取消正在刷新的请求 | 不保存取消的刷新结果，下一次刷新能重新取得账号门 |
| 取消已收到首个事件的流 | 读者收到取消错误，假上游实际收到 context 取消 |
| 半个 SSE 事件断流 | 返回 `unexpected EOF`，没有重放 |
| SSE 分块 | 心跳、CRLF、多行 data、event/id、跨写入 UTF-8 和 `[DONE]` 均按测试预期处理；结束后重复读取仍为 EOF |
| 超大 SSE 事件 / 307 重定向 | 超过事件上限即停止；重定向目标收到零请求 |
| 工具签名与 usage | 32 次请求中的合成签名原样保留；合成 usage 字段可读，没有证明官方多轮签名映射或用量去重 |

`gofmt` 检查与 `go vet` 通过。当前机器为 Go 1.20.6/windows-amd64，CGO 关闭；`go test -race` 因要求 CGO 而未能执行。普通并发测试通过不能证明没有数据竞争。

## 结论与边界

两个模块足以承载这次本地 HTTP 链路；不必为这个原型启动每账号 CLI agent 进程。Subway 仍负责账号调度、会话归属、计费与外部协议转换，transport 应独占上游重试决策。

这是一份自有 Go 实现，不是从 EXE 中抽出的官方可链接包。前轮关于官方 Go ABI、对象初始化、具体 provider 检查和 SDK harness 进程的限制继续成立。

投入真实适配前仍需完成：

1. **官方 codec 与多轮语义**：本轮 JSON 是测试协议；未验证官方字段条件、continuation、thoughtSignature 的 ID 关联、usage 去重及真实请求等价性。
2. **真实授权与持久化**：未实现登录/PKCE、scope 校验或数据库加密存储。内存 CAS 验证的是接口顺序；没有证明断电恢复或远端已轮换、落盘失败后的恢复。
3. **多副本与出口**：没有跨进程刷新租约、故障账号冷却或全局配额调度。代理只测试 HTTP 正向转发，未测试 HTTPS CONNECT、TLS、证书与真实出口。
4. **容量**：32 调用只验证并发正确性，没有测量 RSS、CPU、真实延迟或 200+ 活跃流容量；不能据此给生产配置。
5. **实际接入**：当前仓库没有完整 Subway 后端，没有修改生产代码、使用真实账号或执行官方 A/B。后续先补静态 codec/continuation 契约，再做获授权环境中的兼容性测试。

## 复现与证据

从仓库任意目录运行 Node 脚本；脚本自行定位模块，以子进程环境启用 module 模式并关闭模块下载，不修改用户全局 Go 配置：

```powershell
node H:/orca/rea/site/antigravity/analysis/v3/verify-cli-auth-transport-poc.mjs
```

运行会执行原型测试、格式检查、vet、尝试 race，并保存字面输出；会重新读取 C3 和历史报告，检查哈希，再在临时副本执行已有回滚脚本。结果追加到 [原核验台账](cli-gateway-200-plus-verification.json) 的 `supplements`，详细记录在本轮 JSON；不执行 C3，不下载依赖。

原四角色继续为：

- MODIFIED_FILE：`H:\orca\rea\site\antigravity\analysis\macos\transaction\MODIFIED_FILE.md`
- DIFF_FILE：`H:\orca\rea\site\antigravity\analysis\macos\transaction\DIFF_FILE.patch`
- VERIFICATION：`H:\orca\rea\site\antigravity\analysis\macos\VERIFICATION.txt`
- ROLLBACK：`H:\orca\rea\site\antigravity\analysis\macos\transaction\ROLLBACK.sh`

历史报告探针的预期与本轮观察均为 BASELINE `2.32.0 / cl 1020486441 / v1`、MODIFIED `2.35.2 / cl 1029311855 / v3`、ROLLBACK 恢复 BASELINE，三者退出状态均为 0。这里只验证原报告回滚，不代表认证与生成回滚。
