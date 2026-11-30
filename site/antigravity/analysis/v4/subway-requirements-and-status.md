# Antigravity 模仿改造 — 需求、决策与落地状态(v4)

来源:用户 2026-11-30 需求(Hub / CLI 两条路线)+ ARTEX v4 运行时抓包。本文件是需求与后续行为的存档。

## 决策
- 两套都做,账号级可选 `extra.antigravity_client = hub | cli`,全局默认 `gateway.antigravity.client = hub`。
- 会改变上游请求特征的开关默认保持现状,需在真实账号灰度验证后再开。
- Gemini 主力走官方 key/三方中转;Antigravity 两路线当消耗性备用,任何新身份先单号灰度。
- 遥测层网关补不了 = 已知不可闭合缺口,不投入。

## 运行时已确认的事实(抓包)
- 端点 daily、HTTP/1.1、header 顺序 `Host,User-Agent,Content-Length,Authorization,Content-Type,Accept-Encoding`、无 `X-Goog-*`/`gl-node`。
- OAuth:client `1071006060591-…`,secret sha256 `1d2f041093fd…`(= Subway 现配),scope 6+openid,PKCE S256,redirect `antigravity.google/oauth-callback`,token 存 Windows 凭据管理器。
- wrapper `{project(aicode-consumers), requestId(agent/<uuid>/<ms>/<uuid>/<step>), userAgent("antigravity"), requestType("agent"), model}`,无 userPromptId/enabledCreditTypes/subclientType。
- metadata(loadCodeAssist)仅 `ideType=ANTIGRAVITY`。
- 区分 CLI/Hub 的服务端字段 = `request.labels.trajectory_source`:CLI=`CORTEX_TRAJECTORY_SOURCE_CLI`,Hub=`CORTEX_TRAJECTORY_SOURCE_CASCADE_CLIENT`。
- UA:`antigravity/cli/1.5.20 (…; cl=1031873201; auth_method=consumer)` / `antigravity/hub/2.36.0 (…; cl=1031268331)`(无 auth_method)。CLI/Hub cl 两条独立版本线。
- identity `<identity>You are Antigravity … AI assistant … solve their task</identity>`(295B,CLI=Hub 一致),与 Subway 旧注入文案(Antigravity-Manager 的 coding/pair-programming)不符。
- thoughtSignature 往返真实字节(480/576/704/1024B),从不发占位符。
- 续写:6000 行输出仍单段完成,未触发 continuationToken/MAX_TOKENS → 续写罕见,保持防御性。

## Subway 已落地(分支 feat/antigravity-runtime-v4)
- cl 表加 `2.36.0=1031268331`;新增 CLI 版本/CL 线 `1.5.20=1031873201`。
- `ClientFamily`(hub/cli)+ `BuildUserAgentForClient`:cli 用 `antigravity/cli` 前缀 + `auth_method=consumer` + CLI cl 线;客户端族经 context 流转到出站 UA。
- `gateway.antigravity.client`(默认 hub)+ 账号 `extra.antigravity_client` 覆盖;`resolveAntigravityClient`。
- `gateway.antigravity.send_labels`(默认关):开启时注入 `request.labels`,`trajectory_source` 按族取值;cascade/trajectory 每请求生成 UUID;`model_enum` 不伪造(形状随模型,略)。
- identity 常量更正为真实抓包的 `<identity>` 块(只注入身份块,不注入 38KB 完整系统提示,避免覆盖被转发客户端的任务指令)。
- 均带单元测试:UA family、trajectory_source、resolve、labels、ForwardGemini 端到端 UA/labels。

## 先前已在 main 的相关工作(我更早的合入)
TOS 止损、signature_replay、request_id_format、identity_patch_mode、user_agent_auto_update、user_agent_platform(win/mac)。续写(continuation)未合入 main,留在旧分支。

## 待办
- **Mac 采集**:见 `mac-capture-requirements.md`,用户在 Mac 跑后回传,确认 darwin/arm64 UA/cl,必要时补 Subway darwin cl。
- **4× 计费**:`agy acp --agent` 的高倍计费对应哪个字段,需单独抓一次 `--agent`。
- **账号差异化(§3,优先级最高)**:一号一独立代理、UA 平台按号分布、JA3 按号区分(官方是 Go 握手,别套 Chrome;重点是别全池一致)、用量/并发控制。属运营+中等改码,未在本分支。
- send_labels / client=cli / 新 identity 需真实账号灰度验证后再默认开启。

## 抓包/分析存档
`cli-call-scheme.json`、`hub-call-scheme.json`、`cli-vs-hub-runtime.md`、`capture-methodology.md`、
`cli-systeminstruction.txt`、`hub-systeminstruction.txt`、脱敏 flows(cli/hub/in-use/longoutput)、
`capture-harness/`(relay.py、capture_addon.py、run-capture.sh、scan*.cjs)。
