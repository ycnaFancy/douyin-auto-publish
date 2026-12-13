---
name: douyin-auto-publish
description: 用 CDP（scripts/cdp.mjs，纯 node 内置模块）直驱真实 Edge，把本地视频自动上传到抖音创作者中心并填好标题、简介、4:3 横封面与 3:4 竖封面、合集与集号，默认停在发布按钮前由人确认，用户当轮说「发」时可点下去并核对发布结果。含独立 profile + 端口 9311 的自举链、一体化模板 scripts/template-publish.mjs（上传→填表→封面→合集→机检→停手，exit 3–19）、封面弹窗的合成 click / 真鼠标分工、封面成功的 dHash 像素指纹判据、Ace 编辑器简介的整段写入与 U+00A0 空行解法、孤儿遮罩清了会记住的僵死恢复、合集必做（CSS .semi-select-option.collection-option）与自动集号、发表前机检、以及发布后（审核期拿不到分享链接）的交付话术。当用户说「自动发布抖音」「把视频传到抖音」「上传视频到创作者中心」「发到抖音合集」时使用。
---

# 抖音创作者中心 · 自动上传与发布

**一句话**：这条路已经**从上传一路跑到发布**（2026-11-17 首次真发）——视频、标题、简介、4:3 横封面、3:4 竖封面、合集、集号、机检、发布按钮、发布后核对，全部由代码驱动；唯一需要人决定的只是那一下按不按。

**核心原则：默认干跑。** 除非用户在当轮明确说「发」「发布」「发出去」，**绝不点发布按钮**。它 `disabled=false`、随时可点、点了不可逆。把一切都填好、截图存证、然后把控制权交回去——这是本 skill 的默认交货形态。

> 
**核心原则二：一切动作走 `scripts/cdp.mjs`，不手搓 WebSocket。** 浏览器只有一个入口：端口 9311 的 CDP。
读页面、点按钮、注入文件、截图，全部有现成子命令（见 §8）。自己写一套 WebSocket 的代价是踩完
`Network.enable` 挂死、超时定时器不 unref 白等 20 秒、`Network.setCookie` 静默返回 undefined 这三个坑 ——
它们已经修在 cdp.mjs 里了。


**核心原则三：点完「完成」先读 URL。** 封面弹窗点「完成」后页面可能自跳提交，
第一件事是 `location.href`，确认仍含 `/content/post/video`；变成 `/content/manage` 就是已发布，立刻停手。

**核心原则三·五：封面成功的判据是 dHash 像素指纹，不是弹窗关闭、不是按钮状态、不是尺寸。**

三条被实测证伪的判据，别再写回去：

| 错误判据 | 为什么不行 |
|---|---|
| 弹窗 `[role=dialog]` 消失 | 弹窗僵死时它 0.8–40s 恒为 true；而封面其实已经提交成功 |
| 「完成」按钮点亮 | 弹窗一打开它就是 `disabled=false`，零信息量 |
| 槽位 `nw/nh` 尺寸比 + 画布像素 sd | 尺寸对不代表内容对：1080×1080 纯白图 `nw=1080` 直接过门 |

**唯一判据：把本地 png 与页面槽位里的 `img` 各缩到 32×32 算 dHash，汉明距离 <= 8 判同图。**
纯白图 hash 全 0，与任何真封面距离都在 900 以上。实测本地 cover-4x3.png 对槽位图距离 **3**，竖封面距离 **2**。

弹窗僵死（三按钮永久 disabled）时的逃生：对 `[class*=dy-creator-content-modal-mask]` 设 `display:none` + `pointerEvents:none`，
**不要 `remove()`** —— 摘了节点内核会记住弹窗开过，之后点封面块不再开新窗，只能整页重载。详见 `references/pitfalls.md` §12。

**核心原则三·六：页面必须 visible，否则真鼠标事件被整条丢弃——而且 CDP 一律返回成功、零报错。**

`document.hidden === true`（Edge 窗口不在前台时就是这种状态，即使没最小化）时，`Input.dispatchMouseEvent` 派发的
mousePressed/mouseReleased **全部被丢弃**，但每次调用都返回 success。表现是「点了没反应」，
和「React 只认真指针事件」「选择器不对」长得一模一样——2026-12-13 之前所有 `exit 9` 都被误判成后两者。

判据（连续跑）：`document.hidden` 必须是 `false`，`document.visibilityState` 必须是 `'visible'`。
修法（`connect()` 里已内建，见 `scripts/template-publish.mjs`）：

```js
await rawSend("Page.setWebLifecycleState", { state: "active" });        // 解「生命周期被冻」
await rawSend("Emulation.setFocusEmulationEnabled", { enabled: true }); // 解「焦点不在页面」
```

两条命令后仍 `hidden === true` 会打 `WARN 页面仍 hidden（窗口不在前台）`——
见到这条不要继续往下点，先把窗口弄到前台（`ShowWindow(h,9)` + `SetForegroundWindow(h)`，
用 `Get-Process msedge` 的 `MainWindowHandle`），否则封面那步必然静默失败。

自检法（怀疑通道哑了时）：页内 `document.addEventListener('click', e => log(e.isTrusted))`，
再发一次真鼠标。**收不到 = 事件没进页面**；收到但业务没反应 = 才是选择器/React 的问题。

**核心原则四：点击坐标让页面算，不要人眼量截图。** 截图是 1.5 倍设备像素，CDP 要的是页面 CSS 像素
（比值约 1.486），把截图坐标直接喂给 `click` 会稳定点空。一律先在 `eval` 里取
`r.x + r.width/2, r.y + r.height/2`，再 `cdp.mjs click`。同名字的按钮在不同 tab 位置不同
（横封面 x=1148 / 竖封面 x=1270，y 都是 705），**不复用坐标**。详见 `references/pitfalls.md` 抖音页面表。

**核心原则五：多行文本不走 `--value`，也不走 `execCommand`。** 简介有换行必须走
`.txt 文件 + CDP 键盘通道（逐行 `Input.insertText` + 回车三段）`（见 `references/flow.md` §3.1）——
经 pwsh → CLI 两层后换行会变成字面 `n`；而页面内 `execCommand('insertText')` 在 ace 编辑器上
会直接把多段合并成一段（实测 `nl=0`），两种都是肉眼很难当场发现、发出去才看到的错。


**核心原则六（硬性，无例外）：每次发布都先写一体化脚本，不许交互式一步步来。**
判据：**开工第一条动作就是写 `.tmp/publish.mjs`，不是跑 `cdp.mjs xxx` 单命令。**
同一条链两种跑法实测差 18 倍：一体化脚本 42 秒，手工交互 13 分钟（同一台机器、同一个 skill、抖音侧耗时都是 21 秒）。
慢的部分全在：每条命令冷启一个 node（1–3 秒）× 十几条、每步固定 sleep 2–5 秒 × 十几步、每步截图回读。
所以：
- **探测控件也要在脚本里一次探完**，不要一条命令探一个控件（本次光探封面 input 父链 + 合集 selector 就花了 4 分钟）。
- **等待用轮询不用 sleep**：`while` + 150–300ms 间隔 + 上限轮数，判据满足立刻走。
- **取证只在判据翻红时做**，绿了就往下写，不截图、不 readback。
- **不要以「这次只跑一遍」为由走交互式** —— 这正是不该有的判断。一次性活最该用脚本，因为人不用盯。
这一条不提供选项、不征询、不因为「流程不熟」而豁免；流程不熟就在脚本里边跑边探，把探到的几何写回脚本。
对照数据与命令链见 `references/pitfalls.md` §11。

### 抄这个文件，别从空文件开始写（2026-12-09 加）

原则六以前只说了「要写一体化脚本」，没给骨架。所以打开 `.tmp/publish.mjs` 时面对的是空白，
自然路径就变成「先跑一条命令看看页面长什么样」——**那不是准备，那就是违规的第一步**。

现在有现成的：**`scripts/template-publish.mjs`**（967 行 / 63560 B，`node --check` 已过；缺浏览器时打印 NO_BROWSER 并给启动命令）。
它把整条链写完了：上传 → 标题 → 简介 → 收话题浮层 → 横封面 → 竖封面 → 合集 → 机检 → 发布。

**真机实测（2026-12-09，Edge 157，端口 9311，草稿已在编辑页）**：从开跑到达发布按钮前 `exit=0`，全程 **5.9 秒**。
分段：标题 0.7s / 简介 3.1s（含话题浮层）/ 横封面 0.5s / 竖封面 1.4s / 合集 0.8s / 机检 0.1s。
第一次跑还多了上传 0.6s。机检之后如果 `PUBLISH=true`，平台服务端还要再花约 20 秒做封面检测。

**同草稿重跑的第二个数字**：连续在同一个草稿上重跑同两张封面，横竖两个「完成」按钮都会长时间 `disabled`
（实测各 26 秒）。模板的处理是：等满 80×300ms，再看缩略图——只要缩略图已经换上真图就继续，`exit` 仍是 0，全程 54.9 秒。
干净草稿上是 0.5s / 1.4s。所以 `DONE ready to publish` 的耗时在 6–55 秒之间都算正常，**看退出码，不看秒数**。

**2026-12-13 之后的实测（带步骤 0 备场，Edge 157 / 端口 9311 / 89s 横版宣传片）**：

| 起点 | 全程 | 其中备场 | 说明 |
|---|---|---|---|
| 上一轮遗留的脏编辑页 | **16.87s** | ~2.4s（开新页 + 关旧页 + 复核） | 备场自动换页，人不用管 |
| 干净上传页 | **12.28s** | ~0s（只读一次四项判据） | 最省 |

比起更早的「5.9 秒」，多出来的是**每次都要重新上传视频**（上传 0.6s）+ 封面检测的异步等待（机检轮询最多 24s，实测 2–4s 就出结论）。
**备场那 2.4 秒换来的是「永远不用人先开页」**，比省这 2 秒值钱得多。

```powershell
# 唯一正确的开头（复制 → 改 6 处 TODO（7 个常量）→ 跑）
Copy-Item "$env:USERPROFILE\.dsh\skills\douyin-auto-publish\scripts\template-publish.mjs" .\.tmp\publish.mjs
# 然后 edit .\.tmp\publish.mjs 的 6 行配置，再 node .\.tmp\publish.mjs
```

要改的只有这 7 个常量（6 处 TODO，C43/C34 算一处）：

| 常量 | 填什么 |
|---|---|
| `VIDEO` | 视频绝对路径 |
| `TITLE` | 标题字符串，或标题文本文件路径 |
| `DESC` | 简介多行文本文件路径（行数 = 换行数） |
| `C43` | 横封面 png 路径（4:3 / 1440×1080） |
| `C34` | 竖封面 png 路径，没有写 `null` |
| `COLLECT` | 合集名关键字，不要合集写 `null` |
| `PUBLISH` | 默认 `false`（停在发布按钮前）；用户说「发」才改 `true` |

不需要先探测页面。模板里每一处几何都是运行时算的（`getBoundingClientRect`），
选择器按语义挑（`input[placeholder*="作品标题"]`、`[contenteditable=true]`、`/^cover-[A-Za-z0-9]+$/`），
窗口挪了、缩放变了都不会失效。跑挂了看它打印的 `DONE blocked:xxx` 就知道哪步断的，改一处重跑。


**闸门（2026-12-09 加，因为光写这条没用）**：`scripts/cdp.mjs` 现在会数单步命令。
同一个端口在 45 分钟内跑满 3 条单步命令（且没有调用过 `cdp.mjs init`）→ **直接 exit 2 拒绝执行**，
并打印这一节的原文。所以正确形态变成：

```js
// .tmp/publish.mjs 第一行
execFileSync("node", [CDP, "init"]);   // 声明「我在一体化脚本里」，清零计数
// 之后所有单步命令都放行，探到的几何写回同一个文件继续跑
```

- 不计数：`init` / `gate` / `status` / `targets` / `kill` / `revive`（环境类恢复不算违规）。
- 看当前计数：`node scripts/cdp.mjs gate`（只读，会回 `steps` / `scriptMode` / `overrides`）。
- 逃生口：`CDP_GATE_OVERRIDE=1` 放行一次并计入 `overrides`（`state/gate.json`）。有记录，不是无痕。
- 为什么是 3 而不是 1：一条命令就得摸清页面是不可能的；但第 4 条一定是「我该写脚本了」。

> 这一节的判据和文档都到顶了还照样被违反（2026-12-09，16 个探针 14 分钟），所以改成在代码里拒绝。
> 原则六真正的含义不是「少敲命令」，是**没有任何一个动作只推进理解而不推进产物**。


---

## 0. 先看这里：什么时候不要用本 skill

- 用户只是要「生成文案 / 做封面 / 剪视频」→ 与本 skill 无关。
- 用户要在**手机上**发 → 本 skill 只覆盖 web 创作者中心。
- 用户没有可用的抖音登录态，且不愿意扫码 → 登录墙是硬门，先解决登录（见 §1.3）。
- 用户要求「定时发布」→ 能填（发布设置里有「定时发布」单选），但定时提交同样是不可逆动作，按发布同等级对待。

---

## 1. 自举：从零到「一个能操作的浏览器」

> **一个入口：端口 9311 的 CDP。** 浏览器起起来之后，所有动作都走 `scripts/cdp.mjs`（纯 node 内置模块，无依赖）。
> 不要在页面里挂扩展、不要手搓 WebSocket —— 那些坑已经修在 cdp.mjs 里（§8 铁律）。

> **一键体检**：`node scripts/doctor.mjs` 查端口 / profile / 登录态三项。
> 退出码 0 = 可用。**但登录态那一行会给假阴性** —— 真判据是 `cdp.mjs page` 能读到内容管理页正文与作品数。

### 1.0 资产在哪：全在 skill 自己的 `state\` 下

**没有任何资产放在 skill 目录之外，也没有一处路径写死盘符或用户名。** 脚本从自身位置推导
（`<skill>/scripts/x.mjs` → `<skill>/state/`），所以**整个 skill 目录搬到哪，资产跟到哪，不用改配置**。

```
<skill>\state\
  edge-profile\       ← 专用 Edge profile（登录态在这，扫一次码长期有效；别删，删了要重新扫码）
  cookies.json        ← 抖音 cookie 落盘（cookies.mjs dump 写 / load 读）
  gate.json           ← 单步命令闸门计数（gate.mjs）
```

覆盖方式（一般不需要）：`launch-edge.ps1 -ProfileDir <dir>` / `doctor.mjs --state <dir>` / `cookies.mjs` 的默认路径。

完整细节见 `references/bootstrap.md`。

### 1.2 起浏览器（唯一必须的一步）

```powershell
# 先杀掉旧的（假死时 9311 还在监听，脚本会误报「已在运行」）
$p = "C:\Users\<你>\.dsh\skills\douyin-auto-publish\state\edge-profile"
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($p) } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

# 起（-ExecutionPolicy Bypass 必须有，否则脚本执行被策略拦下）
powershell -NoProfile -ExecutionPolicy Bypass -File "<skill>\scripts\launch-edge.ps1" `
  -Port 9311 -StartUrl "https://creator.douyin.com/creator-micro/content/upload"
# 成功输出：[edge] CDP 就绪 Edg/157.0.4341.46
```

**三条纪律**：

1. **只用专用 profile**（默认 `<skill>\state\edge-profile`）。日常 Edge 的登录态是会话 cookie、不落盘，为了开端口关窗口 = 用户重新扫码。
2. **别把端口写死在别处**：`cdp.mjs` 默认 9311，可用 `--port` 或环境变量 `DOUYIN_CDP` 覆盖。
3. **换 profile 时 cookie 用 `Storage.getCookies` / `Storage.setCookies` 搬**，不要拷 `Cookies` 文件（运行中被独占锁，VSS 也不行）。

登录态判据、扫码墙特征、完整对照表在 `references/bootstrap.md` §3–§5。

### 1.5b CDP 也哑了（渲染进程卡死，2026-12-08 实测）

**判据：`/json/list` 有响应，但 `url` / `page` / `shot` 全部 20 秒超时。**

`Runtime.evaluate` 与 `Page.captureScreenshot` 都是渲染进程侧命令；`/json/list` 是 browser 端点。
所以「list 通 + evaluate 哑」= 浏览器没死，只是这个 tab 的 renderer 挂了。这时 `cdp.mjs`
的每条子命令都会超时（都要先连那个哑掉的 page ws），重试无用。

**唯一有效动作：从 browser 端点关掉这个 target，让宿主重建页面。**

```powershell
node "<skill>\scripts\cdp.mjs" targets    # 只读 /json/list，哑了也能跑
node "<skill>\scripts\cdp.mjs" revive     # 关掉所有 creator.douyin.com 的 page
node "<skill>\scripts\cdp.mjs" kill 0     # 或按 targets 的序号精确关一个
```

关完宿主通常自己重建；没有就 `launch-edge.ps1 -StartUrl <上传页>` 重开，**cookie 在 profile 里不用重新扫码**。

**三个不要做**：①不要重试 page 侧命令（每次 20 秒且永远不好）；②不要重启整个浏览器/重跑自举
**三个不要做**：①不要重试 page 侧命令（每次 20 秒且永远不好）；②不要重启整个浏览器（最贵，cookie 虽在但已填内容全丢）；
「没匹配到页面就退出」是结果不是原因）。

**根因提醒**：在编辑页那个 tab 里反复 `navigate`（上传页 ↔ 工作页来回切）会推平 SPA 的
React 状态、丢已填内容，还可能把主线程卡住。**要看别的页就新开 tab，别在编辑页 tab 里跳走再跳回来。**

**⚠️ 关掉最后一个 tab 会把整个 Edge 带走。** `cdp.mjs` 的 `closeTarget` 默认带 `keepAlive`：
page 只剩一个时先开 `about:blank` 占位再关，返回里多一个 `spareTarget`。看到它就是保护生效了。
若 `revive` 之后 `targets` 报 `fetch failed`（连接被拒而非超时），说明浏览器已退出，重新 `launch-edge.ps1`。

完整成因与能力对照见 `references/pitfalls.md` §8 / §8.5。


---
## 2. 主流程：备场 → 六步填完停在发布前；用户说「发」才走第七步

每一步的精确调用见 `references/flow.md`。这里是骨架与判据。

### 步骤 0 · 备场（模板自动做，不用人管）

`scripts/template-publish.mjs` 连上浏览器后**第一件事**就是验页面干净并自己换页，判据与原因见「步骤 4」里那段
「开跑前先验这页是干净的」。这一步存在的意义：把曾经的「人工先开干净页」纪律变成代码 ——
2026-12-13 之前的每次跑都要人先手开页，忘了就在脏页上白跑一轮，卡在 `DONE blocked: 横封面 弹窗未就绪`。

失败退出码 **20**：`换干净上传页失败（新页没挂出 input[type=file]）` 或 `换页后仍不是干净页 {...}`。
见到 20 先看日志里 `备场：复核` 那一行的 JSON，四项里哪个还是脏的 —— 通常是新页还没加载完就复核了（重跑即可），
或者本地 profile 的 cookie 掉了（`doctor.mjs` 会报登录态 ✗）。

### 步骤 1 · 上传视频

打开 `https://creator.douyin.com/creator-micro/content/upload`，页面有 `input[type=file]`（accept 含 `video/mp4,video/*,.flv,.mov,.mkv` 等一长串）。

```js
// 先列出候选，确认只有一个 video 上传口（页面还有封面/字幕等 uploader）
const ids = await qsa('input[type=file]');
await send('DOM.setFileInputFiles', { files:[VIDEO], nodeId: ids[0] });
```

注入后轮询 URL：约 3–8 秒**自动跳转**到 `/creator-micro/content/post/video?enter_from=publish_page`，不需要手动导航。
URL 没跳就是没真上传（exit 5），不要重试同一 input —— 先确认 `ids.length` 与 accept 是否含 video。

> **上传页可能带着上一次未发布的草稿**：出现「你还有上次未发布的视频／继续编辑」弹窗时，先按「放弃」清场，
> 否则 `input[type=file]` 拿到 0 个。

> **拖进去就别盯进度条**：页面一旦跳到 `/content/post/video`，标题框和简介框就已经可写，
> 而视频字节还在背后继续传。**立刻去填标题、再填简介**，把这段等待吃满。实测上传 5.4 MB 只需 1.52 s，
> 但大文件（几百 MB）的传输窗口能有几十秒 —— 那几十秒里填完标题和简介，等于白赚。
> 判断「该不该等」只有一个标准：**下一件要做的事依赖它吗？**不依赖就往下走。

### 步骤 2 · 标题（**上传还在跑的时候就开始填**）

```js
const el = document.querySelector('input[placeholder*="作品标题"], input[placeholder*="标题"]');
el.focus();
await send('Input.insertText', { text: TITLE });
// 回读：value === 期望（超 30 字按平台截断值），并要求稳定 300ms 不变
```

判据是**回读 value**，不是「insertText 没抛错」。抖音标题框 `maxlength` 约为 30 字，
超长会被静默截断 —— 所以要拿截断后的值去比，并把这个事实写进日志（WARN 而不是 blocked）。

**`el.value = TITLE` 与 `document.execCommand('insertText')` 都不行**：前者 React 不认（重渲染即回滚），
后者在富文本/受控组件上会丢字。只能走 `Input.insertText`（CDP 真输入）。

### 步骤 3 · 简介（同样在上传期间填；Ace 编辑器，必须整段写入）

简介框是字节系的 **Ace 编辑器**，不是普通 contenteditable：
`div[contenteditable]`（约 528x92）→ `div.ace-line[data-node]` → `div[data-line-wrapper]` → `span[data-leaf]` → `span[data-string]`。
空态里预置一个 `U+200B`，**所以 `innerText.length` 的基线是 1，不是 0**。

| 手段 | 结果 |
|---|---|
| `el.value = 全文` | React 不认，重渲染即回滚 |
| `document.execCommand('insertText')` | 富文本里丢字 |
| Ctrl+A / Backspace / 三击 选中后删 | **全无效**：`getSelection().toString()` 恒空，`len` 恒 1 |
| 逐行 `Input.insertText` + 回车三段 | 可用，但长文异步渲染会丢行/重行，判据难写 |

**唯一稳的做法：一次 `Input.insertText` 写入全文，空行用 `U+00A0` 占位。**

1. 简介全文先写成真 UTF-8 文件（`<工作区>\.tmp\desc.txt`），**不要从代码里拼**；
2. `fs.readFileSync` 读回，`split('\n')` 切行，把空行替换成 `String.fromCharCode(160)`（一个 NBSP）；
3. `join('\n')` 后用 **一次** `Input.insertText({ text: whole })` 写入 —— 不要逐行喂；
4. 写之前先清空：`e.focus()` → `document.execCommand('selectAll')` → `Input.insertText({ text: '' })`，
   轮询到 `len <= 1`（这就是空态基线）；**Ctrl+A + Backspace 与三击都清不掉，别浪费轮次**。

> **为什么空行必须换 NBSP**：Ace 会把连续空行整段并掉。实测 13 行全文（含 6 个空行）一次写入后
> 读回只剩 7 行 `lens=[31,110,94,61,160,109,39]`。换成 NBSP 后读回 `[31,1,110,1,94,1,61,1,160,1,109,1,39]`，逐行一致。
> 比对时用 `trim()` —— 它会吃掉 `U+00A0`，空行仍比成空串。

判据读**逐行长度数组**，不要只读总长度（总长度对不代表行对）：

```js
const e = document.querySelector('div[contenteditable]');
const t = e.innerText.replace(/[\u200b\u200c\u200d]/g,'');
const lines = t.split('\n');
({
  lens: lines.map(s=>s.length),
  litN: (t.match(/\\n/g)||[]).length,          // 字面反斜杠 n，必须 0
  counter: (document.body.innerText.match(/(\d+) \/ 1000/)||[])[1]
})
```

逐行比对（`trim()` 后）：`lens.length === 期望行数` 且每行内容一致，`litN === 0`。
上限 1000 字，**120–300 字**是舒适区。判据用 **40 轮 x 250ms** 轮询，Ace 渲染慢时总长度会先到、逐行会滞后。

**写完简介最后做一件事：把焦点移出输入框，收掉话题联想浮层**（这是下一步的前提，见 §3.2）。
不做这一步，后面点封面会点在浮层上。
#### 3.1 简介里的 `#话题`（**2026-12-08 实测踩坑：最后一个必失效**）

抖音对 `#话题` 的分词规则是「`#` 起、遇分隔符（空格 / 换行 / 标点）止」。
**只要最后一行的最后一个 `#` 后面没有分隔符，它就是普通文字，不生效。**

判据：**每个 `#` 前要有分隔符（行首可以），最后一行末尾必须再补一个空格或一个换行。**

```js
// 写之前就把尾巴补齐，别等发现没生效再改
const body = lines.join('\n') + '\n';   // 末尾那个 \n 是保命的
```

写完读回一次，两条都过才算成：

```js
const t = document.querySelector('div[contenteditable="true"][class*="zone-container"]').innerText;
({ hash: (t.match(/#/g) || []).length,          // 必须等于预期的 tag 数
   tail: JSON.stringify(t.slice(-3)),            // 末尾必须有分隔符，不能是 #xxx 直接结束
   litN: (t.match(/\\n/g) || []).length })     // 必须 0
```

**不要依赖编辑页下方那个独立的「添加标签」控件来实现内联话题**——那是另一套东西（见 §3 表），
它加的是平台标签，不写进简介正文。两套混用最容易出现「正文里有 # 但不生效」。

#### 3.2 打完 `#` 必须关掉联想浮层（**它会把封面弹窗整个吞掉**）

打 `#xxx` 的过程中，抖音会弹一个**话题联想浮层**（候选：`# 开发工具 / # 开发工具链 / …`）。
这个浮层**会一直盖到「设置封面」的缩略图上**。此时去点封面，点中的是浮层里的候选，弹窗根本不开。

实测铁证（run3）：简介写完 t=24.86 → 脚本 t=26.745 点 `(597,625)` 期望命中横封面 →
实际命中「# 开发工具分享」→ 注入回 `no input total=0` → 白等 14.7 秒 →
竖封面那步浮层已收、真命中 → **最后只有竖封面没有横封面**。

**这个坑跟「末尾补分隔符」是两件事。** 补分隔符解决「标签不被平台认领」，
但浮层是在**输入期间**弹的，跟末尾有没有分隔符无关 —— 打完就点封面，它一定还开着。

**收浮层（按顺序试，第一个生效就停）**：

```js
// ① 点一下标题框 —— 最稳，不会改正文
document.querySelector('input[placeholder*="作品标题"]').click()

// ② 或直接把焦点丢给 body
document.activeElement && document.activeElement.blur()

// ③ 实在不行再发 Escape
```

**判据：浮层元素 `offsetParent === null`（真实存在性），不是数 innerText 里的 `#` 行。**
旧判据「body.innerText 行首 `# ` 计数为 0」有两个假阳性：简介正文本身带 `#话题` 行时永远不为 0；
浮层被 `display:none` 藏起来时 innerText 仍可能残留。

```js
// 找候选面板本体：带 # 候选行的可浮层容器
(() => {
  const cands = [...document.querySelectorAll('div,ul')].filter(el => {
    if (el.children.length > 12) return false;
    const t = el.innerText || '';
    return /^#\s/m.test(t) && t.split('\n').length <= 12 && el.offsetParent !== null;
  });
  return JSON.stringify({ visibleSuggestPanels: cands.length });
})()
```

`visibleSuggestPanels === 0` 才许可往下点封面（exit 8）。
### 步骤 4 · 封面（两张；**横竖都不能按序号定位，className 是一样的**）

两个封面控制块的 className **完全相同**（实测同为 `cover-Jg3T4p`），所以既不能用序号、
也不能只读块自己的文字。**正确做法是往上找父级文案，认「横封面4:3」/「竖封面3:4」**（见 §4.1）。

| 张 | 首选动作 | 判据 |
|---|---|---|
| 横封面 4:3 | 按父级文案挑块 → 页内合成 `click()` 开弹窗 | 弹窗出现（wrap 元素存在 + 内含「完成」） |
| | `[class*=selectArea] input[type=file]` → `DOM.setFileInputFiles` → 真鼠标点「完成」 | 槽位 img 与本地 `cover-4x3.png` **dHash 距离 <= 8** |
| 竖封面 3:4 | 同上，挑含「竖封面」的那块 | 槽位 img 与本地 `cover-3x4.png` **dHash 距离 <= 8** |

**顺序不能反**（先横后竖，反了会覆盖横封面底图）。每次点完「完成」**第一件事读 `location.href`**，
仍是 `/content/post/video` 才继续 —— 它跳走就是作品已提交。

#### 4.0 点封面之前：**hit-test 不过就不许点**

点任何封面缩略图之前，先确认那个坐标上真的是它 —— 不是被联想浮层、埋点浮层、或残留遮罩盖住。

```js
// 传入要点的坐标，回 {hit: 'ok'|'blocked', tag, cls}
((x, y) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return JSON.stringify({ hit: 'blocked', tag: 'none' });
  const cover = el.closest('div[class*="cover-"]');
  return JSON.stringify({
    hit: cover ? 'ok' : 'blocked',
    tag: el.tagName,
    cls: String(el.className || '').slice(0, 60)
  });
})(COORD_X, COORD_Y)
```

`hit:'ok'` 才点。`hit:'blocked'` 就是有东西盖着 —— **先按 §3.2 收浮层，再重新取坐标**，
不要硬点、也不要猜「大概能点到」。

**2026-12-08 实测为什么加这一条**：run3 里点封面的坐标被话题联想浮层吃掉，
动作照常执行、日志照常记录，但弹窗没开，后面整段流程全歪。

#### 4.1 横/竖封面怎么定位：**className 是一样的，只能按父元素文案挑**（2026-12-08 run3→run5 实测）

两个封面块的 className **完全相同**（实测同为 `cover-Jg3T4p`），所以下面两种写法都是错的：

**正解（run5 用它跑通）：往上找父级文案，按「横封面4:3」/「竖封面3:4」认。**

```js
// 把每个 cover-* 块连同「向上 4 层内找到的文案」和它自己的矩形一起读回来
(() => {
  const blocks = [...document.querySelectorAll('div')].filter(e => /^cover-[A-Za-z0-9]+$/.test(e.className));
  return JSON.stringify(blocks.map((b, i) => {
    let p = b, label = "";
    for (let k = 0; k < 4 && p; k++, p = p.parentElement) {
      const t = (p.innerText || "").replace(/\s+/g, " ").trim();
      if (/横封面|竖封面/.test(t)) { label = t.slice(0, 40); break; }
    }
    const r = b.getBoundingClientRect();
    return { i, cls: String(b.className), cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), label };
  }));
})()
```

判据三条，缺一即停：① `label` 含「横封面」的那个块、含「竖封面」的那个块**必须各命中且只有一个**；
② 两块 `cx` 必须不同（相同就是拿到了同一个块）；③ 点之前拿 ② 的 `cx/cy` 走 §4.0 的 hit-test，
`hit:"ok"` 才点。**挑不到或命中多个就是停手信号，不要退回序号硬点。**

**开窗后三道门，缺一即停**（`cover34-open` 之后立刻查）：

```js
(() => {
  const d = document.querySelector('[role=dialog]');
  const done = d && [...d.querySelectorAll("button")].some(b => b.innerText.trim() === "完成");
  const ins = d ? [...d.querySelectorAll('input[type=file]')] : [];
  return JSON.stringify({ dialog: !!d, doneBtn: !!done, fileInputs: ins.length });
})()
```

`dialog` 必须 true、`doneBtn` 必须 true、`fileInputs` **必须 > 0**。
**为什么不能只看 `input[type=file]` 数量**：那些 input 比弹窗挂载更早出现在 DOM 里，
只看它会「判据全绿、弹窗还没开」——旧版就是这么把 `inject` 打在空气上的。
门里必须有一个「弹窗真的在」的判据（`[role=dialog]` + 内含「完成」按钮）。

#### 4.2 inject 必须读回 `ok files=1`，否则视为失败

注入返回 `no input` / 超时 / 其它任何非 `ok` 开头的结果，都**不是**「稍等一下就好」，是**这一步没做**：
都**不是**「稍等一下就好」，是**这一步没做**：

- **禁止继续等「完成」按钮** —— 画布没换图，按钮永远不会变 ready（实测白等 24 轮共 14.4 秒仍是 `none`）；
- **禁止继续往下走** —— 会得到一张没有竖封面的片子，而且日志里看不出异常。

判据链必须一路绿到底：`res=ok`（注入没抛错）→ 点「完成」后弹窗关闭 → 槽位 img dHash 距离 <= 8。**注入返回 ok 本身不代表图变了**，真判据只在最后一条。

#### 4.3 进步骤 5 之前的封面门：读像素，不读文案

`body.innerText` 里有「横封面4:3」这四个字，不代表那张缩略图里有图 —— 文案是标签，`naturalWidth` 只是尺寸。
**门只有一道：槽位里的 img 与本地 png 的 dHash 距离 <= 8。**

```js
// 槽位定位：两块 div[class*=cover-] 的 className 相同（cover-<hash>），靠父级文案区分方向
((kw) => {
  for (const b of [...document.querySelectorAll('div')]) {
    if (!/^cover-[A-Za-z0-9]+$/.test(b.className)) continue;
    const lab = String((b.parentElement && b.parentElement.innerText) || '');
    if (!lab.includes(kw)) continue;
    const im = b.querySelector('img');
    if (!im || !im.naturalWidth) return JSON.stringify({ found: true, ok: false, nw: 0 });
    return JSON.stringify({ found: true, ok: true, nw: im.naturalWidth, nh: im.naturalHeight, src: im.src });
  }
  return JSON.stringify({ found: false, ok: false });
})('<横封面4:3 或 竖封面3:4>')
```

拿到 `src` 后在 Node 侧与本地 png 算 dHash 距离（模板里 `THUMB_FN` 已经把这段做完）：

- 两侧都缩到 32×32 灰度 → 与右邻/下邻比较得 1024 bit → 汉明距离
- **距离 <= 8 = 同图**；> 8 或取不到图 = 这张没成，`done('blocked: 封面与本地图不符', 13)`，不要记 committed 往下走
- 本地图哈希 = `1 1 1 0 0 0 0 0 1 1 0 0 1 1 0 0 …`（cover-4x3.png 实测，可作对照）

**两块都要过门**，少一块就回去重做那一张，不许跳过。合集同理：点完回读 `[class*="select-collection-"]` 文本，
仍是「请选择合集」就是没选上（点了坐标 ≠ 选中了选项）。

> 活页复核（2026-12-08 18:16）：横封面 `nw=1440 nh=1079`、竖封面 `nw=1078 nh=1440`，旁边「封面检测通过」。
> 末帧看着空是因为页面被滚下去了（`scrollY=587`，缩略图 `y=-22` 在视口上方）。这道门要防的是「真丢时日志照样绿」——
> 两者外观完全一样，只能靠像素指纹区分。
五个坑一句话记住（细节全在 `references/flow.md` §4）：

1. **注入用 `[class*=selectArea] input[type=file]`**：弹窗里 4 个 file input，前 2 个是 AI 模板列表。
   按 CSS 选择器取，取到后喂**第一个**即可 —— 不要按序号（挂载顺序会变）。
2. **点块靠页内合成 `click()`**：块中心恒被 `div[class*=filter-]` 装饰层盖住，真鼠标点不动；
   而点「完成」反过来必须用真鼠标（三段 mousePressed/mouseReleased），合成事件 React 不认。
3. **「选择封面」不是 `button`**，是 `div.cover-<hash>`；两块 className 相同，必须往上找父级文案认方向（§4.1），
   判据是两块 `cx` 不同。
4. **弹窗僵死先摘孤儿遮罩**（`[class*=dy-creator-content-modal-mask]`），摘 `display:none` + `pointerEvents:none`，
   **不要 `remove()` 弹窗节点** —— 摘了内核记住弹窗开过，之后点块不开新窗。
5. **不要在编辑页 tab 里 `navigate` 来回跳**：会推平 SPA 的 React 状态、丢已填内容。
   要看别的页就新开 tab。真需要重来就 `cdp.mjs revive` 关掉 target 再 `/json/new` 开新页 ——
   **在编辑页里直接 `location.reload()` 会让这个 Edge 的 CDP 假死**（后续所有 `Runtime.evaluate` 全部超时，
   只能 revive）。草稿弹窗「你还有上次未发布的视频」出现时点**放弃**。
6. **页面 hidden 时真鼠标事件被静默丢弃**（不是点空、不是 React 挑事件，是事件根本没进页面），
   而 CDP 每次调用都返回 success。`connect()` 已用 `Page.setWebLifecycleState` +
   `Emulation.setFocusEmulationEnabled` 兜住；日志里出现 `WARN 页面仍 hidden` 就是兜不住，先弄窗口到前台。

**开跑前先验「这页是干净的」—— 模板已自动做（步骤 0 · 备场）**

> 2026-12-13 起：这件事不再要求人手工先开页。`scripts/template-publish.mjs` 在 connect 之后、上传之前
> 自动跑「步骤 0 · 备场」：读四项判据 → 不干净就 `PUT /json/new?.../content/upload` 开新页 + `/json/close` 关旧页
> → 草稿条点「放弃」→ 复核四项。日志里看得到 `备场：当前页不是干净页 {...}` / `备场：新开上传页 xxx` /
> `备场：复核 {..."clean":true}`。干净页则只打一条 `备场：页面已是干净页` 直接过。
> 调试旧页时用 `DOUYIN_NO_PREP=1` 关掉备场。

为什么要换页而不是修补（这是本 skill 代价最大的一条）：`cover-` 组件是 **SPA 单例**，走过一次
「注入→完成→提交」后 React 状态机就推进到已提交分支，之后块仍在、`img` 仍在、`pointer-events:auto` 仍在，
但点击**永不再开弹窗**（DOM 完全正常，功能已死）。修补的代价永远大于重开一页。

四项判据（`CLEAN_FN` 的原文，可单独跑一次核对）：

```js
(()=>{
  const t=document.querySelector('input[placeholder*=标题]');
  const lines=[...document.querySelectorAll('div.ace-line')]
    .map(e=>e.innerText.replace(/[\u200b\u00a0]/g,'').trim()).filter(Boolean);
  const slots=[...document.querySelectorAll('img')].filter(im=>{
    const p=im.parentElement; return p&&/^cover-/.test(p.className||'')&&im.naturalWidth>0;
  });
  return JSON.stringify({titleLen:(t?.value||'').length, descLines:lines.length,
    slotImg:slots.length, hasCheck:/封面检测通过|暂未发现封面低质问题/.test(document.body.innerText)});
})()
```

判据：`titleLen===0 && descLines===0 && slotImg===0 && hasCheck===false` 四项全满足才是干净页。
`hasCheck` 用两个短语而不是一个：平台在「检测中」阶段就先把「封面检测通过」渲染出来，只认它会漏判。

`references/flow.md` §4.1–§4.5 是完整调用、坐标记录与每条判据的读法。
`references/flow.md` §4.1–§4.5 是完整调用、坐标记录与每条判据的读法。

### 步骤 5 · 合集（**必做**，选项必须走 CSS）

> 2026-11-16 实战：前面全绿，唯独合集没选就交回去了，用户得自己回来补。
> 合集是平台侧的分发入口，漏了等于这条链路没跑完 —— 与封面同级，不是「可选设置」。

**先读，再决定要不要点**（服务端草稿可能已经预填好）：

```js
const c = document.querySelector('[class*="select-collection-"]');
const o = document.querySelector('[class*="sel-order-"]');
JSON.stringify({ col: c && c.innerText.replace(/\n/g, " "), ep: o && o.innerText })
// {"col":"<合集名> 共7个作品","ep":"第8集"}  → 已预填，跳过
// {"col":"请选择合集","ep":null}            → 走下拉
```

预填来自服务端草稿残留（上次中途「放弃」也可能存下来），**只能当省一步的信号，每轮都要读**。

**下拉选项只能走 CSS**：先点任一「请选择合集」触发器，再点
`.semi-select-option.collection-option`（＝「合集名 共N个作品」；不带 `collection-option` 的第一个是「不选择合集」）。

**集号不用点**：选完合集后页面自动长出 `sel-order-*` 并预填下一个集号。编号由抖音按合集现有作品数给，不能自定义也不能插空；
顺序对不上时（合集里已有 7 个而这支其实是第 3 集）需要人工决定换合集还是接受编号。别 `press Escape` 收下拉，会报 `strict observation changed`。

判据一次读全：`.select-collection-*` 为「<合集名> 共N个作品」，`[class*="sel-order-"]` 为「第N集」。几何坐标与逐次实测见 `references/flow.md` §5。

### 步骤 6 · 机检 + 停手

读「发文助手」面板，三条判据全绿才算干跑完成：

- 「作品未见异常」
- 「封面检测通过」
- 「暂未发现封面低质问题」

然后截图存证，**不点发布**，把页面留在编辑态（用户随时可以自己按，或让你按）。

发布按钮定位：`[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '发布')`，`disabled=false`。
**注意**：按钮在首屏之外，必须先 `window.scrollTo(0,900)` 才能读到矩形，实测中心点 (483,813)（视口 1562×861）。

### 步骤 7 · 点发布（**只有用户当轮说「发」才走这一步** · 2026-11-17 首次跑通）

四条到位才点：① 标题/简介回读长度对；② 两个封面按钮都变「编辑封面」；③ 合集 `.select-collection-*` 有值且集号已预填；④ 发文助手无异常文案。

```powershell
node "<skill>\scripts\cdp.mjs" eval "window.scrollTo(0,900); 'ok'"
node "<skill>\scripts\cdp.mjs" clicktext 发布     # 回显 REFUSED 就是还禁着，等 3 秒
node "<skill>\scripts\cdp.mjs" url                # 判据：同一秒变 /content/manage
```

**判据只有一条：URL 变 `https://creator.douyin.com/creator-micro/content/manage?enter_from=publish`。**
没有二次确认弹窗、没有「发布中…」过渡页、按钮也不会变文案。点下去就跳。

跳转之后的内容管理页首条可读到：缩略图时长 `00:35`、标题、状态「**审核中**」、发布时间。

> **发布后拿不到分享链接**：审核期的作品点「分享」只会弹「当前作品状态，暂不支持查看详情数据」。
> 所以交付话术写成「已提交，审核中 + 标题 + 发布时间」，**不要承诺回作品链接**。

---

## 3. 可选的发布设置项

编辑页下方还有这些，按需填、不填就是默认值：

| 项 | 默认 | 说明 |
|---|---|---|
| 谁可以看 | 公开（**脚本改不动**） | 三个选项被平台锁死：`label.radio-d4zkru.disabled-Iwz49E`、`opacity:0.5`、`cursor:not-allowed`，内部 `input` 的 `disabled` 却是 false，点 label / 点 input 都不改 `data-checked`。**一律以公开发出**，要私密只能发布后在内容管理里改或人工点 |
| 保存权限 | 允许 | 允许他人下载 |
| 发布时间 | 立即发布 | 另一项是「定时发布」（选了要再填时间） |
| 自主声明 | 未选 | AI 生成内容等合规声明，按平台要求填 |
| 添加标签 / 位置 / 关联热点 | 空 | 标签能带流量，可选 |


---

## 3.5 会话寿命：整链有个 5 分钟的窗户（**第二硬纪律**，仅次于「不点发布」）

2026-11-16 真机：上传/标题/简介/横封面全绿，T+9m 点竖封面「完成」时 `beforeunload` → 转圈 →
按钮集体 `[disabled]` → 「登陆失效，请重新登陆」→ 刷新直接落扫码页。T+6m 与 T+9m 之间服务端把会话回收了。

**为什么全程没征兆**：创作者中心是 SPA，不主动校验会话。标题/简介/封面都是前端内存态，写进去就渲染、不发请求；
`Input.insertText` / `click` 返回成功只代表动作发出去了，不代表服务端认了。一路绿灯，直到第一个真正写服务端的动作才炸。

**四条纪律**：

1. **整链压进 5 分钟**：体检 40s / 上传 30s / 标题简介 20s / 横封面 40s / 竖封面 40s / 合集 30s / 机检 20s。跨轮最贵。
2. **不为「确认一下」调接口**：任何 `fetch('/api/...')` 都是签过名的请求，空签名探针是很典型的机器特征。看状态就读 DOM。
3. **认现场特征就停手**：长期转圈 / 按钮集体 disabled / 正文出现「登陆失效」/ `beforeunload` 弹窗。
   这时**不要刷新**（刷了跳扫码页，草稿全丢），截图存证，如实报错。
4. **草稿只有服务端那部分在**：视频可能还在，标题/简介/两张封面刷新即丢，重来要重填。

**所有离页准备（封面、文案、字数核对）都在开会话之前做完** —— 2026-11-17 那次 18 分钟没掉登录态纯属运气，不是放宽纪律的证据。
完整时间线、失效机理、善后流程见 `references/session-and-timing.md`。


## 4. 排障速查


**随时可用的执行通道**是 `scripts/cdp.mjs` —— **用现成脚本，不要手搓 WebSocket**：

```powershell
node "<skill>\scripts\cdp.mjs" status | url | dialog | page
node "<skill>\scripts\cdp.mjs" eval --file probe.js
node "<skill>\scripts\cdp.mjs" files '[role=dialog] input[type=file]'   # 读父链，判断哪个是画布主图
node "<skill>\scripts\cdp.mjs" inject canvas <cover.png>   # 真 File + DataTransfer，按父链自动挑主图 input
                                                            # 不要用 -1 / 数字序号：弹窗里有 4 个时最后一个是 -replace 态
node "<skill>\scripts\cdp.mjs" overlay                      # 查/摘残留遮罩（dy-creator-content-modal-mask 会让点块全哑）
node "<skill>\scripts\cdp.mjs" top 1270 705                 # hit-test：命中的是 OVERLAY 就说明事件被吃
node "<skill>\scripts\cdp.mjs" click 730 650            # 真实鼠标三段（已自动绕过 overlay），切竖封面 tab 用
node "<skill>\scripts\cdp.mjs" clicktext 完成           # 内置 disabled 判定：禁用时打印 REFUSED 且不点
node "<skill>\scripts\cdp.mjs" shot <out.png>
```

能力对照表、停手判据、为什么不要手搓（ESM `require` 会炸、`String.raw` 会炸）见 `references/pitfalls.md` §8。

---

## 5. 交货形态

干跑完成后给用户的东西：

1. **一张最终状态截图**（编辑页全景，能同时看到标题、简介、两张封面、合集、机检绿标）
2. **一张对照表**：环节 / 做法 / 结果，让用户一眼看到哪些成了
3. **一句话结论**：链路可用，停在发布前，要不要发

不要替用户决定发不发，也不要因为「看起来都填好了」就顺手点下去。

**用户当轮说「发」、并已点下去之后**，交货形态换成：

1. URL 证据（`/creator-micro/content/manage?enter_from=publish`）
2. 内容管理页首条截图/文字（时长 · 标题 · 状态「审核中」· 发布时间）
3. 一句话：**已提交，审核中；审核通过前平台不提供分享链接**（别写「链接稍后给你」）
---

## 6. 执行契约（agent 每次用本 skill 时照做）

### 6.1 开工前的四问

如果用户的请求里这四项有任何一项缺失，先问再动手，不要猜：

1. **视频文件路径**（绝对路径，本地文件）
2. **标题**（可给草稿，30 字内）
3. **发不发**（默认理解为「不发，填好为止」）
4. **投哪个合集**（**必问**。没给就先打开下拉读一遍现有清单再问，别默认跳过——
   2026-11-16 就因为「没给=跳过」把合集漏了，用户自己回来补）

**简介与封面不在这四问里** —— 它们不靠问，靠 6.1b 的备料清单：进会话之前就该是五个成品文件。
「简介待会儿再写」「封面进去再做」在纪律上等同于把离页工作搬进会话，见 6.1b。

### 6.1b 开工前的素材清单（**五件齐了才开会话，不齐就先备料**）

2026-11-17 晚踩过一次：手里只有 16:9 与 3:4，等到封面环节才发现平台要的是 **4:3**，当场现做一张。
那一次侥幸没掉登录态（离页十几分钟纯属运气），但纪律上是错的。
2026-12-08 又确认了一遍：**上传页不是创作现场**。在那里改文案、数字数、现做封面，
等于拿会话寿命换手工时间 —— 而且这些活本来一分钟就能在离页时干完。

**五件成品，缺一件就不许开会话：**

| # | 件 | 形态 | 规格 | 什么时候用到 |
|---|---|---|---|---|
| 1 | 视频 | 本地 mp4 | 横屏 1920×1080 | 步骤 1 上传 |
| 2 | 标题 | 一行文字（30 字内） | — | 上传**期间**就填（步骤 2） |
| 3 | 简介全文 | **`.txt` 文件**（真 UTF-8，段落用真换行） | 120–300 字，上限 1000 | 上传**期间**就填（步骤 3） |
| 4 | 横封面 | 本地 png | **4:3**（如 1440×1080） | 步骤 4 弹窗「横」tab |
| 5 | 竖封面 | 本地 png | **3:4**（如 1080×1440） | 步骤 4 弹窗「竖」tab |

外加一个**合集名**（第六件，文字即可），开工前必须问到或读到，不能默认跳过。

- 抖音这条链**用不到 16:9 横封面**，别拿它顶 4:3。
- 两张封面都在**开会话之前**做好并确认文件大小（实测 186KB / 159KB 都是一次成功；过大容易卡在「封面检测中」）。
- 平台会自己用横封面生成一张竖封面并问「效果不满意？→ 独立编辑」——自带 3:4 时照常注入自己的图，不要用它的生图。
- 简介**必须事先落成文件**，不要在代码里拼字符串：换行、引号、反斜杠经过 pwsh / CLI 两层都会被吃掉
  （见步骤 3 与 `references/flow.md` §3.1）。备料时就把 `.txt` 写好、字数数好，进会话只读不写。

**备料顺序（离页完成，全部做完再开会话）**：

```
① 定标题（写完数字数）→ ② 定简介、存成 .txt（数字数、数段落）→
③ 出横封面 4:3 → ④ 出竖封面 3:4 → ⑤ 确认合集名 → ⑥ 五个文件 stat 一遍都在、都不是 0 字节 → ⑦ 开会话
```

第 ⑥ 步别省：文件不存在或路径写错，会在会话里走到第三步才发现，那时已经烧掉了会话寿命。

### 6.2 状态机

```
[备料：5 件成品齐] → [起浏览器 + 验登录] → [备场：脏页自动换掉] → [上传视频 ──────────┐]  ← 注入就走，不等进度条
   [填标题] ← 并行     │
   [填简介] ← 并行     │
                       ↓
[横封面] → [竖封面] → [合集（必做）] → [集号（自动）] → [机检] → ★停手
                                                        ↓ (仅当轮用户说「发」)
                                                    [点发布] → [URL 跳 /content/manage]
                                                        → [读首条：标题/时长/时间/审核中]
```

**「填标题 / 填简介」与「上传」是并行的**（画面里那两个分支）。上传只是把字节交给浏览器，
它自己跑；人手立刻转去写标题和简介，这两件都不需要等视频解完。
**封面必须等首帧**，所以它是上传之后的第一件串行工作 —— 这也正是封面图必须提前备好的原因。

注：`[回链接]` 是旧写法。**审核中的作品平台不给分享链接**（点分享弹「当前作品状态，暂不支持查看详情数据」），
所以终点是「读到内容管理首条并回报标题 + 发布时间 + 状态」，不是回链接。

任一环节失败就**停在那一步**、截图、报错因，不要跳到后面。中途失败留下的编辑页是脏的，
用户可能想继续手动填 —— 把页面状态说清楚比继续硬跑有用。

### 6.3 每一步的验收判据

| 步骤 | 判据 | 退出码 |
|---|---|---|
| **备场（步骤 0）** | 四项全干净：`titleLen===0 && descLines===0 && slotImg===0 && !hasCheck`；不干净则自动换页后复核 | 20 |
| 上传视频 | URL 含 `/content/post/video`（轮询 8s） | 4 / 5 |
| 填标题 | 回读 `value` === 期望（超 30 字按截断值），稳定 300ms | 6 |
| 填简介 | innerText 去零宽后逐行长度数组 === 期望，字面 `\n` 计数 0 | 7 |
| 收浮层 | 浮层元素 `offsetParent === null` | 8 |
| 横封面 | 槽位 `nw/nh > 1.2` **且 dHash 距离 <= 8** | 9–13 |
| 竖封面 | 槽位 `nw/nh < 0.85` **且 dHash 距离 <= 8** | 9–13 |
| 封面「完成」之后 | `location.href` 仍含 `/content/post/video` | 13 |
| 合集 | 下拉选项文案含 `<合集名>` 且选中后回读一致 | 15 / 16 |
| 集号 | `[class*='sel-order-']` 自动预填 `第N集` | — |
| 机检 | 无「低质 / 异常 / 失败」提示（**须排除否定式「暂未发现…低质…」**）；且读到任一结论再判（平台异步跑，刚填完只有 9%，最多等 24s） | 17 |
| 可发布 | 发布按钮存在、可见、`disabled=false`（先 `scrollIntoView`） | 18 |
| 未发布 | URL 仍含 `/post/video` | — |
| **已发布（仅 PUBLISH=true）** | URL 变 `/content/manage?enter_from=publish` | 19 |
| **发布后首条** | 内容管理首条能读到时长/标题/「审核中」/时间 | — |

全部读一遍再交付，别只信「命令返回 ok」。动作成功只代表发出去了，不代表页面接受了。

**通用判据（比记住五个具体修法更重要）**：

1. **每个动作都要有一个「世界变了」的读回**，而不是「命令没报错」。点完读坐标上的元素、
   注入完读弹窗里的 input、提交完读页面文案。
2. **判据要读状态，不读意图**。input 数量是意图（页面准备接收），`[role=dialog]` 是状态（弹窗真的开了）。
3. **失败必须抛，不能记**。「等不到就记 `committed`」会让日志替失败背书 —— run1 就写了一条
   `cover34-committed` 把「竖封面没传」盖成了「已完成」。
4. **两类入口都要过门**：入口一道（能不能点 / 弹窗开没开），出口一道（结果长出来没）。
   只守入口会「点对了但没成」，只守出口会「白等 24 轮」。

**出口这一类（run6）**：入口全过、动作全成，最后只差「读回成品」这一眼。

**内容这一类（run7）**：连「读回成品」都过了 —— 缩略图确实有图、尺寸也对 —— 只有像素能看出它是白纸。
判据升级顺序永远是：**命令没报错 → 动作有回显 → 状态读得回 → 尺寸合规 → 内容非空**，一层比一层难伪造，
所以每加一层都要能答出「上一层为什么不够」。

**第五类不属于工具，属于环境**：`ECONNREFUSED 9311` / `Page.enable` 超时是 Edge 自己掉了（run3、run5 各一次），
跟流程无关。杀 msedge 重启即好，**重试同一条连接永远无效**，别在那儿耗。

## 6.4 硬纪律

- **不点发布**，除非用户在**当轮消息**里明确要求发布。历史对话里的「以后都自动发」不算。
- **不动用户日常 Edge profile**。只用专用目录（默认 `<skill>\state\edge-profile`）。不关用户窗口、不拷用户 cookies。
- **不要在旧编辑页上修补，换页**。`cover-` 是 SPA 单例，走完一次提交流程就死（DOM 正常、点击永不开弹窗）。`template-publish.mjs` 的步骤 0 已经自动换页，所以**别自己写「先 navigate 到编辑页再操作」的脚本** —— 那等于把人已经踩过的坑重埋一次。真要调试旧页用 `DOUYIN_NO_PREP=1`。
- **点封面之前必须过两道门**：① 话题联想浮层已收（浮层元素 `offsetParent === null`）；
  ② 块定位命中且横竖两块 `cx` 不同。任一不过就停手，不许「大概能点到」。
- **点块用页内合成 click，点「完成」用真鼠标**。块中心被 `div[class*=filter-]` 装饰层盖住，真鼠标点不动；
  弹窗里反过来，合成 click 不被 React 认。两类搞反就是「点了没反应」。
- **封面的判据是 dHash 距离 <= 8**，不是尺寸、不是按钮状态、不是弹窗关闭。
  画布像素 sd 只证明「有内容」，白图 sd 也能到 0.1 —— 那一套已被实测证伪，别写回去。
- **弹窗僵死时先摘孤儿遮罩** `[class*=dy-creator-content-modal-mask]`，**不要 `remove()` 弹窗节点**；
  摘了节点内核会记住弹窗开过，之后点封面块不再开新窗（只能整页重载）。
- **注入走 `[class*=selectArea] input[type=file]`**：弹窗里 4 个 file input，前 2 个是 AI 模板列表，后 2 个才是真上传口。
  按 CSS 选择器取（`DOM.querySelectorAll` 不支持按祖先类名挑），取到后喂第一个即可 —— 平台只认当前方向那一槽。
  **不要按序号取**：挂载顺序会变。
- **overlay 只摘 `pointer-events`，不 remove**。会盖住视口的是残留遮罩
  `dy-creator-content-modal-mask`（弹窗残留），处理方式同上：摘 `display:none` + `pointerEvents:none`，不摘节点。
  `remove()` 会把面板一起干掉；而 `pointer-events:none` 就足够让鼠标事件穿透。
- **真鼠标前先确认页面 visible**。`document.hidden === true` 时所有 `Input.dispatchMouseEvent` 被丢弃且返回成功，
  这是本 skill 历史上最贵的一个坑（整整一轮把它误判成「React 只认原生事件」）。
  `connect()` 已内建修复与 `WARN`，别绕开它另写连接。
- **按钮 `disabled` 就等，不要「换个方式硬点」**。注入图片后的检测期 2–5 秒内三个按钮全禁用，
  这时 `el.click()`/`clicktext`/`dispatchMouseEvent` 全都白做，还容易把弹窗状态搞脏。
- **整链 5 分钟内跑完**。拖长了会话会被回收，见 §3.5。
- **不在上传页做任何"创作"**。改文案、数字数、现做/现裁封面、生图、等进度条 —— 这五件事一律属于离页工作。
  会话里发现素材不对，**先想「能不能用它顶」**；顶不了就停手报错，让用户离页补，不要在会话里现做。
  一次现做封面 = 一次会话寿命赌博（2026-11-17 那次 18 分钟没掉登录态纯属运气）。
- **不轮询上传进度**。上传发起后立刻转去填标题、填简介；只有下一件事依赖「视频已就绪」时才回头等。
- **技能内部一律用 `pwsh` 起 PowerShell 脚本**，不要写 `powershell`。
  `powershell` 在没装 7 的机器上会落到 5.1，而 5.1 读无 BOM 的 UTF-8 `.ps1` 时按 GBK 解码，
  中文注释变乱码后把后面的引号一起吃掉，报 `Illegal character` 之类完全对不上现场的错。
  写法：`pwsh -NoProfile -File "<skill>\\scripts\\launch-edge.ps1"`；Node 里同理
  `execFileSync('pwsh', ['-NoProfile','-File', p])`。宿主对 `pwsh` 的强制只作用于它自己那条执行通道，
  **管不到技能脚本内的子进程**，所以这一条必须写在技能里。
- **不调接口探针**。要看状态就读 DOM，别 fetch 任何 `/api/...`。
- **合集必须选**，不是「可选设置」。下拉选项只能走 CSS：`.semi-select-option.collection-option`。
  选完合集页面自动长出 `.sel-order-*` 并预填下一个集号，不需要点它、也不需要 Escape。
- **集号不能自定义**。抖音按现有集数给下一个，接受或换合集。
- **失败就说失败**。截图 + 报错原文，不要用「已完成」掩盖。
- **通道坏了就换通道，不要抢救**。同一个失败动作最多试两次（换 ref / 换节点），
  第三次还不过就换路子（换选择器 / 换注入方式），不要在同一个动作上继续抢救。
  **每次重试 20–40 秒**，而切过去只要 1 秒——抢救是这个 skill 最贵的失败模式（2026-11-17 实测：
  横封面在某条通道上耗掉了十来分钟，用户等不下去自己动手发布了）。
- **一个环节超过 3 分钟没进展就如实上报**，把「哪一步卡住、页面现在什么状态」讲清楚，
  让用户决定是继续、换法子、还是他自己来。别闷头试。

### 6.5 交付模板

```
环节            做法                              结果
备场            脏页 → 开新页 + 关旧页 + 放弃草稿      ✓ clean:true · 2.4s
视频上传        setFileInputFiles → URL 跳 post     ✓ 0.6s · 1920×1080 · 88.98s
标题            Input.insertText → 回读 value      ✓ <标题前30字>
简介            一次 insertText（NBSP 占空行）       ✓ 13 行逐行一致 · 616 字
横封面 4:3      合成 click 开弹窗 → 注入 → 真鼠标完成 ✓ dHash 距离 3
竖封面 3:4      同上                               ✓ dHash 距离 2
合集            CSS .collection-option             ✓ <合集名> 共14个作品
集号            自动预填，无需点击                   ✓ 第15集
机检            发文助手                            ✓ 未见异常 / 封面通过
发布            存在、可点、未点                     ⏸ 停在这里
```
附一张编辑页全景截图。

**用户当轮说了「发」时，最后两行换成**：

```
发布            click (483,813)             ✓ URL 跳 /content/manage
内容管理        首条                       ✓ 00:35 · 「审核中」· 2026-11-17 18:52
```

并明确写一句：**视频已提交，状态审核中；审核通过前平台不提供分享链接。**

---

## 7. 已知边界

- **集号不可控**：抖音按合集现有作品数自动给下一个序号，不能指定、不能插空。
- **封面必须手动准备**：本 skill 只负责上传，不生成封面。**抖音要的是 4:3 横封面 + 3:4 竖封面**，
  16:9 在这条链上用不到（2026-11-17 实测：手里只有 16:9 与 3:4，中途现做了一张 1440×1080 的 4:3）。
  投前备齐三件：视频本体 / cover-4x3.png / cover-3x4.png。
- **抖音会自动用横封面生成竖封面**：弹窗里会问「已基于横封面为你生成竖封面。效果不满意？→ 独立编辑」。
  自带 3:4 时照常注入自己的图，别采用它的生图（带文字排版时容易糊）。
- **审核期拿不到分享链接**：点「分享」弹「当前作品状态，暂不支持查看详情数据」。交付只给标题 + 时间 + 状态。
- **没有定时发布的工作流**：能填时间，但「定时提交」按发布同等级对待，不做自动化默认项。
- **不覆盖手机端与 App 内发布**。
- **登录态依赖于专用 profile 的 cookies**：如果那个 profile 被清或过期，要用户重新扫码一次。
  这是设计上的取舍——换来的是永远不碰用户日常 profile。
- **页面提交是不可见的**：点「完成」后页面可能自跳到 `/content/manage`，此时作品已发布，
  且没有任何弹窗提示。唯一的判据是 URL。这一点让「干跑」的边界比想象中脆——
  任何一次点「完成」都是一次潜在提交。


---

## 8. 随附脚本

| 脚本 | 作用 | 用法 |
|---|---|---|
| `scripts/launch-edge.ps1` | 起一个可被 CDP 驱动的 Edge：独立 profile + 端口 9311 + 直开上传页；假死只需重起它，不用重建 profile | `powershell -ExecutionPolicy Bypass -File scripts\launch-edge.ps1 -Port 9311 [-StartUrl <url>]`（不传 ProfileDir = `<skill>\state\edge-profile`） |
| `scripts/template-publish.mjs` | **一体化模板**：备场→上传→标题→简介→横竖封面→合集→机检→停手，7 个常量 + exit 3–20（20 = 备场失败）。实测 12–17 秒跑完 | 复制成 `.tmp\publish.mjs`，改 7 个常量再 `node` 跑；必须后台跑（run_code 120s 会杀掉）。`DOUYIN_NO_PREP=1` 关掉自动备场 |
| `scripts/cdp.mjs` | **唯一执行通道**（纯 node 内置模块，无依赖）：读弹窗/整页/URL、注入封面图、真实鼠标三段点击、截图 | `node scripts/cdp.mjs status\|url\|page\|dialog\|eval\|files\|inject\|overlay\|top\|click\|clicktext\|shot\|targets\|kill\|revive [--port 9311]` |
| `scripts/doctor.mjs` | 环境体检（只读）：端口 / profile / 登录态。**登录态行会给假阴性** | `node scripts/doctor.mjs [--port 9311]`，退出码 0=全绿 |
| `scripts/cookies.mjs` | cookie 落盘 / 注入 / 常驻监听 | `node scripts/cookies.mjs dump\|load\|watch 9311` |
| `scripts/bootstrap-browser.mjs` | 旧的 bsk 扩展装载链（已停用，CDP 链**不需要它**；只在新 profile 要搬 cookie 时参考） | `node scripts/bootstrap-browser.mjs` |
| `scripts/bskdo.mjs` | bsk 命令行包装器（**已停用**，bsk 扩展链不再使用；CHANGELOG 与 bootstrap.md 里仍引用，留着只作历史检索） | `node scripts/bskdo.mjs <cmd>` |
| `scripts/gate.mjs` | 单步命令闸门（`cdp.mjs` 硬依赖）：`FREE_STEPS=3`、空闲 45 分钟自动清零、`init` 手动清零 | 由 `cdp.mjs` 自动调用；`node scripts/cdp.mjs gate` 只读 |

**标准起手式（两条命令，全绿再干活）**：

```powershell
# 1) 起浏览器（已在跑会输出「已在运行 PID xxx，跳过启动」；若进程其实假死，先杀掉再起）
powershell -ExecutionPolicy Bypass -File "<skill>\scripts\launch-edge.ps1" -Port 9311 -StartUrl "https://creator.douyin.com/creator-micro/content/upload"
# 输出：[edge] CDP 就绪 Edg/xxx

# 2) 体检（doctor 只作参考，登录态假阴性忽略；真判据看下一句）
node "<skill>\scripts\doctor.mjs"
node "<skill>\scripts\cdp.mjs" page        # ← 能读到内容管理页正文与作品数 = 登录态有效
```


**所有脚本共用的三条铁律（已修，别踩回去）**：

1. **不要调 `Network.enable`**。在有持续流量的页面上这个调用会挂住不返回，
   导致整个脚本静默卡死。
2. **每个 CDP 请求都要带超时**，并且顶层加一个 watchdog。
   没有超时的 WebSocket 请求会让进程永远等下去，连错误都不报。
   **但超时定时器必须 `clearTimeout` 或 `unref()`** —— 只加不清，反向踩坑：Node 的事件循环会一直
   等这个定时器到期才肯退出，每条命令白等一整个超时时长（实测 `cdp.mjs` 真实往返 36 ms、进程寿命 20115 ms）。
   判据：单条 `cdp.mjs` 命令超过 1 秒就是漏了，健康值 60–350 ms。
3. **cookie 一律走 `Storage.getCookies` / `Storage.setCookies`**（浏览器级方法）。
   `Network.getAllCookies` / `Network.setCookie` 是 **target 级**方法，
   在浏览器级 socket 上调会静默返回 `result === undefined`——不报错，看着像脚本自己的 bug。
   浏览器级 socket 从 `http://127.0.0.1:<port>/json/version` 的 `webSocketDebuggerUrl` 取。

## 9. 关闭与登录态持久化（必读）

抖音的 `sessionid` / `sid_tt` / `sid_guard` 是**会话 cookie**：只有浏览器**正常退出**时才写回磁盘。被强杀等于崩溃，这几个不会落地，下次必然重新扫码。

### 9.1 人怎么关（不碰命令行）

**点窗口右上角的 X 就是正常关闭，登录态保住。** 只有三种操作会丢：任务管理器「结束任务」、`Stop-Process -Force` / `taskkill /F`、硬断电。

### 9.2 技能自己怎么关（禁止强杀）

```powershell
taskkill /PID <edge 主进程 pid>        # 不带 /F，走正常退出
```
或走 CDP：对 `ws://127.0.0.1:9311/devtools/browser/<id>` 发 `Browser.close`。

**任何脚本都不许对专用 profile（`state\edge-profile`）使用 `Stop-Process -Force` 或 `taskkill /F`。**

### 9.3 双保险 · cookie 落盘（`scripts/cookies.mjs`）

| 模式 | 命令 | 作用 |
|---|---|---|
| dump | `node scripts/cookies.mjs dump 9311` | 导出抖音 cookie 到 `<skill>\state\cookies.json` |
| load | `node scripts/cookies.mjs load 9311` | 冷启动后注入：先开 about:blank → load → 再访问抖音 |
| watch | `node scripts/cookies.mjs watch 9311` | 常驻，每 25 秒 dump 一次，**任何关闭方式（含断电、强杀）都不丢登录态** |

标准姿势：**每次成功登录后立刻起一次 `watch`（后台 job）**，此后关机重开只需 `load`。即使人直接点 X 或断电，watch 也已经把登录态落过盘。

> **2026-11-17 晚实测**：这次没有起 `watch`，发布完就直接放着，登录态仍在（下次开工 `doctor.mjs` 读数 42 条抖音 cookie）。
> 说明 5 分钟纪律与「会不会丢」是两件事：**watch 防的是浏览器异常退出，防不住服务端回收会话**。
> 两个都要做——watch 是兜底，压时长才是主线。

---

## 10. 变更记录

历史流水账全部移到了 `CHANGELOG.md`（三次真发布各撞了什么、回写到了哪里）。
这里只留一句：**新撞到的坑先修脚本或补本文件对应章节，再把一条记录追加到 CHANGELOG.md**，不要把排查经过写回这一页。
