# Antigravity 与 Subway 的代理：比较范围与证据

日期：2026-11-26。官方侧为本地 M3 Hub 2.35.2 macOS arm64 样本，Subway 侧为用户提供的 f314f5d7 源码摘录。本次没有读取 Subway 现行代理 transport、查询线上账号或运行官方客户端。

**有区别：Subway 的 API 转发/协议转换与客户端的网络出站代理处于不同层；Subway 配置的账号出站代理还要再单独比较。**

| 层次 | Antigravity Hub | Subway |
|---|---|---|
| Google 请求的创建方 | 官方 `language_server` 构造请求 | 摘录中的 backend/client + request_transformer 构造请求 |
| API 接入与转换 | 官方 UI/agent 的内部调用进入生成客户端 | 接收调用方输入，重新包装为 Google 请求，含身份文本、模型与工具相关转换 |
| 网络出站代理 | 已确认 Go 客户端的 proxy callback / 环境代理处理 | 用户记录有账号代理配置，但当前没有 transport 实现可核对 |
| UA、metadata、requestId | 由官方当前分支构造 | 由 Subway 实现构造；两者具体差异见本轮主报告 |
| 代理作用范围 | 必须按 Go 生成客户端、Electron、SSH 等分别核对 | 必须核对生成、OAuth、refresh、load/onboard/models 等是否共用代理客户端 |

Subway 侧构造依据见 [源码摘录对照](../subway-fingerprint-diff.md)；官方生成分支及身份字段见 [第三轮报告](antigravity-2.35.2-changes.md)。这里没有将“账号上设置了 proxy”推断为“所有关联请求都走该出口”。

## 官方 Hub 已确认的网络代理实现

M3 静态指令证据：

| 函数 | 文件偏移 | 本次确认 |
|---|---:|---|
| `codeassistclient.cloudCodeProxyFunc.func1` | 37905408 | 先调用已有 callback；有 URL/错误则返回，否则调用 dynamicEnvProxy |
| `codeassistclient.dynamicEnvProxy` | 37722464 | 优先读取、去空白处理 `AGY_LLM_GATEWAY_PROXY_URL`；否则进入 Go httpproxy.FromEnvironment 分支 |
| `codeassistclient.resolveProxyEnvState` | 37722016 | 读取专用覆盖项及 HTTP(S)/ALL/NO_PROXY 大小写环境变量等状态 |
| `codeassistclient.hasConfiguredProxyEnv` | 37719424 | 检查 HTTP_PROXY/HTTPS_PROXY 及其小写项 |
| `codeassistclient.dialThroughProxy` | 37698336 | 存在专门的代理拨号实现；本次未穷举其所有协议分支 |

在 dynamicEnvProxy 中，专用覆盖项非空时构造 HTTP/HTTPS 共用代理并保留 NO_PROXY/no_proxy 条件；无覆盖时，偏移 **37722600** 调用包内 `httpproxy.FromEnvironment`。这证明官方生成客户端具备明确的网络代理处理，不能因为上轮报告聚焦 wire 而当成没有代理。

本次没有证明完整配置优先级、操作系统代理/PAC 如何注入 Go 进程、所有代理协议支持范围或 live 连接的实际出口。`resolveProxyEnvState` 读取 ALL_PROXY 不单独证明每条请求最终采用该值。

原生样本 SHA-256、函数区间 SHA-256、精确环境变量常量偏移及静态指令位置见 [proxy-comparison-evidence.json](proxy-comparison-evidence.json)。E2 为静态实现，E3 为包内源码/常量；没有运行时代理测试。

## SSH SOCKS 与 Electron 代理另有作用范围

包内 `dist/remote/transport.js` 的 `sshProxyConfig()` 明确设置：

```text
mode: fixed_servers
proxyRules: socks5://127.0.0.1:<SOCKS_PORT>
proxyBypassRules: <-loopback>
```

随后对所选 Electron session 调用 `setProxy()` 并 `closeAllConnections()`。用途是经 SSH `-D` 访问远端 language_server/sidecar；该模块的 fetch 还限制为 `http://127.0.0.1:<PORT>/` 目标。不能把它推断为整个 Hub 的全部 Google 请求都从 SSH 主机出站。

`dist/remote/connectionInputs.js` 则显式使用 Electron `net.fetch` 查远端服务制品版本，包内注释说明使用系统代理。这又是一个具体请求路径，不能外推到独立 Go 进程。原文件哈希、符号与字节位置均记录在本次证据 JSON。

Electron 的官方 session 文档定义代理按 session 配置；`setProxy`、连接关闭与 bypass 语义可参照：

```text
https://www.electronjs.org/docs/latest/api/session
https://www.electronjs.org/docs/latest/api/structures/proxy-config
https://www.electronjs.org/docs/latest/tutorial/proxies
```

## 对当前对照的含义

即使官方客户端和 Subway 使用同一个出站代理地址，Google 请求的内容仍由各自的应用构造；相同出口不能证明 UA/CL、OAuth 授权、metadata、请求 ID、工具签名或序列化相同。两层可以组合为：

```text
官方内部调用 -> language_server 构造 Google 请求 -> 网络代理 -> Google
外部 API 调用 -> Subway 转换并构造 Google 请求 -> 账号网络代理（若该请求已接入）-> Google
```

要比较“账号代理模式”本身，还缺 Subway 的实际代理构造与调用链，尤其是 OAuth/refresh 是否复用、NO_PROXY/直连回退、连接池复用，以及各 action 的代理选择规则。本次不把这些未知项写成已存在的差异，也不据此推断 TOS 403 原因。

原四角色位置继续使用，本次补充证据不替换它们。已重读报告 BASELINE/MODIFIED/ROLLBACK：分别为 **2.32.0/1020486441 → 2.35.2/1029311855 → 2.32.0/1020486441**，三个解析命令均退出 0；这只核验报告状态。四角色绝对路径与重开哈希也保存在本次证据 JSON。
