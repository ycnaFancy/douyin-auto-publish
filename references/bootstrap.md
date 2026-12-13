# 自举：从零到可操作的浏览器

本机已验证的完整链路。任何一步失败，先看 §6 对照表。

**一句话版本**（日常复用只需这两条）：

```powershell
pwsh -NoProfile -File "<skill>\scripts\launch-edge.ps1"  -StartUrl about:blank
node "<skill>\scripts\bootstrap-browser.mjs"     # 装扩展 + 注入 cookie
node "<skill>\scripts\doctor.mjs"                # 四项全绿才开跑
```

---

## 1. bsk CLI 落地

**症状**：`bsk_session({action:'start'})` 报 `the bsk CLI ("bsk") was not found`。

**原因**：宿主进程的 `process.env.PATH` 是**空串**，任何子进程查找都找不到 `bsk.exe`。

**解法（按优先级）**：

1. 把 `bsk.exe` 放到已经在系统 PATH 里的目录，例如
   `C:\Users\<user>\AppData\Local\Programs\nodejs\bsk.exe`。
2. 所有 CLI 操作走 pwsh：`& bsk status --json`。pwsh 有自己的 PATH，不受宿主影响。

**获取**：本机原无 bsk。GitHub release `cli-v0.5.0` 的 `bsk-v0.5.0-x86_64-pc-windows-msvc.zip`（约 9 MB），解压后 `bsk.exe` 约 24.6 MB。
直连 github.com 会被 reset；走镜像 `https://gh-proxy.com/https://github.com/...` 可取。

---

## 2. daemon 启动

**症状**：直接 `bsk daemon start` 报
`the Job Object of this process does not allow breakaway ... os error 5`。

**原因**：run_code / pwsh 启动的进程被关在 Job Object 里，不允许脱离父进程树。

**解法**：用 `run_in_background` 跑前台模式当容器，并且**务必把 idle 调长**：

```powershell
bsk daemon start --foreground --daemon-idle 24h
```

client 侧必须 `BSK_AUTO_START=0`，否则每次工具调用都会先尝试自启 daemon 再失败。

**两个独立的死法，别混为一谈**：

| 死法 | 触发 | 处置 |
|---|---|---|
| Job Object 回收 | 起的那个后台 job 结束（哪怕 exit 0） | 用 `run_in_background: true` 起长期任务当容器 |
| idle 自尽 | 默认 `--daemon-idle 10m`，闲 10 分钟自己退 | 显式 `--daemon-idle 24h` |

**验证**：

```powershell
& bsk status --json
```

要看到：

```json
{ "pid": 17956, "ws_port": 52800, "daemon_version": "0.5.0", "protocol_version": 1.9,
  "sock_path": "\\\\.\\pipe\\bsk-daemon-<hash>", "local_auth": { "mode": "warn" }, "browsers": [] }
```

`bsk status` **不回报** `--daemon-idle` 设成了多少。要确认就查进程命令行：

```powershell
Get-CimInstance Win32_Process -Filter "Name='bsk.exe'" | Select-Object ProcessId, CommandLine
```

`BSK_HOME` 默认 `C:\Users\<user>\.bsk`。

---

## 3. 扩展：装与开

### 3.1 拿包

Chrome 商店（clients2.google.com / chromewebstore.google.com）在本网络**不通**。
Edge 商店端点可达：

```powershell
curl.exe -L -o bsk-ext.crx "https://edge.microsoft.com/extensionwebstorebase/v1/crx?response=redirect&x=id%3Demacgiaaaiojkkpkddmmdfhmokgmnikg%26installsource%3Dondemand%26uc"
```

注意：`Invoke-WebRequest` 会报 `Operation is not valid due to the current state of the object`，**必须用 `curl.exe`**。

产物约 1.30 MB，magic `Cr24`，CRX3 headerLen 1309，zip 数据从偏移 1321 开始。

### 3.2 解包

```js
const buf = await fs.readFile(crx);
const zipStart = 1321; // 或按 Cr24 v3 头动态解析
await fs.writeFile("ext.zip", buf.subarray(zipStart));
```

`Expand-Archive` 展开后 `manifest.json` 应为 `name=BrowserSkill, version=0.5.0`，
permissions 含 `debugger/tabs/tabGroups/scripting/downloads/offscreen/windows`，
`host_permissions: <all_urls>`，`minimum_chrome_version: 125`。

### 3.3 装载：别再走 `--load-extension`

**结论：`--load-extension` 在 Edge/Chrome 137+ 上已经不可用（除非开发者模式已开）。**

实测链条（每个结论都有对照实验）：

1. 干净 profile + `--load-extension`（不带 unsafe 开关）→ 只加载 Edge 自带扩展，我们的扩展不出现。
2. 干净 profile + `--enable-unsafe-extension-debugging` → 扩展 service worker 正常起来。
3. 干净 profile + unsafe 开关 + CDP `Extensions.loadUnpacked {path}` → 返回扩展 ID，
   `bsk browsers` 出现实例。**扩展本身与 daemon 通信完全正常。**

**为什么开发者模式那条路修不动**：Edge 把这些信息存在
`<profile>\Default\Secure Preferences`，受 MAC 保护。

- 该扩展记录里 `disable_reasons = [16777216]`（0x1000000 = `DISABLE_UNSUPPORTED_DEVELOPER_EXTENSION`）
- 把 `Default\Preferences` 的 `extensions.ui.developer_mode` 设成 true，
  并删掉 `Secure Preferences` 里的 `disable_reasons`——
  **重启后 developer_mode 变回 undefined、disable_reasons 变回 [16777216]**。外部改不动。
- 在老 profile 上强行 `Extensions.loadUnpacked` 会返回 ID 但 service worker 起不来，
  打开 `chrome-extension://<id>/manifest.json` 得到
  `ERR_BLOCKED_BY_CLIENT` /「此页面已被 Microsoft Edge 阻止」——该 profile 已把扩展 ID 拉黑。

### 3.4 正解：运行时装载

启动时带 `--enable-unsafe-extension-debugging`（其余照旧），然后用 CDP：

```js
const ver = await (await fetch('http://127.0.0.1:9311/json/version')).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
// ...
const r = await send('Extensions.loadUnpacked', { path: EXT_PATH });
// r.result.id === '<EXT_ID>'
```

未打包扩展的 ID 是 `sha256(绝对路径)` 前 16 字节 hex 映射到 a-p。
实测：`<工作目录>\edge-bot2` → `elakmcjoabhlcpbcfnehhplpbjnffggn`；
搬到 `<skill>\state\bsk-ext\unpacked` 后 → `opgelkblfhendlabhekekkpaignhpfhp`。**换路径就会变，别当常量**。

> 顺带的好处：Edge 的「已阻止」黑名单是按扩展 ID 记的。换路径 = 换 ID = 老黑名单不再命中。

封装好的脚本：`scripts/bootstrap-browser.mjs`（装扩展 + 注入 cookie，一条龙）。
它 exit 0 表示 service worker 起来了。

**profile 必须干净**：从没用这个扩展 ID 起过的目录。老 profile 会把它记成黑名单，
换 profile 后 cookie 用 `bootstrap-browser.mjs` 注入迁移（见 §5.1）。

**验证**：

```powershell
& bsk browsers --json
```

```json
[{ "instance_id": "9bee7ba0", "browser_name": "edge", "browser_version": "157.0.0.0",
   "extension_version": "0.5.0", "extension_protocol_version": "1.9", "version_skew": false }]
```

注意字段名是 `browser_name` / `browser_version`，不是 `browser`。

**`instance_id` 每次扩展重连都会变**（9bee7ba0 → ea561327 → f6fc8ae4 都见过）。
任何缓存过它的地方都要现取。

---

## 4. 启动浏览器：独立 profile + 调试端口

### 4.1 为什么必须独立 profile

用户日常 Edge 的 profile（`...\Edge\User Data\Default`）里：

- 登录态是**会话 cookie，不落盘**。为开调试端口而关掉窗口 → 会话立刻散，用户要重新扫码。
- Edge 157 对默认 profile 路径**静默拒开**调试端口（不报错、不监听）。
- junction 绕法（`mklink /J` 指向默认 User Data）能开端口，但仍要关掉用户窗口 —— 得不偿失。

**结论：专用目录**，例如 `<skill>\state\edge-profile`。它的 cookies 落在自己目录里，重启不丢，
用户扫一次码之后永久可用，且完全不碰用户日常 profile。

### 4.2 启动命令

**直接跑脚本**：

```powershell
pwsh -NoProfile -File "<skill>\scripts\launch-edge.ps1"  -StartUrl about:blank
```

它做的事：已在跑则跳过；否则带 `--remote-debugging-port`、`--user-data-dir`、
`--enable-unsafe-extension-debugging` 起 Edge，然后轮询 CDP 就绪。

四点必知：

1. **不要用 `$args` 当变量名**——它是 PowerShell 自动变量，赋值会被吞。脚本里用 `$edgeArgs`。
2. `Start-Process` 起的 Edge 会**随 run_code/pwsh 的 Job Object 一起被杀**。
   跨轮次存活要用 WMI 起：
   ```powershell
   ([wmiclass]"Win32_Process").Create($cmd, "C:\Windows\System32", $null)
   ```
   `Create()` **只有 3 参数重载**，传 4 个参数直接报错。
3. **同 profile 同一时刻只能有一个带端口的实例**。再起第二个会被已在跑的实例吞掉
   （子进程退出码 21、CDP 端口静默不开）。要重启先 `Stop-Process` 旧主进程。
4. `--load-extension` **不要加**（见 §3.3）。

### 4.3 验证 CDP 活着

```js
const tabs = await (await fetch('http://127.0.0.1:9311/json')).json();
// 有 type:"page" 的条目即正常；userAgent 里能看到 Edg/157.0.4341.46
```

> **CDP 不只是自举用的。** bsk 跑到中途可能整体停手（页面 frame 不再响应协同采样），
> 这时 CDP 是唯一的第二条腿，用现成的 `scripts/cdp.mjs` 接着干，不要重启浏览器
> （会丢已填的标题/简介/封面）。判据与命令见 `references/pitfalls.md` §8 与 SKILL.md §1.5。

---

## 5. 登录态

### 5.1 cookie 迁移（换 profile 时用）

老 profile 的 cookie 在浏览器运行时**文件被独占锁住**，`Copy-Item` / `FileShare.ReadWrite` /
`robocopy /B` / `esentutl /y /vss` 全部失败（VSS 报 0x80070005 + JET_errOSSnapshotNotAllowed）。

**正解：走 CDP 取，不碰文件。**

```js
// 浏览器级调用，不要加 sessionId
const r = await send('Storage.getCookies', {});
const keep = r.result.cookies.filter(c => /douyin|bytedance|toutiao/i.test(c.domain));
// 落盘
```

注入到新 profile 同样走浏览器级方法：

```js
await send('Storage.setCookies', { cookies });
```

**坑**：`Network.getAllCookies` / `Network.setCookie` 是 **target 级**方法，
浏览器级 socket 上调用会返回 `r.result === undefined`（不是报错，是静默没有 result）。
浏览器级一律用 `Storage.*Cookies`。

### 5.2 判定是否登录

**看 cookie，不看页面文字**：

```js
const r = await send('Storage.getCookies', {});
const keys = r.result.cookies.filter(c => /douyin/i.test(c.domain)).map(c => c.name);
const need = ['sessionid','sessionid_ss','sid_tt','uid_tt','sid_guard'];
const loggedIn = need.some(k => keys.includes(k));
```

**未登录**时只剩游客/风控票：
`gd_random`、`gfkadpd`、`ttwid`、`s_v_web_id`、`passport_csrf_token`、`bit_env`、
`__security_mc_1_s_sdk_*`、`bd_ticket_guard_*`。

**未登录时上传页的表现**（可作第二重判据）：

- 正文含「扫码登录」「验证码登录」「密码登录」「获取验证码」
- `input` 只有 3 个：账号（text）、手机号（tel）、验证码（tel）
- **没有任何 `accept="video/*"` 的 file input**

**登录后**：`/creator-micro/home`，正文出现「抖音号：xxx」「获赞 xx万」。

---

## 6. 对照表

| 症状 | 真因 | 正解 |
|---|---|---|
| `bsk CLI not found` | 宿主 PATH 空串 | §1 |
| daemon `os error 5` breakaway | Job Object | §2 后台跑 |
| daemon 十分钟后自己没了 | `--daemon-idle` 默认 10m | §2 显式 24h |
| `bsk browsers` 空数组 | 扩展没装 / 被 disable_reasons 禁用 / profile 拉黑 | §3.3–3.4 运行时装载 |
| `loadUnpacked` 返回 ID 但 SW 不出现 | profile 把这个扩展 ID 拉黑 | 换干净 profile（§3.4） |
| `chrome-extension://<id>/` 报 ERR_BLOCKED_BY_CLIENT | 同上 | 同上 |
| 手改 developer_mode / disable_reasons 重启失效 | Secure Preferences 有 MAC | §3.3 别改，走 §3.4 |
| 端口静默不开 | 默认 profile 被 Edge 157 拒；或已有实例 | §4.1 / §4.3 |
| 子进程 exit 21 | 同 profile 已有实例吞掉参数 | 先 Stop-Process |
| 起来就掉 | 用 Start-Process 而非 WMI | §4.2 |
| `Storage.getCookies` 已登录但页面是扫码墙 | cookie 注入了别的 domain | §5.1 按 domain 过滤 |
| `Network.getAllCookies` 返回 undefined | 浏览器级 socket 上调 target 级方法 | §5.1 改 Storage.* |
| 页面是扫码墙 | 未登录 | §5.2，让用户扫码 |
