# CLI 认证与通信：完整链路核验

2026-11-27。接续 [精简方案](cli-auth-transport-slim.md)。本轮确认：官方 CLI 内确实存在认证、请求编码和 HTTP/SSE 的模块边界，适合指导 Subway 的轻量拆分；尚未发现可直接把这几个模块当库加载的现成入口。

已完成的是静态调用与接口分派核验，没有启动官方客户端，没有账号授权、刷新或生成实测。不能据此称为“官方 bridge 已跑通”，也不能给出 200 路并发容量。

## 样本、方法与证据

固定分析对象为已有 **C3：agy 1.5.18 / Windows amd64**，不重新解释成 Hub 或 IDE。样本为 `Antigravity-CLI-1.5.18-windows-x64.exe`，245,461,240 字节，SHA-256：

```text
a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d
```

沿用 E1 抓包、E2 指令/分支、E3 源码/类型/常量、E4 推论、E5 未解决。本轮没有 E1。下面 FILE 均为零起始十进制文件字节偏移；CALL 是调用指令位置，不是函数入口。函数完整包名、区间哈希及边在 [调用图 JSON](cli-auth-transport-chain.json)。

自有工具读取并反汇编样本，选取 278 个函数；逐条重新计算 **3,447 条直接 CALL 的相对地址**，并核对函数原始字节 SHA。保留 341 处间接调用，未把它们全部猜成已解析目标。Go interface/itab、闭包引用及关键操作数另见 [接口核验 JSON](cli-auth-transport-interface-evidence.json)。这些数量属于本次选取范围，不代表全程序覆盖率。

## 已还原的调用链

```mermaid
flowchart TD
    LOGIN[交互登录：state + PKCE S256] --> EXCHANGE[OAuth Config.Exchange]
    STORE[已有凭证 / CLI token storage] --> SOURCE[savingTokenSource / oauth2.TokenSource]
    EXCHANGE --> SOURCE
    SOURCE --> APPLY[ServerBackend.applyAuthResult]
    APPLY --> AUTH[CLIAuthProvider]
    AUTH --> CLIENT[GetHTTPClient：oauthTransport]
    CLIENT --> TOKEN[请求时取 Token；过期走 refresh]
    TOKEN --> BEARER[克隆请求并设置 Authorization]
    INPUT[结构化模型输入] --> BUILD[ccpa.BuildRequest]
    BUILD --> OPEN[openStreamGenerateContentWithOptions]
    OPEN --> CONT[CCPA continuation stream]
    CONT --> HTTP[ccpaHTTPTransport / ccpahttp.Transport]
    AUTH --> HTTP
    HTTP --> JSON[protojson 编码 / URL / headers]
    JSON --> BEARER
    BEARER --> SEND[Go HTTP client / 代理与 TLS transport]
    SEND --> SSE[SSE scanner / JSON 解码]
    SSE --> RESUME[continuation 状态机]
    RESUME --> CONVERT[ccpa.ConvertResponse / usage 与模型输出]
```

图中 token source 的具体实现由认证方式决定，CCPA 是已追到的生成分支；ADC、gateway、Gemini API key、business、AICode 等分支仍在，不能把图扩展为所有账号的唯一实际线路。间接分派只在已确认的具体类型条件下成立。

## 1. 登录、持久化与刷新

| 环节 | C3 函数 FILE / 关键指令 | 已确认内容与边界 |
|---|---|---|
| 认证方式选择 | `ChainedAuth.Authenticate` 39594752 | 通过方法接口调用；选择结果依配置与已有状态，不能单靠方法名确定登录优先级，E2/E5 |
| 交互登录 | `oauthMethod.StartInteractive` 39598048；CALL 39598313 / 39598381 | 调用 `GenerateVerifier` 与 `S256ChallengeFromVerifier`，并生成 state、构造授权 URL，E2 |
| 授权码交换 | `completeOAuth.func1.1` 39623872；CALL 39624106 | 实际调用 `oauth2.Config.Exchange` 14610048，E2 |
| 已有凭证 | `keyringAuth.TryAuth` 39612608；`refreshAndSaveStoredToken` 39606720 | 有存储加载和恢复/刷新的路径；keyring/file 存储实现并存，实际选用需运行环境验证，E2/E5 |
| 保存包装层 | `savingTokenSource.Token` 39602528；间接 CALL 39602601 / 39602969 | 类型字段证明分别调用 base token source 与 saveFunc；持有 mutex 和 lastToken，E2/E3 |
| 应用认证结果 | `ServerBackend.applyAuthResult` 47562368；CALL 47563468 | 直接注入 `CLIAuthProvider.SetTokenSource`，同时设置项目、区域、tier、authMethod、WIF，并通知 token epoch 变化，E2 |
| 取得 token source | `CLIAuthProvider.GetTokenSource` 38752384 | provider 内部状态与锁是实际依赖；不是全局无状态函数，E2/E3 |
| 过期复用 | `oauth2.reuseTokenSource.Token` 14612224 | 包含过期判定、互斥和源调用；这能说明单实例缓存，不能外推多进程共享刷新锁，E2/E3 |
| refresh HTTP | `tokenRefresher.Token` 14611520；CALL 14611991 | 进入 `retrieveToken` 14615392 → `internal.RetrieveToken` 14595168 → `doTokenRoundTrip` 14595904，后者 CALL 14596281 到 `http.Client.do`，E2 |

`CLIAuthProvider` 是 240 字节结构体，包含 `baseHTTPClient@0`、`tokenSource@56`、`tokenStorage@136`、`authMethod@152`，以及 quota/region/tier 回调。`CodeAssistClient` 是 776 字节，另有模型/许可缓存、`authEpoch@624`、`credentialEpoch@632`。这解释了为什么“找到 token 函数后裸调用”仍不完整：必须建立 provider、存储、认证状态与失效通知的归属。

凭证保存和刷新请求的代理是否与生成请求完全一致，尚未在实际配置下验证。不能把“生成能走代理”当作“授权交换和刷新也走同一代理”的证据。本轮不读取任何用户凭证；嵌入的 client secret 和 RIP 字符串预览不进入输出。

## 2. 请求编码、认证注入、HTTP 与 SSE

| 环节 | 函数 FILE / CALL | 本轮结果 |
|---|---|---|
| 输入转 wire request | `GenerateStream` 38873216；CALL 38873632 | 直接进入 `ccpa.BuildRequest` 30421376，E2；不再只有“同名符号存在”的证据 |
| 选择生成路线 | CALL 38873880 → `openStreamGenerateContentWithOptions` 38877568 | 继续选择 CCPA/AICode 等条件路径，E2；当前账号实际选择仍 E5 |
| 建立 CCPA 流 | `openCCPAContinuationStream` 38880000；CALL 38880077 | 构造 `newCCPAHTTPTransport` 38874752，再装配 continuation，E2 |
| 建立传输模块 | CALL 38875221 → `ccpahttp.New` 30491648 | 装配 URL、HTTP client 和 headers 回调，E2/E3 |
| 发送分派 | `ccpaHTTPTransport.Stream` 38875392；CALL 38875623 | 直接调用 `ccpahttp.Transport.Stream` 30493184，E2 |
| JSON 编码 | `MarshalRequest` 30482240；CALL 30482432 | 实际调用 protobuf `protojson.MarshalOptions.marshal`，并非二进制 protobuf HTTP body；编码选项还有条件分支，E2 |
| URL | `Transport.endpointURL` 30501504 | 格式串 `%s/%s:%s`；空 base 的底层回退是 prod，provider 可覆盖；不能据此断言所有 CLI 请求优先 prod，E2/E3 |
| 流 action / query | `Transport.Stream` 30493184 | 使用 `streamGenerateContent` 与 `alt=sse`；常量 FILE 75676321 / 74164866 / 74164869，E2/E3 |
| 构造 HTTP 请求 | `newPostRequest` 30502592；CALL 30502977 | `http.NewRequestWithContext`，之后设 headers；URL、headers 和认证分别有调用边，E2 |
| 获得授权 client | `clientForCall` 30504672 | 调用装配的 HTTP client 回调，下面给出具体分派证据，E2/E3 |
| 注入授权 | `oauthTransport.RoundTrip` 38737472；CALL 38737838 | 先从 source 取 token、克隆 request，再 `Token.SetAuthHeader`，最后调用 base RoundTripper；不是修改共享 headers，E2/E3 |
| 真正 HTTP 发送 | `sendStreamRequestWithIdleTimeout` 30484512；CALL 30485210 / 30485871 | 两条分支均直接进入 `net/http.Client.do`，E2 |
| SSE 解码 | `sseReceiver.Recv` 30489632 | Scanner → `parseSSEBlock` 30487328 → JSON/protojson 解码，E2；不能把任意 TCP chunk 当作完整 SSE event |
| 模型响应转换 | `ResponseStream.receiveLocked` 30418464；CALL 30418633 | 进入 `ccpa.ConvertResponse` 30445440；该函数还调用 usage 映射，E2 |

**回调分派已补证。** `newCCPAHTTPTransport` 分别引用 func1/func2/func3（FILE 39138624 / 39138464 / 39138240）。func1 从 AuthProvider itab 的 `+0x28` 取方法，func2 从 `+0x40` 取方法。解码 C3 的接口表后分别为 `GetEndpointURL`、`GetHTTPClient`；CLI 的具体表 FILE 205843920，目标函数 FILE 38756192 / 38755648。func3 直接 CALL 39138272 到 `CodeAssistClient.setHeaders` 38904256。

`CLIAuthProvider.GetHTTPClient` 引用 FILE 205310200 的 RoundTripper itab。解码其具体类型为 **`codeassistclient.oauthTransport`**，方法指向 FILE 38737472。这里不能误写成“CLI 直接使用标准 oauth2.Transport”；样本里有自定义包装。`RoundTrip` 还存在 HTTP **401（0x191）** 分支、token 失效/重取和 request/body 可重放相关检查；本轮不把它概括成任意错误都自动刷新重试，具体运行结果仍待验证。

代理/CA 链为 `CreateCloudCodeHTTPClient` 38897728 → `sharedCloudCodeTransport` 38896512 → `newCloudCodeTransport` 38895808。共享 transport 的构造涉及 `resolveProxyEnvState` 38894080 与 custom CA 状态。与 Subway 的差别仍见 [代理对照](proxy-comparison.md)；多账号代理要进入 client/连接池的隔离键，不能在并发过程中修改进程环境变量来切换出口。

**SSE 后面还有状态。** `continuation.NewStream` 30470208、`openNextContinuationLeg` 30472736、`tryContinueStream` 30474592、wire adapter 30464736 参与继续生成和 usage 处理。只搬 HTTP 发送而丢掉 continuation，会改变断流、尾事件及计量语义。工具调用、工具结果与 thought signature 在 codec 有独立处理函数（30433088 / 30434848 / 30434400）；本轮没有证明 Subway 多轮回传与官方逐字段等价，应原样保留已有签名并单独验收。

## 3. 能否直接复用官方实现

### 本地 token RPC 不是通用认证服务

发现 `Server.GetHubOAuthAccessToken`，FILE 59895840。静态证据显示它检查 loopback（CALL 59896289）、绑定 origin（CALL 59897425）及 feature 条件；还检查 provider 的**具体类型**。

FILE 59897702 引用的 itab 为 205843752，解码为 `AntigravityHubAuthProvider`；FILE 59897709 比较实际 provider，不匹配进入错误分支。CLI 的 `applyAuthResult` 使用 `CLIAuthProvider`，所以不能把这个 RPC 当成“CLI 已有即用的 token 导出接口”。其 WIF 分支还会调用 `MintAICodeAccessToken`。本轮没有启动监听服务，也没有调用该 RPC；不修改或绕过这些检查。

### EXE 含导出，但没有已验证的认证/生成库 ABI

C3 是 EXE，非 DLL；PE export 表有 **20 个名称**。其中 `goNewHttpRequest`、`goHttpRequestSend`、`goHttpRequestAbort` 看起来像通信入口，但实际 Go 实现属于 `net/webchannel/client/go/webchannel`，例如 `goHttpRequestSend.func1` FILE 50652640 调用 HTTP 并回调 `_Cfunc_UpdateHttpRequest`。

这证明它们是 WebChannel 相关的 C/Go 桥接路径；没有证明它们会构造 CCPA request、加载 CLI token source 或维护生成 continuation。不能把这些导出当作 Subway 可直接调用的认证与生成接口。完整导出表保存在调用图 JSON。

### 官方 SDK 的源码核对修正了先前假设

本次实际访问正确仓库 `google-antigravity/antigravity-sdk-python` 和 PyPI 包 `google-antigravity`，均 HTTP 200；2026-11-27 查询包元数据为 **0.1.24**。固定源码 commit 为：

```text
97c5c53d0741c601ea8c2401497cad3b5ee8dc98
```

这纠正了对旧名称 `google/antigravity-sdk-python`、`antigravity-sdk` 的 404 观察，不能由旧名称 404 推断“SDK 不存在”。也纠正“SDK 一定只封装 CLI ACP”的过宽说法：当前核对的源码是另一条 `localharness` 连接路径。

| 固定源码位置 | 观察 |
|---|---|
| `local_connection.py:830` | 发现/选择 localharness 二进制 |
| `local_connection.py:1634`、`:1657` | 启动 Go 子进程，通过 stdio 交换配置 |
| `local_connection.py:1671`、`:1678` | 长度前缀 protobuf 配置输入/输出 |
| `local_connection.py:1596`、`:1619` | 用输出的端口和每会话 API key 连接本地 WebSocket |
| `local_connection_config.py:193`、`:268` | LocalAgentConfig 与 Gemini API / Vertex endpoint 配置 |

这条公开源码路径仍是 agent harness，不是导出的 AuthProvider+HTTP 函数。它的 API key/ADC 模型配置也不能证明可复用个人 Antigravity OAuth 订阅。未安装 SDK、未运行 localharness；不把 SDK runtime 与 C3 二进制认作同一样本。原始源码只保存在仓库外临时目录，仓库内只保存路径、commit 和哈希，见 [来源记录](cli-auth-transport-sources.json)。

## 4. 对精简方案的实际结论

| 方案 | 本次验证结果 | 实施影响 |
|---|---|---|
| Subway 内抽离 auth + transport（包含 codec/SSE） | 模块边界有 E2/E3 证据；运行兼容未验证 | 最直接；保留现有账号调度、外部 API、计费，维护自有实现 |
| 直接 import/加载官方 CLI 的这几个 Go 包 | 没有取得对应 Go 源码包或公开 ABI；EXE 不能据符号表当现成库 | 尚无可交付入口；反汇编得到函数不等于可链接复用 |
| hook 官方进程的低层函数 | 已定位候选边界；Go ABI、对象/回调、GC、初始化和升级稳定性未验证 | 仍需运行官方进程，不能据此承诺消除进程开销 |
| 通过 ACP 复用 CLI | 已有 agent 级入口，见前轮方案 | 保留 backend/session/agent 生命周期，适合行为优先的桥接 |
| 通过公开 Python SDK | 源码显示 localharness 子进程和 WebSocket | 接口更方便，但未解决“只要 auth+transport”的成本目标 |
| 调 Hub token RPC 后自有发送 | 受具体 provider 与权限/来源检查约束 | 当前不能作为 CLI 通用桥；需验证获支持的认证入口 |

**建议的切点仍是 Subway 的两个内部模块**：`AuthProvider` 管凭证加载、授权范围、单账号刷新与失效；`UpstreamTransport` 同时拥有 codec、端点/headers、HTTP、SSE、取消和错误分类。多轮状态/账号归属/计费留在 Subway，但 continuation 与重复 usage 的边界必须明确，避免两层各自重试。

如果硬性要求“每个上游请求都由官方实现发出”，当前可交付路线仍是完整运行时桥接。hook 可以作为后续兼容性实验，本轮没有把它判定成可用生产接口。若目标主要是精简资源，按已还原的模块边界重构自有 Go 实现更直接；它属于自有协议实现。

## 5. 剩余运行时验收

静态链路已到实际 HTTP 和返回转换，以下五项仍为 E5，需要具备授权账号、官方运行环境及真实 Subway 源码后完成：

1. 登录/已有凭证加载 → access token 过期 → refresh → 持久化；核对 refresh 的代理与 token 轮换。
2. 相同输入的官方与自有实现对照：最终 URL、条件 headers、JSON、SSE 事件及 usage；不把样本 schema 等同于运行时赋值。
3. 401 的有限重试、403 分类、撤销/缺 scope、断流和 continuation；禁止未知结果下盲目重复请求。
4. 取消和慢消费者下的连接/响应体回收；模型输出、工具签名、多轮续接和用量去重。
5. 两个授权账号同时请求的凭证/项目/代理隔离，再从 1→16→32→64→200 路逐级压测。未实测前不填写容量数字。

这五项是后续验收条件，不是本轮已通过的测试。当前仓库没有完整 Subway 后端，本轮没有生产接入、账号操作或提交推送。

## 复现与历史事务

使用项目自有分析工具执行，不执行 C3：

```powershell
node site/antigravity/analysis/v3/runtime-types.mjs C3 '^\*?(ccpahttp\.[A-Za-z]+|codeassistclient\.(ccpaHTTPTransport|oauthTransport)|oauth2\.(reuseTokenSource|tokenRefresher)|auth\.savingTokenSource)$'
node site/antigravity/analysis/v3/trace-cli-auth-transport.mjs
node site/antigravity/analysis/v3/verify-cli-auth-transport.mjs
```

报告图、原始字节校验、源码哈希、命令 stdout/stderr/退出状态与原有四角色复核追加到 [核验台账](cli-gateway-200-plus-verification.json) 的 supplements，历史报告与原始样本保持原字节。

原有四角色仍是：

- MODIFIED_FILE：`H:\orca\rea\site\antigravity\analysis\macos\transaction\MODIFIED_FILE.md`
- DIFF_FILE：`H:\orca\rea\site\antigravity\analysis\macos\transaction\DIFF_FILE.patch`
- VERIFICATION：`H:\orca\rea\site\antigravity\analysis\macos\VERIFICATION.txt`
- ROLLBACK：`H:\orca\rea\site\antigravity\analysis\macos\transaction\ROLLBACK.sh`

报告解析探针对应 BASELINE `2.32.0 / cl 1020486441 / v1`、MODIFIED `2.35.2 / cl 1029311855 / v3`、ROLLBACK 回到 BASELINE；它们只验证历史报告状态，不验证官方认证与生成行为。
