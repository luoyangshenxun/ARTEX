# macOS (darwin/arm64) Antigravity 抓包 — 需求与操作文档

目的:在 macOS Apple Silicon 上,用与 Windows 相同的方法抓 agy CLI 和 Hub 的真实出站请求,确认 darwin/arm64 的指纹(`os_type=darwin; arch=arm64`)以及 cl 是否跨平台一致(预期一致,因为同一构建号)。你在 Mac 上执行采集,把结果 flows 发回,我完成分析并补进 profile / Subway。

前置:这台 Mac 需要能访问 Google(本身在海外,或已有可用代理)。若 Mac 在国内,需要一个能到达 Google 的住宅/ISP 出口(机房 IP 会被生成接口以 "User location is not supported" 拒绝——这是 Windows 侧已验证的坑)。

## 需要采集的东西
1. **agy 1.5.20 (darwin/arm64)**:UA、全部请求 header 顺序、loadCodeAssist metadata、streamGenerateContent 的 wrapper + labels.trajectory_source + generationConfig + systemInstruction、OAuth token 交换。
2. **Hub 2.36.0 (darwin/arm64)**:同上,对比 UA family 与 trajectory_source。
3. 重点确认:`os_type=darwin; arch=arm64`;cl 是否等于 Windows 的 agy=1031873201 / hub=1031268331(同构建号应相同)。

## 操作步骤

### 1. 装 mitmproxy 并生成/信任 CA
```bash
pip3 install mitmproxy            # 或 brew install mitmproxy
mitmdump --listen-port 8899 &     # 首次运行生成 CA 到 ~/.mitmproxy/
sleep 3; kill %1
# 把抓包用的 addon 放到 ~/agy-capture/capture_addon.py（内容见本仓库 v4，或我发给你）
```
agy 认 `AGY_CA_CERT` 环境变量,可直接指向 CA,**不必改系统钥匙串**:
```bash
export AGY_CA_CERT=~/.mitmproxy/mitmproxy-ca-cert.pem
```
Hub 应用(language_server)不认 AGY_CA_CERT,需要把 CA 加进钥匙串并信任:
```bash
sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.mitmproxy/mitmproxy-ca-cert.pem
```

### 2. 起 mitmproxy(按你的网络二选一)
- 若 Mac 直接能到 Google:
```bash
mitmdump -s ~/agy-capture/capture_addon.py --listen-port 8899 \
  --set capture_out=~/agy-capture/mac-flows.jsonl --set connection_strategy=lazy
```
- 若需住宅代理(host:port:user:pass,且只能海外访问):用本仓库 v4 的 `relay.py`(把里面的 CLASH/RESI 改成你的本机代理与住宅代理),再:
```bash
mitmdump -s ~/agy-capture/capture_addon.py \
  --mode upstream:http://127.0.0.1:7000 --upstream-auth <user>:<pass> \
  --listen-port 8899 --set capture_out=~/agy-capture/mac-flows.jsonl --set connection_strategy=lazy
```
先自测出口是住宅 IP:`curl -x http://<user>:<pass>@127.0.0.1:7000 https://ipinfo.io/json`(org 应为 ISP,不是机房)。

### 3. 装 agy 并抓 CLI
```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash   # -> ~/.local/bin 或 /usr/local/bin
export HTTPS_PROXY=http://127.0.0.1:8899 HTTP_PROXY=http://127.0.0.1:8899
export AGY_CA_CERT=~/.mitmproxy/mitmproxy-ca-cert.pem
agy acp --login          # 打开链接 -> 同意 -> 粘回授权码
agy -p "运行 echo mac-test 并告诉我输出"   # 触发生成 + 工具调用
```

### 4. 抓 Hub
从官方 dmg 安装 Antigravity 桌面应用(或用已装的),带代理启动(让 language_server 继承):
```bash
HTTPS_PROXY=http://127.0.0.1:8899 HTTP_PROXY=http://127.0.0.1:8899 \
  /Applications/Antigravity.app/Contents/MacOS/Antigravity
```
登录后在对话框发一条会用工具的消息(如 `运行 echo hub-mac 并告诉我输出`)。

### 5. 回传
把 `~/agy-capture/mac-flows.jsonl`(addon 已脱敏 Authorization/token/secret/code)发给我。我会提取 darwin/arm64 的 UA/cl/labels,比对 Windows 结果,补进 `cli-call-scheme.json`/`hub-call-scheme.json` 的 darwin 维度,并据此确认 Subway 的 `user_agent_platform=darwin_arm64` 是否逐字匹配。

## 我这边待你回传后完成的
- 核对 darwin UA 是否 = `antigravity/{cli|hub}/<ver> (aidev_client; os_type=darwin; arch=arm64; cl=...)`。
- 确认 cl 跨平台一致(若不一致,补 darwin 专属 cl 到 Subway 的 cl 表)。
- 若有差异,更新 Subway `user_agent_platform` 分支并加测试。

## 安全
- 不提交安装包/解包二进制;client_secret 只记 SHA-256(addon 已自动脱敏)。
- 抓包用一次性测试号,不要主力号。
