# Antigravity 第三轮：2.32.1 → 2.35.2

核验日期：2026-11-26。入口为 [变化分析](antigravity-2.35.2-changes.md)、[Windows/macOS profile](antigravity-hub-profiles.json)、[样本来源和哈希](samples.json)、[证据 catalog](evidence-catalog.json)、[验证结果](verification-results.json)。

后续补充：[官方 Hub 与 Subway 的代理比较](proxy-comparison.md)，附原生代理函数、包内 SSH/Electron 代理作用范围及 Subway 侧未核实项。

本轮静态取得 Windows x64 / macOS arm64 Hub 2.35.2 与 Windows x64 agy 1.5.18；所有官方客户端均未执行。基线继续使用第二轮的原始样本与记录，现有第二轮 macOS 实际报告未改写。

主要差异是生成请求构造拆到 CCPA codec/HTTP transport、thinkingLevel >4 的数字枚举条件、requestId 的 UUID 后缀归一化，以及 quota context header 条件扩大。选定的八个核心请求/元数据消息未变，响应新增模型分组与安全评分定义。profile 是带条件的静态规格，不能将 null 或 typed slot 当成请求常量。

可重复的本地核验：

```powershell
node site/antigravity/analysis/v3/validate-deliverables.mjs
node site/antigravity/analysis/v3/probe-report.mjs site/antigravity/analysis/v3/antigravity-2.35.2-changes.md --mode fingerprint
```

核验需要本地已下载样本；不需要执行客户端。分析脚本分别负责分片下载、native 索引、描述符比较、类型指针解析和证据/profile 生成。`fetch-latest.mjs` 会访问变化的 latest channel，重跑前应另存本轮 manifest，避免覆盖历史观测；历史样本 URL/哈希以 provenance 和 samples.json 为准。

已有索引与反汇编时，类型链与最终规格的生成顺序：

```powershell
node site/antigravity/analysis/v3/runtime-types.mjs M3 'GenerationConfig|ThinkingConfig|GenerateContentRequest|ChatToolCall|ChatMessagePrompt'
node site/antigravity/analysis/v3/resolve-wire-types.mjs
node site/antigravity/analysis/v3/build-analysis.mjs
```

| 文件 | 用途 |
|---|---|
| update-sources.json / 四份 latest manifest | 四平台版本与构建分发源快照 |
| changelog-summary.json | 官方更新条目的摘要、日期、原页面偏移 |
| schema-diff.json | 对照 M1 的结构化消息/枚举/service 差异 |
| serialization-types.json | 真实类型指针链，排除同名 proto 类型混淆 |
| source-diff.json | launch/OAuth 包内源码差异与配置块相等检查 |
| native-refactor.json / generation-callers.json | 新模块符号及直接调用边 |
| evidence-excerpts.log | 经过筛选的静态指令窗口，无 secret 明文 |
| pre-analysis-state.json | 旧报告哈希及修改前实际 probe |
| verification-results.json | 四角色重开哈希、patch replay 和 rollback 实际结果 |

偏移为零起始文件字节偏移。E1–E5 沿用第二轮定义，见 catalog；Windows UA/CL/metadata 独立核验，详细生成分支指令在 M3，跨平台外推限制见 profile。批量索引、完整反汇编、下载页面全文、安装包和解包目录不纳入 Git。

四角色继续位于 `../macos/transaction/` 与 `../macos/VERIFICATION.txt`。保留第一轮完整报告为 `BASELINE_FILE.md`；第三轮 MODIFIED_FILE 是本轮新报告副本。回滚只对独立副本验证，保持已有 v2 报告原字节：

```sh
sh ROLLBACK.sh /absolute/path/to/REPORT_COPY.md
patch --binary --batch /absolute/path/to/REPORT_COPY.md DIFF_FILE.patch
```
