# Antigravity 最新版变化分析 · 第三轮

核验日期：2026-11-26。对照基线为项目第二轮的 Windows/macOS Hub **2.32.1**，本轮静态样本为 Windows x64、macOS arm64 Hub **2.35.2**，以及 Windows x64 `agy` **1.5.18**。官方客户端均未执行。

**结论：Hub 的生成链路发生了 codec/HTTP transport 拆分，但已对照的核心请求消息没有改变。兼容性上应特别关注 thinkingLevel 的枚举序列化条件、requestId 的会话 ID 归一化，以及 quota project 头的条件扩大。只更新版本和 CL 无法覆盖这些差异。**

机器规格：[antigravity-hub-profiles.json](antigravity-hub-profiles.json)。完整证据：[evidence-catalog.json](evidence-catalog.json)；指令窗口：[evidence-excerpts.log](evidence-excerpts.log)。下文 `[ID]` 对应 catalog 条目，所有偏移都是十进制、零起始的文件字节偏移，不是虚拟地址。E2 为沿静态指令确认的实现，E3 为包内源码/描述符/精确字节，E4 为明确受限的跨平台推断，E5 为未解决的运行时状态；本轮无 E1 抓包。

## 1. 最新版本与样本身份

| 产品/样本 | 旧基线 | 本轮确认 | build 目录号 | 产品 CL |
|---|---|---|---|---|
| Windows Hub，W3 | 2.32.1 / 1021296516 | **2.35.2** | 4585983447007232 | **1029311855** |
| macOS Hub，M3 | 2.32.1 / 1021296516 | **2.35.2** | 4585983447007232 | **1029311855** |
| Windows `agy`，C3 | 1.5.9 | **1.5.18** | 6386224290725888 | **1030252320** |
| IDE | 首轮样本 2.7.0 | 官网列出 **2.8.0**，11 月 19 日 | 本轮未取二进制 | 未分析 |

Hub 官方 changelog 将 2.35.2 标为 **2026-11-25**；11 月 26 日取得的四个平台 channel 均为该版。CLI manifest 已返回 1.5.18，但下载页/changelog 仍列 1.5.16，不能把网页日期套给 1.5.18。两条发布渠道分别记录在 [update-sources.json](update-sources.json) 和 [changelog-summary.json](changelog-summary.json)。这里的“最新”指这些官方稳定分发源在本次采样时返回的版本，不涵盖内部/预览渠道。

官方下载源：

```text
https://antigravity.google/download
https://antigravity.google/docs/changelog
https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-x64-win.yml
https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-win.yml
https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-arm64-mac.yml
https://antigravity-hub-auto-updater-974169037036.us-central1.run.app/manifest/latest-x64-mac.yml
```

manifest 请求使用 `x-app-version: 2.32.1`。W3、M3、C3 下载后均验证了各自 manifest 的 SHA-512，再计算 SHA-256；样本 URL、字节数和哈希见 [samples.json](samples.json)。未下载 Windows arm64 / macOS x64 安装包，四 channel 同版不等于已分析四个平台。

| 样本 | 安装包 SHA-256 | 原生 language_server / CLI SHA-256 |
|---|---|---|
| W3 | `1c66f68fa45e9ebc55aec5479617a9eeaa305ba8b16a1bee8327b8bad9d10258` | `fcdf7454007c6edc8162e601628c28cc1e6f575be849f329bb864c41ba6e6b02` |
| M3 | `748ce2894e6a2651724606a1b917e9d695a037935f2fac666939abf7fd8c5a8d` | `8b11ecde9d089ebbe4511871e75bd046e04f33865c27b617e29a3c237a2bd575` |
| C3 | `a3c1da45993afff85849d15c0c0bdfef1eed8d048489f9c03f046ec3f8d3221d` | 同左，独立原生可执行文件 |

## 2. UA、版本与 CL

新版 Hub 的核心 UA：

```text
antigravity/hub/2.35.2 (aidev_client; os_type=windows; arch=amd64; cl=1029311855)
antigravity/hub/2.35.2 (aidev_client; os_type=darwin; arch=arm64; cl=1029311855)
```

格式沿用第二轮；变化是版本与 CL。认证方式、purpose、host_path 等附加 comment 仍依赖运行时上下文，上面不是声称抓获的完整 HTTP UA。[UA-W3：函数偏移 45292672；UA-M3：37727152，E2]

CL 从 `build.ClientInfo` 中首个 `strconv.Atoi` 的实际输入定位，避免把相邻库的 CL 误认为产品 CL。M3 的 Go string header 位于 **194751888**，数据位于 **66482584**；W3 分别为 **203074096 / 74794656**。两平台产品 CL 相同，提供了新的同版跨平台证据。[CL-M3、CL-W3，E2]

历史三元组：

| app_version | build_dir_id | cl | 证据 |
|---|---|---|---|
| 2.32.0 | 6141816156848128 | 1020486441 | 第一轮 macOS |
| 2.32.1 | 6001966350991360 | 1021296516 | 第二轮 Windows/macOS |
| 2.35.2 | 4585983447007232 | 1029311855 | 本轮 Windows/macOS |

**没有证据支持从版本字符串或 build 目录号算出 CL。** 自动发现版本可读 manifest；确定 CL 仍应读取对应、经过哈希固定的原生二进制。C3 的 1030252320 属于 CLI，不能代替 Hub CL。

## 3. 生成链路：拆分实现，保留已确认的 CCPA 入口

旧版 `codeassistclient.BuildGenerateContentRequest / computeRequestID / marshalCCPARequest` 等职责迁移至：

```text
codeassistclient.CodeAssistClient.GenerateStream
  -> model_api/codecs/ccpa/ccpa.BuildRequest
  -> codeassistclient.openStreamGenerateContent
  -> codeassistclient.openCCPAContinuationStream
  -> model_api/transports/ccpahttp.Transport.Stream
  -> ccpahttp.MarshalRequest / newPostRequest
```

这不是只看符号名：M3 的 `GenerateStream` 在 **37704244** 直接调用 `ccpa.BuildRequest`，在 **37704400** 调用 dispatch；continuation 分支实际绑定新 HTTP transport。[GENERATE、BUILD、DISPATCH、CONTINUATION、HTTP-BRIDGE，E2；调用边见 generation-callers.json]

该 CCPA 流式分支继续使用 `POST /v1internal:streamGenerateContent?alt=sse`、`application/json`、protojson 的 lowerCamelCase。新版 `Transport.Unary` 同时确认支持 `generateContent`，但不能据此断言普通聊天已经切到非流式，也不能将 descriptor 注册的 `streamGenerateChat` 当成主调用路径。[HTTP-STREAM：30919008，action 指令 30919572；HTTP-UNARY：30920576，action 指令 30920980，E2]

个人 AICode/gateway、business 等分支仍存在；`USE_AICODE`/feature 状态/冷却条件保留。profile 限定为 personal CCPA 分支，没有把它扩大为每个账号、每次请求的唯一线路。[AICODE-FLOW：37713568，E2/E5]

### 3.1 thinkingLevel 改变整个请求的枚举编码条件

| 行为 | Hub 2.32.1 | Hub 2.35.2 |
|---|---|---|
| 触发 `UseEnumNumbers` 的条件 | thinkingLevel 是 5 或 6 | **thinkingLevel > 4**，有符号比较 |
| 默认字段名 | lowerCamelCase | lowerCamelCase |
| 影响范围 | 此次 protojson marshal 中的枚举字段 | 同左，不局限于 thinkingLevel 一个字段 |

M3 `MarshalRequest` 在 **30909764 / 30909772** 检查 5、6，又在 **30909780** 比较 4，`b.le` 跳过；其余大于 4 的值在 **30909792** 启用该选项。旧实现位于 M1 **35542000**，只接受 5、6。[MARSHAL，E2；旧证据见第二轮 catalog]

经 Go 运行时类型的真实指针逐层确认，字段为：

```text
GenerateContentRequest.Request                    +40
  -> inner.GenerateContentRequest.GenerationConfig +168
  -> GenerationConfig.ThinkingConfig               +272
  -> ThinkingConfig.ThinkingLevel                   +24
```

类型定义偏移分别为 **153266008、154365328、154582256、152882224**，详见 [serialization-types.json](serialization-types.json)。这一步排除了同名 proto 类型的其他版本。[WIRE-TYPE-0..3，E3]

因此新 thinking level 场景可能让 `enabledCreditTypes` 等枚举一起变为数字。不要把 `GOOGLE_ONE_AI` 总写成字符串或总写成数字；该字段本身仍由 `EnableAiCredits` 决定是否携带。[BUILD：开关 30862048、枚举值 1 写入 30862080、字段写入 30862120，E2]

### 3.2 requestId 新增会话路径归一化

新增 `ccpa.normalizeConversationID`：扫描最后一个 `/`，用 `uuid.Parse` 检查其后缀。有效 UUID 后缀取代完整输入；无分隔符或解析失败时保留原输入。[NORMALIZE-ID：30856928；扫描 30856984、解析 30857052、返回后缀 30857076，E2]

例如，`workspace/<UUID>` 在后缀有效时归一为 `<UUID>`。requestId 保留斜杠分段形式：

```text
<REQUEST_TYPE>/<NORMALIZED_CONVERSATION_ID>/<TIMESTAMP_MS>/<USER_PROMPT_ID>/<REASON_ENUM>
<REQUEST_TYPE>/<TIMESTAMP_MS>/<USER_PROMPT_ID>/<REASON_ENUM>
<REQUEST_TYPE>/<UUID_V4>  （无 user prompt ID）
```

新 `ComputeRequestID` 起点 **30856304**，**30856364** 调用归一化。它不支持将 Subway 的 `agent-<uuid>` 直接视为同样的构造。[REQUEST-ID，E2]

外层 `userPromptId` 在参与 requestId 计算后，仍被 dispatch 清空；新 transport clone/stamp 也排除该字段。不要因为 schema 中存在它而始终发送。`requestType` 来自上层调用方，本轮不声称它只有 `agent`/`web_search` 两值。[DISPATCH：37708520 / 37708548；STAMP：30909904，E2]

## 4. schema 与 metadata：请求稳定，响应新增字段

M3 和 W3 的五个 raw descriptor 逐个 SHA-256 相同。与 M1 对照，以下八个消息的归一化定义没有变化：`Credits`、`GenerateContentRequest`、`FetchAvailableModelsRequest`、`OnboardUserRequest`、`LoadCodeAssistRequest`、`ClientMetadata`、`GenerateChatRequest`、`InternalAtomicAgenticChatRequest`。这是所选消息的比较，不代表内嵌的所有 proto 都没变。[SCHEMA-M3-*、SCHEMA-W3-*，E3；完整差异见 schema-diff.json]

已定位的响应新增项：

| 位置 | 新增定义 | 对解析方的影响 |
|---|---|---|
| `FetchAvailableModelsResponse` | `groupedModels`、`ModelVariantList`、`SupportedThinkingLevel` | 可表达模型分组、显示名、thinking 选项/默认后缀 |
| `GenerateContentResponse.Metadata.SafetySignals` | `introspectionScores` 及分类器/分数子消息 | 接收方应容忍并按需保留新响应字段 |
| `cloudcode.proto` | raw descriptor 哈希改变，但规范化消息/枚举/service 定义相同 | 本轮不将元数据字节差异判成 wire 结构变化 |

load/onboard 的实际构造仍然是：

```json
{"metadata":{"ideType":"ANTIGRAVITY"}}
```

可另有 project/tier 等调用参数，但该 metadata 构造中未设置 `ideVersion`、`ideName`、`platform`；`pluginType` 为零值，默认序列化时省略。M3 load 的 enum 9 / plugin 零值写入位于 **37847120 / 37847124**，onboard 位于 **37851048 / 37851052**。W3 相应构造也单独核对。[LOAD-M3、ONBOARD-M3、LOAD-W3、ONBOARD-W3，E2]

`WINDOWS_AMD64=5` 和 macOS 对应平台仍是 schema 枚举定义，不能将它们误当成这些 metadata 已发送的值。`fetchAvailableModels` 转到新 transport，所选请求定义仍支持 project/requestId/entitlement/location；schema 支持不等于每个字段都会填写。

## 5. 请求头与端点：quota context 的适用范围扩大

新版 `CodeAssistClient.setHeaders` 保留旧 `/v1alpha/remote:` 路径分支，并新增 `isAICodeRequestURL` 条件，可进入 `maybeOverrideQuotaProject`。旧版仅有前一个路径分支。[HEADERS：37729408；新 predicate 调用 **37730200**、quota override **37730240**，E2；旧函数 M1 35572000]

这只证明特定请求上下文的 quota project 覆盖扩大，**不等于每个 CCPA 请求都应加 `X-Goog-User-Project`**。另有 auth provider 自身的账号/host/project gate。`isAICodeRequestURL` 还检查非 AICode Google host，并读取 `AICODE_ENDPOINT_URL` / `JETSKI_SERVICE_ENDPOINT_URL` 等配置，不能仅以字符串含有 aicode 决定。[HEADERS-PROVIDER：37623200；AICODE-URL：37730288，E2]

其它已对照部分：

| 项目 | 本轮结果 |
|---|---|
| `X-Goog-Api-Client: gl-node/22.21.1` | 新 native 中无该常量，沿用的 Go CCPA 公共构造不设置它；仍不应作为 Hub 固定头 |
| `X-Goog-Request-Reason` | 条件性上下文，未发现应始终发送的依据 |
| Content-Type / Authorization | JSON 请求头；OAuth2 transport 的 Bearer 授权 |
| Endpoint | bootstrap daily；个人/business/GCP ToS 与自定义配置分别选路 |
| prod 优先 / 5 分钟 fallback | 仍未发现可据以复刻的官方统一策略 |
| 完整头序、自动 transport 头 | 静态分析不能给出最终线上全集，仍为 E5 |

端点判断函数 `AntigravityHubAuthProvider.UpdateEndpointURL` 位于 **37624448**，保留 `CLOUD_CODE_URL`/dev/custom guards；prod/daily 的关键分支见 **37624788 / 37624828**。[ENDPOINT，E2]

“无 gl-node 字符串”本身只是一项阴性证据，结论同时限定在已追踪的公共构造路径，未声称所有动态 header override 都已排除。

## 6. OAuth 与 prompt/signature

包内 `dist/remote/signInUrls.js` 从 5684 字节增至 12234 字节，但 **`LS_GOOGLE_SCOPES` 与 `SIGN_IN_CLIENTS` 配置块逐字节相同**。个人 client_id 仍为 `1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com`，六 scope 包含 `aicode`；PKCE S256、offline、consent、动态 loopback `/auth/callback` 保留。[OAUTH-SOURCE-M3/W3、OAUTH-CONFIG：41958992、OAUTH-URL：41917120，E2/E3；source-diff.json]

新增的是远程插件/MCP 登录中转辅助与校验：state/consent 处理、loopback 地址分类、参数冲突与本地网络相关检查。不能将文件体积增加解释成个人 OAuth client 或 scope 已轮换。`lsDefaults.js` 另把未提供 CSRF token 时的 `--csrf_token` 参数改为条件传入，Hub subclient/version 启动参数保留。[LAUNCH-M3/W3，E3]

三条嵌入 client_secret 候选的 SHA-256 inventory 与第二轮相同；不发布明文，也不据此建立每个 client_id 与 secret 的映射。没有 token 的有效性、撤销状态或重新授权实测结论。

第二轮的 **1133 字节** identity 模板在 W3/M3/C3 均原样存在。M3 偏移 **59500955**，SHA-256：

```text
bd8957e589c97f9fa5d5fe3077b01c49b0329f0987bd58cf73bab123ea0a199b
```

这证明该模板未被替换，不证明所有模型/实验/调用都会用同一最终 systemInstruction。[IDENTITY，E3/E5]

thought signature 的工具调用关联路径迁入新 codec，`processToolCalls` / `ConvertResponse` 仍处理签名；运行时类型保留 `ChatToolCall.Id/ThoughtSignature/ThinkingSignature` 和 `ChatMessagePrompt.Signature/ThinkingSignature`。前者类型偏移 **153523456**，后者 **154406608**；字段分别见 serialization-types.json。[THOUGHT-SEND：30866880、THOUGHT-RECEIVE：30878224、SIGNATURE-TYPE-*，E2/E3]

没有执行工具往返，故不声称新版本所有模型的签名回传行为已运行验证。

## 7. 对 Subway 对照的实际影响

仍以需求中 f314f5d7 的源码摘录为基线；本轮没有重新查询线上配置、账号或 Subway 源码。

| Subway 摘录中的实现 | 本轮静态结论 |
|---|---|
| `antigravity/hub/2.23.0 windows/amd64`，无 CL | 与新版核心格式/值不符；新版版本与 CL 必须成对固定 |
| `agent-<uuid>` requestId | 与已确认的斜杠分段格式不同；新增会话 UUID 后缀归一化 |
| 将 JSON enum 当成固定字符串 | 新版在 thinkingLevel >4 时对整个请求启用数字枚举 |
| onboard 带 `PLATFORM_UNSPECIFIED`、`pluginType:GEMINI` | 常规 Hub 构造只设置 `ideType`；零值省略 |
| load 带 ideVersion/ideName | 本轮构造仍未设置这两项 |
| 固定 Node API client 头、daily Host | 没有 Hub Go 公共路径依据；Host 由所选 URL 决定 |
| prod 优先 | 官方按账号/配置分支选择，不能无条件一刀切 |
| 五 scope，缺 `aicode` | 个人 Hub 配置仍是六 scope；本轮未授权/刷新真实账号 |
| 所有生成都强塞 identity | 模板未变，但最终注入仍受上层条件控制 |

新 profile 同时提供 Windows/macOS 规格，并明确 `ready_as_unconditional_constants:false`。其中 null、`<PORT>` 等项是条件/运行时槽位，不能原样发送。Windows 的 UA、CL、metadata 和五份 descriptor 独立核对；详细生成指令分析在 M3，跨平台推广部分按 E4 标明。

agy 1.5.18 中存在相同新 codec/transport 符号，但其 CL、产品身份独立。本轮没有把 Hub profile 复制成 CLI profile，也没有证据支持直接把 geminicli 的 UA 改成 agy 就能完成协议迁移。

## 8. 产品层面的更新

以下为官方 changelog 的摘要，区别于前文二进制证据：

| 日期 | Hub 版本 | 可见变化 |
|---|---|---|
| 2026-11-16 | 2.32.2 | 侧问支持多轮与只读工具，修复诊断日志截断 |
| 2026-11-17 | 2.33.0 | SSH 远程 Linux、GitHub PR 集成及企业协作扩展 |
| 2026-11-20 | 2.34.0 | Gemini 4 Neon、MCP Apps，企业/ADC 编排支持 |
| 2026-11-23 | 2.35.0 | 默认无限本地会话历史、会话管理 API、HTML 产物搜索 |
| 2026-11-24 | 2.35.1 | 重启恢复活跃会话、插件面板、诊断上传调整 |
| 2026-11-25 | 2.35.2 | 运行中的对话可以切换模型 |

日期来自本次取得的官方条目；旧轮的 manifest 返回值是当时的独立观测，不能用今天的 changelog 覆盖。来源页哈希、条目字节偏移与摘要在 changelog-summary.json / update-sources.json。

## 9. 验证边界与交付

本轮执行的是安装包哈希验证、静态解包、Go 类型/指令/descriptor 分析和报告事务验证；没有执行官方客户端、没有登录自有/他人账号、没有发起模型生成请求。不能从这些结果推断 TOS 403 的服务端原因或宣称改常量能恢复账号。

原第二轮实际 macOS 报告保持原字节，新增本文件保存第三轮结果。沿用 macOS transaction 的四个角色：修改副本为本文件的精确副本，patch 可从第一轮完整基线重建它，ROLLBACK.sh 恢复同目录的 pristine baseline。BASELINE/MODIFIED/ROLLBACK probe 仅解析报告中的版本/CL，分别应读到 **2.32.0/1020486441 → 2.35.2/1029311855 → 2.32.0/1020486441**；实际 stdout、exit status 与哈希见 [verification-results.json](verification-results.json)。这些结果不是客户端网络行为测试。

安装包、解出的二进制、ASAR 全文和批量反汇编均保持 Git 忽略；可发布的报告、JSON、脚本与精选指令单独检查 UTF-8、secret 明文与本地链接。
