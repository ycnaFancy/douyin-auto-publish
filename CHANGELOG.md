# 变更记录 · douyin-auto-publish

SKILL.md 只留「下次怎么做」。这里放「历史上撞过什么、回写到了哪里」。
回写位置指向的是当时的落点；文件若已合并或删除，按当前 SKILL.md 的章节号找。

---
| 日期 | 实战 | 回写进了哪里 |
|---|---|---|
| 2026-11-16 | 整链跑通但在竖封面「完成」处被服务端回收会话（T+9m） | `references/session-and-timing.md` §1–§5；SKILL §3.5 |
| 2026-11-16 晚 | 第二次试跑 3m20s 通过；第三次发现重进编辑页会清空标题/简介/封面 | `session-and-timing.md` §6.5 / §6.6 |
| 2026-11-17 白天 | bsk 在封面环节整体停手；横封面 drop 报 topmost 实为选错节点 | `pitfalls.md` §8；SKILL §1.5 |
| 2026-11-17 晚 | **首次真发布**：4:3/3:4 双封面 inject canvas 各一次成功、overlay 吃鼠标事件、按钮集体 disabled、合集现读为第 9 集、点发布后 URL 秒变、审核期无分享链接 | `pitfalls.md` §4.6 + 抖音页面表 5 行；`flow.md` §4.3/§4.3b/§4.3d/§7/§7.1；`session-and-timing.md` §6.7；SKILL 步骤 4/6/7、§3.5、§6.1b、§6.3、§6.5、§7 |
| 2026-12-06 | **第二次真发布（30s 竖版宣传片）**：横竖两张「完成」都被 overlay 挡住需 overlay clear + 现算坐标（横 x=1148 / 竖 x=1270，y 均 705）；简介换行经 CLI 变字面 `n`，改用 txt + execCommand 三连（len=296 / nl=9）；发布瞬间 Edge 自行退出（msedge=0、9311 fetch failed），拉回来后 profile cookie 仍在、无需扫码；内容管理页 `[class*="video-card"]` 命中 0，改读整页 innerText；合集服务端预填「共9个作品 / 第10集」 | `pitfalls.md` 抖音页面表 +6 行、新增 §9（control_context_invalid）与 §10（三项全红三个形态）；`flow.md` §3.1（换行专用通道）、§7.1（内容管理读法）；SKILL 核心原则四/五 |

本次回写的 `scripts/cdp.mjs` 新增：`inject canvas`（父链挑画布主图）、`overlay [list|clear]`、`top <x> <y>`；
`click` 内建 overlay 穿透、`clicktext` 内建 disabled 判定（打印 `REFUSED` 且不点）。

| 2026-12-13 | **干跑全链跑通（89s 横版宣传片），并定位到本 skill 历史上最贵的一个静默失败**：`document.hidden === true` 时 `Input.dispatchMouseEvent` 派发的真鼠标事件**被整条丢弃**，而每次 CDP 调用都返回 success。整轮 `exit 9`（封面弹窗打不开）全被误判成「React 只认真指针事件 / 选择器不对」。判据：页内 `click` 监听的 `isTrusted` 一条都收不到 = 事件根本没进页面。修法：`Page.setWebLifecycleState{active}` + `Emulation.setFocusEmulationEnabled`（已内建进 `connect()`，兜不住会打 WARN）。附带教训：**在编辑页里 `location.reload()` 会让这个 Edge 的 CDP 假死**，只能 `cdp.mjs revive` + `/json/new` 重开。 | SKILL 新增核心原则三·六；§6.4 硬纪律加 1 条；步骤 4 五个坑扩成 6 条（含 reload 假死与草稿「放弃」）；`scripts/template-publish.mjs` `connect()` 加 3 行 |
| 2026-12-13（复测） | **回归测试抓出机检的两个假信号**，并验证 `connect()` 的 visible 补丁可复现。① 坏词正则 `/低质/` 命中平台好话「暂未发现封面低质问题」，绿变红 → 加否定式排除 `/暂未|未见|未发现|不存在|不涉及|不会有|没有/`；② 机检是**异步**的（刚填完只跑到 9%，`good`/`bad` 双空），脚本把「还没测」当「没坏消息」→ 改成轮询到出结论（48×500ms，最多 24s）。三次干跑对比：`exit 0` / 11.65s / 12.61s，第三次 `check.good` 终于读到 `["封面检测通过","暂未发现封面低质问题"]`。 | §6.3 机检行补否定式与异步；`pitfalls.md` 新增 §17；`scripts/template-publish.mjs` 机检段改两处 |
| 2026-12-13（备场自动化） | **把「人工先开干净页」这条纪律变成代码**。原状态：`cover-` 是 SPA 单例，走过一次「注入→完成→提交」后 React 状态机推进到已提交分支，块/img/pointer-events 全在但点击永不开弹窗 —— 每轮开跑前都得人手工开新页，忘了就白跑一轮卡在 `DONE blocked: 横封面 弹窗未就绪`。改法：`template-publish.mjs` 在 `connect()` 之后、上传之前加「步骤 0 · 备场」——读四项判据（titleLen / descLines / slotImg / hasCheck），不干净就 `PUT /json/new?.../content/upload` 开新页 + `/json/close` 关旧页 + 草稿条点「放弃」+ 复核，全自动。开关 `DOUYIN_NO_PREP=1`。**三条分支实测**：脏页起跑（自动换页，16.66s）、干净页起跑（跳过换页，12.28s）、机检门闭合（`check.good` 非空）。顺手清掉两处噪音：connect 之前读页会走「断线自愈」刷假断线、备场循环每轮 connect 刷 12 行 → 改为先 connect 一次 + `linked` 标志只连一次，复测 14.77s 日志干净。 | `scripts/template-publish.mjs` 新增步骤 0 段（`CLEAN_FN` / `DROP_DRAFT_FN` / `openCleanUploadPage`）；SKILL 主流程新增「步骤 0 · 备场」、步骤 4 干净页段改写、§6.3 判据表加行、§6.4 硬纪律加 1 条、§8 脚本表更新 |

| 2026-12-08 | **第三次真发布（51s 横版宣传片）**：全程 27 分钟，用户追问「正常 5 分钟的任务你用了 6 倍」。三个硬伤全部定位并修复（见下） | 本节 + §1.6 + 排障表 4 行 + 脚本表 1 行 |

**2026-12-08 修复清单（v2 脚本）**：

1. **`inject canvas` 会抛 `SyntaxError: missing ) after argument list`** —— 旧版把整张图 base64 拼进 JS 源码字符串模板，500KB 字面量在 V8 解析阶段就炸（实测 cover-4x3.png 一次必炸，与图片内容无关）。改为 CDP `Runtime.callFunctionOn`：base64 作为 CDP 参数走 JSON 通道，不经过 JS 解析器。测试方式：`node --check` 不再能覆盖（不再有内联字面量），改用 live 页面实跑一次 `inject canvas`，看到 `no input (pick=canvas, total=0)` 或 `ok files=1` 都算通过。
2. **`clicktext` 命中 `BROWSER-SKILL-OVERLAY` 时点了没反应** —— 旧版只做了 `pointer-events:none` 穿透，但 overlay 是宿主自定义元素，穿透后真实鼠标事件仍然落在它身上，弹窗纹丝不动。改为：先 `topAt` hit-test，命中 OVERLAY 就自动改走页面内 `button.click()`；回显带 `clicked (js) ... why=overlay covers point`。`--js` 可强制走这条路。已验证：放一个假 `<browser-skill-overlay>` 盖住按钮，`clicktext` 自动降级成功。
3. **bsk CLI 控制上下文不跨进程** —— 新增 `scripts/bskdo.mjs` 包装器：先 `cooperate sync` 取顶层 `context_id` + `observation.observation_id`，再把两个参数补到动作命令后面，一条命令完成配对。只读子命令（observe/sync/status/…）直接透传不加 ctx。`spawnSync` 用 `shell:false`（`shell:true` 会吞引号与中文路径）。

| 2026-12-08 15:09 | **第四次真发布（带着「5 分钟能不能成」的任务去跑）**：六步本身机械耗时不到 3 分钟，**全程 14 分钟**，超时全在四处工具缺陷与返工。同一个 51s 横版视频，发布后进内容管理首条 | 本节 + SKILL 步骤 3/4、§1.4、§1.6、排障表 4 行；脚本 doctor.mjs / bootstrap-browser.mjs / launch-edge.ps1 / bskdo.mjs / cdp.mjs |

**2026-12-08 15:09 实测耗时分解**（目标 5 分钟，实际 14 分钟）：

| 环节 | 用时 | 性质 |
|---|---|---|
| 环境自举（doctor 三红 → launch-edge → bootstrap → doctor 四绿） | ~1 min | 含用户扫码等待，不可压缩 |
| `bskdo` 配对 bug 排查 | ~4 min | 纯工具缺陷 |
| 简介换行返工（execCommand 三连 nl=0 → 改 CDP 键盘通道） | ~2 min | 旧文档写错，照抄即踩 |
| 封面「选择封面」`button not found` → 改 `div.cover-*` | ~2 min | 纯工具缺陷 |
| 两张封面 inject + 完成 + 检测等待 | ~2 min | 平台侧检测，不可压缩 |
| 合集 | ~1 min | 正常 |
| 机检 + 发布 | ~1 min | 正常 |

**四条脚本修复（这一轮修的）**：

1. **`doctor.mjs` 登录态判据是假的** —— 旧版只看 cookie 名字在不在，于是「五张票都在但全部过期」也报绿，进去就是扫码墙。改为：①名字在**且** `expires` 未过（`nowS = Date.now()/1000`，`c.expires < 0` 当会话票放行）；②**页面级二次验证** —— 连 page target 的 WS 跑 `Runtime.evaluate`，读 `/扫码登录|请输入手机号|获取验证码/.test(document.body.innerText)` 与 `!!document.querySelector('input[type=file][accept*="video"]')`，前者真后者假即判「cookie 五张票都在，但页面是扫码墙」；③**CDP 选页按域名挑**，`tabs.find(t => t.type === 'page')` 会命中 `about:blank`（实测 6~10 个 target 里两个 about:blank），改为优先 `/creator\.douyin\.com/` → 再排除 `about:` → 最后兜底，并在「CDP 端口」一行打印当前页面路径。
2. **`bootstrap-browser.mjs` 把死票当活票注入** —— 注入前按真实时间过滤：`expires` 已过 / `session === true` / `value` 为空三类丢弃并打印「cookies: 丢弃 N 条不可用（…）」，映射时兼容 `c.expirationDate`；注入后回读单独打印 `login tickets: …`，废了就打 `login tickets: NONE（这套票已废，页面会落扫码墙 —— 需要人扫一次码）`。
3. **`launch-edge.ps1` 每次都先开一个 about:blank** —— 第 29 行默认值是 `[string]$StartUrl = "about:blank"`（我照抄了 .EXAMPLE 的写法）。改为默认直开上传页；`edgeArgs` 里去掉裸 `$StartUrl` 位置参数，改成「非空才追加」，传 `""` 就一个标签页都不开。
4. **`bskdo.mjs` 真正的根因是 `cooperate sync` 没带 session** —— 之前误判为字段取序问题（顶层 `observation_id` vs `observation.observation_id`），改完照样 `observation_required`。真因：`bsk cooperate sync` **必须带同一个 `--session <SID>`**，不带时它同步的是「bsk 认为的当前会话」，拿回的 observation_id 属于**别的 tab**，动作永远对不上。修法：从 argv 里找 `--session` 的值，透传给 sync。教训：症状是「参数都传了却一直 required」时，先怀疑同步的对象错了，而不是怀疑字段名。

**`cdp.mjs` 的 `clicktext` 也扩了能力**：原表达式只查 `document.querySelectorAll("button")`，抖音大量「按钮」其实是 `div.cover-*` + `span`。改为 `querySelectorAll("button,div,span,a,li")` 里筛 `innerText.trim() === t` 且 `offsetParent !== null`，按 `getBoundingClientRect` 面积升序取第一个（最深一层，点了会冒泡到可点容器）；失败文案从 `button not found` 改为 `no clickable element with text`，成功日志带 `tag/cls`。

**这一轮确认的 bsk 0.5.0 CLI 面**（写在 SKILL §1.4 / §1.6）：`session start` 只有 `--browser` / `--width` / `--height` / `--no-focus`，**没有 `--url`**；开页用 `tab create --session <SID> --url <URL>`；`navigate` 的 URL 是位置参数；`bsk interact` 不存在。

---

## 2026-12-08 16:30 · 第四次实测：只到发布前的纯计时（回答「到底能不能 5 分钟」）

前三次都是「连发布一起跑」，超时被归到工具缺陷上。这次把环境修好后再跑一遍，只做**上传 → 标题 → 简介 → 两张封面 → 合集 → 机检**，停在发布按钮前，看机械耗时到底是多少。

**结果：六步合计 2 分 41 秒，5 分钟目标达成。** 逐项：

| 步骤 | 耗时 | 说明 |
|---|---|---|
| doctor 四绿自检 | 0.8 s | 前置，不算六步 |
| 开会话 + tab create | 1.4 s | |
| drop 上传 51s / 5.4MB | 1.3 s | `bskdo upload --selector "div[class*=upload]" --mode drop` |
| 标题 fill | 1.3 s | |
| 简介键盘通道 305 字 / 6 段 | 17.5 s | 脚本内 120ms×6 次行间隔是硬的 |
| 横封面 inject + 完成 | 3.4 s | |
| 竖封面 开弹窗 + inject + 完成 | 4.2 s | |
| 合集 开下拉 + 选 + 集号预填 | 2.6 s | |
| 机检 | 0.9 s | 三项全绿 |
| **合计** | **2m41s** | 不含封面服务端检测等待 |

上一轮 27 分钟里，**24 分钟是工具缺陷与返工，六步本身不到 3 分钟**。

**这一轮新修的两个真 bug（都是「命令能跑但对，只是慢/找不到」型，不报错）**：

1. **`cdp.mjs` 每条命令白等 20 秒** —— `connect()` 里 `ws open` 的 `setTimeout(…, 8000)` 从不 `clearTimeout`，`send()` 里的 `T()` 超时定时器也不 `unref`。Node 的事件循环会一直等这两个定时器，进程才肯退出。实测：真实 CDP 往返 36 ms，进程寿命 20115 ms。修法：open 时 `clearTimeout`，`T()` 里 `t.unref()`。修后 **20115 ms → 86 ms**。这类「慢」不会报错，只会让整条链的每一步都变成 20 秒。
2. **`clicktext` 对任何存在的按钮都报 `no clickable element with text`** —— 定位用的是 `all.filter(function(x){ (x.innerText||"").trim() === JSON.stringify(t); })`，**回调里少了 `return`**。回调变成「求值后丢弃」，`filter` 永远拿到 `undefined`，`hit` 恒空。同一个表达式单独抽出来跑却正常（因为我抽的时候顺手补了 return），于是看起来像「选择器找不到元素」。实测弹窗里「完成」明明在 1095,689 仍报找不到。修法：`filter(function(x){ return (x.innerText||"").trim() === … ; })`。修后 310 ms 命中并点击成功。

**这一轮确认的页面事实**：

- **「谁可以看」三个选项被锁死**：`label.radio-d4zkru.disabled-Iwz49E`，`getComputedStyle` 给 `opacity:0.5` / `cursor:not-allowed`，但内部 `input[type=checkbox]` 的 `disabled === false`。程序点 `input.click()` / `label.click()` 都改不动，`data-checked` 恒为 `公开:true`。**结论：脚本无法指定可见性，一律以「公开」发出。**要私密只能发布后在内容管理里改，或人工点。
- **封面弹窗的「完成」在竖封面这一支必被 overlay 盖住**（`clicked (js) … why=overlay covers point`），横封面这一支是真实鼠标点了就过。两条路都在 `clicktext` 里自动选，调用方不用判断。
- **弹窗关掉后不要再判 `[role=dialog]` 是否还在**：竖封面点完「完成」后 `dlg` 有 0.8 s 仍为 true，随后才消失。判据用 `coverControl-*` 里竖封面缩略图 `img.src` 是否变化（`x-orig-sign` 会变），或直接读 body 里「横封面4:3 / 竖封面3:4」两块。

**用户决策（m01730）**：六步就位后问「要不要点发布」，用户答**「不发布，可以停止本轮对话了」**——不再产生第 13 集重复内容。发布耗时沿用第三次实测的 6 秒（点下去到 URL 变 `/content/manage?enter_from=publish`）。
---

## 2026-12-08 傍晚 · 第五次实测：冷启动整链计时（Edge 已彻底关闭）

用户把 Edge 优雅关掉后要求实测「从打开网址到发布前要多久」。**这一轮测出的才是真数字：42.37 秒。**
前一轮的 2m41s 是被自己的测法灌了水 —— 见下面第一条。

| # | 步骤 | 冷启动耗时 |
|---|---|---|
| 1 | 拉起 Edge + 直接开到上传页 | 1.79 s |
| 2 | bootstrap（装扩展 + 注 cookie） | 4.18 s |
| 3 | 等扩展注册 | 0.03 s |
| 4 | `bsk session start` | 0.10 s |
| 5 | `bsk tab create` | 0.09 s |
| 6 | 等上传页就绪 | 2.31 s |
| 7 | 上传 5.4 MB（`used_ref e25`） | 1.52 s |
| 8 | 等编辑页就绪 | 0.78 s |
| 9 | 取 VOM 标题 ref（`e41`） | 0.97 s |
| 10 | 填标题（18 字） | 1.35 s |
| 11 | 填简介（305 字 / 6 行 / counter 298） | 2.16 s |
| 12 | 横封面：开 + inject + 完成 | 2.77 s |
| 13 | 竖封面：开 + inject + 完成 | 2.36 s |
| 14 | 合集（示例合集 · 共11个作品 · 第12集） | 0.98 s |
| 15 | 机检（等平台做封面检测） | 20.96 s |
| | **TOTAL** | **42.37 s** |

**脚本真实消耗 21.41 s；第 15 步 20.96 s 是平台侧检测，不占人手。**

### 这一轮修的三个真 bug

1. **同一件事用工具逐条调用去测，会测出 240.49 s** —— 每条 `pwsh` 调用之间 5–16 s 的往返空档全部计入墙钟，分段读数加起来 240 秒，而把同样的步骤合进一个 `chain.mjs` 单进程跑是 42 秒。**这不是技能慢，是测法在计账。** 从此以后所有耗时口径一律走单进程计时，方法写进 `references/session-and-timing.md` §6.8，§3.5 加「口径三」。
2. **`filldesc.mjs` 和 `cdp.mjs` 有同一个定时器泄漏** —— `send()` 的 15 s 超时定时器不 `unref()`、`ws open` 的 8 s `setTimeout` 不 `clearTimeout`，每次白等到期。修法同 `cdp.mjs`：`t.unref()` + `clearTimeout` + 末尾 `setTimeout(() => process.exit(0), 50)`。**填简介 16.95 s → 2.16 s。**
3. **`filldesc.mjs` 清空不干净** —— 只用 `select range` + `Backspace` 会留残留（实测 `len=608`，预期 305）。改为 `getSelection().selectAllChildren` + `Ctrl+A`（`keyDown/keyUp`，`modifiers:2`）+ `Backspace`，回显 `len` 与预期完全相等才算过。

### 还踩了一个旧坑的新形态

4. **`launch-edge.ps1` 在 Windows PowerShell 5.1 下根本跑不了** —— PowerShell 5.1 读**无 BOM 的 UTF-8** `.ps1` 时按 GBK 解码，中文注释变乱码，把后面的字符串引号一起吃掉了，报 `Illegal character` / `Unexpected token '}'` / `The string is missing the terminator`。用 `pwsh`（7+，默认 UTF-8）跑永远不暴露，只有 `execFileSync('powershell', …)` 会踩。**修法：给脚本加 UTF-8 BOM（3492 B）。**

5. **`bsk navigate` 在已有草稿的编辑页上直接 exit 6** —— `dialog_pending (type=beforeunload)`，bsk 只报 pending、不替你接受。必须 `bsk dialog status --session <SID> --json` 取 id，再 `bsk dialog accept --session <SID> <DIALOG_ID>`；`DIALOG_ID` 是**必需位置参数**，写成 `--id` 报 `invalid_params: required arguments were not provided: <DIALOG_ID>`。

**回写位置**：`SKILL.md` §3.5（口径三）、§4 排障表 +4 行；`references/session-and-timing.md` 新增 §6.8「单进程计时法」。

**这一轮没有点发布**（用户只要计时），页面停在发布前：标题 / 简介 298 字 / 两封面真图 / 合集第 12 集 / 发布按钮 `disabled=false`。

---

| 2026-12-08 16:12 | **流程重构（不发版，只改文档）：把所有等待窗口吃满** | SKILL §2.0 新增、步骤 1/2/3、§6.1b、§6.2、§6.4；`flow.md` 步骤 -1 与步骤 1–4；三处 PowerShell 调用口径 |
| 2026-12-08 16:45 | **另一会话录制链翻车**：录制进程没匹配到页面自行退出；人在上传页与工作页之间来回 navigate 把 SPA 状态推平；渲染进程卡死，`Runtime.evaluate` / `Page.captureScreenshot` 全部 20s 超时而 `/json/list` 仍响应 | `pitfalls.md` 新增 **§8.5「CDP 也哑了怎么办」**（分层探测表 + browser 端点 `Target.closeTarget` + 三个不要做 + 根因提醒）；SKILL 新增 **§1.5b** 同名速查；SKILL 排障表 +3 行（渲染进程卡死 / target 选错 / 来回 navigate）；`scripts/cdp.mjs` 新增 `targets` / `kill` / `revive` 三个子命令（不经过 page 级 ws，哑了也能用），并把 `connect()` 的「匹配不上就随便拿第一个 page」改成严格匹配 + 歧义时报错列候选 |
| 2026-12-08 17:05 | **另一会话录屏复盘两处「做了但没生效」**：①简介末尾 `#效率工具` 无分隔符被当普通文字；②竖封面用 `[1]` 序号定位，横封面提交后漂回横封面，`inject` 报 `no input total=0` 后无断言，白等 14.4 秒「完成」恒 `none`，仍写 committed 日志 | SKILL **步骤 3 §3.1**（`#话题` 分词规则 + 末尾补分隔符 + `hash/tail/litN` 读回判据）、**步骤 4 §4.1–§4.3**（按文案挑控制块 / 开窗三判据 / `ok files=1` 硬断言 / 「横封面4:3」+「竖封面3:4」封面门）、排障表 **+2 行**；`flow.md` 新增 **§4.3a / §4.3a2**、§4.5 补封面门、备料表第 3 行补「末尾必须有换行」、发布设置表区分「添加标签控件」与正文 `#话题`；`pitfalls.md` 新增「封面与话题：两处做了但没生效」整节 |
| 2026-12-08 17:27 | **run3 录屏：话题联想浮层把横封面吞掉**。简介写完直接点封面 → 命中浮层候选「# 开发工具分享」→ `inject no input total=0` → 白等 14.7s → 最终只有竖封面没有横封面（run1 是它的镜像，丢的是竖封面） | SKILL 新增 **§3.2「打完 # 必须关掉联想浮层」**（三种收法 + `suggestRows=0` 硬判据）与 **§4.0「点封面之前 hit-test」**；步骤 3 读完补「把焦点移出输入框」前置提醒；排障表 **+1 行**；**§6.4 硬纪律 +1 条**（两道门缺一不许点）；`flow.md` 新增 **§4.2b**；`pitfalls.md` 新增 **C 节**（含 run3 完整时间轴 + 为什么与「末尾补分隔符」是两件事） |
| 2026-12-08 17:43 | **run3 vs run5 对比：上一版修法还不够准**。三个卡点都是「工具处理不到位」而非流程问题：①两块封面 className 同为 `cover-Jg3T4p`，序号 `[0]/[1]` 命中的是同一块（不是「序号会漂」，是从没有区分能力）；②话题浮层；③只看 `input[type=file]` 数量，比弹窗挂载早，判据全绿但弹窗没开。另有第四类：Edge 自己掉的 `ECONNREFUSED 9311` / `Page.enable` 超时，与流程无关 | SKILL **§4.1 重写**（父级文案认块 + 两块 `cx` 必须不同 + 弹窗三门）、**步骤 4 表重写**、坑 5 改口；**新增 §6.3b**「动作成功、状态全绿、成品缺席」四条通用判据；排障表 2 行（className 相同 / ECONNREFUSED）；`flow.md` **§4.3a 重写**；`pitfalls.md` **A 节重写**（含「漂」与「没区分能力」的区别）+ 节头扩成三处对照表 + 新增 **§8.6** 浏览器进程掉了 |

**起因**：用户问「为什么 5 分钟的任务用了 6 倍」，追完发现三个卡点里两个是工具缺陷、一个其实是排法。于是这一轮不改脚本，只改「什么时候做什么」——因为 42.37 s 的实测已经证明：**动作都不慢，时间全花在「等」上**。

**七条改动**：

1. **新增 SKILL §2.0「唯一要优化的是等待窗口，不是动作速度」** —— 主题句之后三条推论：①五样内容开会话前全部落盘定稿；②上传页只做上传一个动作，不等进度条；③封面必须等首帧，所以图必须提前在手上。收尾判据：**发现自己在上传页等进度条，或点开封面弹窗才开始想「图放哪了」，就是排错了。**
2. **步骤 1 加引用块「拖进去就别盯进度条」** —— 写明标题框和简介框在字节还在传的时候就已可写，这是链上唯一一处天然并行窗口；判断标准只有一句：「下一件要做的事依赖它吗？不依赖就往下走。」
3. **步骤 2 / 步骤 3 标题改成「上传还在跑的时候就开始填」** —— 步骤 3 明确要求内容来自事先备好的 `.txt`，不在会话里现拼。
4. **SKILL §6.1b 由「常见坑」改写为「开工前的素材清单」** —— 六行表格（视频 / 标题 / 简介 `.txt` / 横封面 4:3 / 竖封面 3:4 / 合集名）+ 备料顺序七步（含「五个文件 stat 一遍都不是 0 字节」）。原节里「简介、封面可以在流程里补」一句删除。
5. **SKILL §6.2 状态机重画** —— 顶部先 `[备料：5 件成品齐]`，上传与「填标题 / 填简介」画成**并行分支**，封面单独标注为「必须等首帧，所以是上传后第一件串行工作」。
6. **SKILL §6.4 硬纪律 +4 条** —— 不在上传页做任何创作（改文案、数字数、现裁封面、生图、等进度条，一律离页；素材不对先想能不能顶，顶不了就停手报错）；不轮询上传进度；**技能内部一律用 `pwsh` 起 PowerShell**（含 `execFileSync("pwsh", ["-NoProfile","-File", p])`），并写明宿主对 pwsh 的强制只管 DSH 自己的执行通道、不管这种 spawn。
7. **`references/flow.md` 同步** —— 新增「步骤 -1 · 备料门」（6 件表格 + stat 检查 + 为什么这一门是硬的）；步骤 1 的轮询段改成只等 URL 变化、`sleep(500)`，并删掉重复的 2000 ms 轮询块；步骤 2/3/4 各加一段排队说明，步骤 4 明确「全链唯一必须等的地方，正因为必须等所以两张图必须上传前做好」。

**顺带清掉的东西**：`SKILL.md` / `references/bootstrap.md` / `references/pitfalls.md` 里五处裸 `& "<skill>\scripts\launch-edge.ps1"` 全部改成 `pwsh -NoProfile -File "…"`（校验：bare = 0，pwsh 前缀 = 6）。`.ps1` 本身不需要改，本来就没有 `powershell` 硬编码；文件仍保留 UTF-8 BOM，双重保险。

**这一轮没有跑发布、没有产生新作品**，全部是文档改动。


| 2026-12-08 18:20 | **run6 复盘：封面「太快没传上」是假问题，真问题是出口没读回**。run6 与 run5 同段耗时几乎一致（注入 28.219 / 就绪 28.832 / 提交 31.544 对 29.399 / 30.007 / 32.746），run5 横封面是好的 → 时间不是变量。回到活页复核（9311 仍开着那次编辑页）：横 `nw=1440 nh=1079`、竖 `nw=1078 nh=1440`、`complete=true`、旁边有「封面检测通过」——**两张其实都在**，末帧看着空是页面滚下去了（`scrollY=587`，缩略图 `top=-22` 在视口上方）。真漏的是点「完成」之后那条断言只读 `location.href` 就记 `committed`：能证明没跳走，证明不了缩略图里长了图。 | SKILL §4.3 封面门补像素版 + 新增 §4.4 出口读回；`flow.md` §4.5 补像素门 + 新增 §4.5b；`pitfalls.md` 该节标题「三处」改「四处」并新增 D 节；`record.mjs` 加 `FB`/`waitCover` 助手与 `collection-verify`（备份 `.bak-readback`） |

## 2026-12-08 18:20 · run6「横封面没传上」的结论：出口没读回，不是动作太快

**先否掉「太快」**：run5 与 run6 的封面三段耗时几乎完全一致，而 run5 横封面是好的。

| 动作 | run5 | run6 |
|---|---|---|
| inject | 29.399s | 28.219s |
| done-ready | 30.007s | 28.832s |
| committed | 32.746s | 31.544s |
| 全片 | 46.079s | 44.965s |

**活页复核推翻了「丢了」的判断**：run6 收尾后端口 9311 的编辑页还在，
四个 `cover-*` 块读回来是横 `nw=1440 nh=1079`、竖 `nw=1078 nh=1440`、`complete=true`，
另有一块 `cover-check` 含「封面检测通过」。

**末帧为什么看着空**：`window.devicePixelRatio=1.5`、`innerWidth=1578`、`innerHeight=917`、`scrollY=587`。
两张缩略图 `getBoundingClientRect().top = -22`，已经在视口上方；按视口坐标裁帧当然裁不到。

**真漏洞**：`record.mjs` 点完「完成」只做 `rec("cover43-committed", { url: location.href })`。
`location.href` 未变 = 作品没被提交；它与「缩略图里有没有图」无关。
这与 A（序号定位）/ C（话题浮层）/ B（末尾分隔符）是同一个病，只是发生在**出口**：把「动作发出去了」当成「事情发生了」。

**改了什么**：

1. `record.mjs` 新增 `FB`（按父级文案挑块→读 `img.naturalWidth/naturalHeight`）与 `waitCover(kw, orient)`（12 轮 × 300ms，横 `ratio>1.2` / 竖 `ratio<0.85`）；
2. 横、竖两处 `committed` 都改成 `{ url, ok, nw, nh }`，`ok:false` 直接 `finish("blocked: cover34 thumb …")`，不许记 committed 往下走；
3. 合集点完新增 `collection-verify`：回读 `[class*="select-collection-"]` 文本，仍是「请选择合集」就报错退出；
4. `SKILL.md` §4.3 的封面门从「只读 `body.innerText` 含文案」升级为**读像素 + 宽高比**（文案是标签、`naturalWidth` 才是状态），并新增 §4.4；
5. `flow.md` 同步（§4.5 补像素门、新增 §4.5b）；
6. `pitfalls.md` 该节由「三处」改「四处」，新增 D 节，含 run5/run6 耗时表与活页复核数据。

**判据一句话**：不信「点过了 / 注入过了 / 提交过了」，只信「读回来了，且读到的值是新的」。


## 2026-12-08 19:05 · run7「还是一样的问题」：这次不是没传，是传了一张白纸

**表面更好了**：run7 的动作日志 25 条全绿，连 run6 才补的出口读回也过了 ——
`cover43-inject ok size=372672`（字节数正是那张 1440×1080 的横封面）、
`cover43-done-ready d43="ready"`、`cover43-committed {ok:true, nw:1051, nh:788}`（比例 1.33，合规）。
平台却在封面上挂了「**封面不佳 · 请勿使用截屏当封面**」，还拿它派生了一张竖封面。

**活页复核确认是纯白**：横封面缩略图 `nw=1051 nh=788`、灰度 `sd=0.05`、`mean=255`；
同页竖封面 `nw=1078 nh=1440`、`sd=33.79`（有画面）。所以这道门防的是**内容**，不是「传没传」。

**根因：按钮解禁比画面早 0.7 秒。** 逐帧读弹窗画布区灰度 sd：

| 帧时刻 | 画布区 sd | 脚本在干什么 |
|---|---|---|
| t=29.395 | 0.0 | 注入完成 0.13s，画布全白 |
| t=29.895 | 0.0 | 按钮已 ready，**就在这一刻点了「完成」** |
| t=30.099 | 2.2 | 已在填竖封面 |
| t=30.603 | 9.1 | 画布上出现「DSH 启动器 / 双击，就快了」 |

注入到出图约 1.3s，按钮 0.6s 就解禁。run5/run6 同一段耗时几乎逐毫秒相同（29.399/30.007/32.746 vs 28.219/28.832/31.544）
而它们的图都在 —— 说明这 0.7 秒窗口内画布有没有出图跟解码与主线程繁忙程度有关，**不是「太快」，不能靠调 sleep 修**。

**读像素只能走 `OffscreenCanvas`**：本页 `HTMLCanvasElement.prototype.getImageData` 是 undefined（实例上也没有），
直接调报 `TypeError: c.getImageData is not a function`；`new OffscreenCanvas(w,h)` + `drawImage` + `getImageData` 正常。

**改了什么**：

1. `record.mjs` 新增 `PIX` / `pixOf(mode, kw)` / `BLANK_SD = 3`：`mode="thumb"` 按父级文案挑 `cover-*` 块读其 `img`，
   否则取 `[role=dialog]` 里面积最大的 `img/canvas`；内部用 `OffscreenCanvas` 抽样算灰度 `sd`/`mean`（步长 400）。
2. `waitCover` 在 `nw/nh` 与宽高比之后**再过一道像素门**：`sd >= 3` 才 `ok:true`，否则 `{ok:false, blank:true, sd}`。
3. 横、竖两处 `done-ready` 循环：按钮 `ready` 后再读弹窗画布 `sd`，`sd < 3` 改记 `"blank"` 继续等，**不再拿 `disabled=false` 当放行**；
   失败时 `finish("blocked: cover43 done="+d43+" sd="+sd)`。
4. `SKILL.md` 新增 **§4.4b 白图**（含四行帧证据表、OffscreenCanvas 可用性对比、门一/门二、「读什么能证明什么」表）；
   排障表 +2 行；§6.3 验收表加「封面不是白图（像素判据）」；§6.3b 改「run1/run3/run6/run7」、加第六行与「内容这一类」段；§6.4 硬纪律 +1 条。
5. `flow.md` 新增 **§4.5c**（白图：尺寸全对、内容全白）；`pitfalls.md` 该节由「四处」改「五处」并新增 **E 节**。

**判据一句话（又长了一层）**：不信「点过了 / 注入过了 / 提交过了」，
只信「读回来了、读到的值是新的、**而且那个值里面有内容**」。

**没验证到的部分**：弹窗模式的门一无法在收尾活页复测 —— 那一版页面 `[role=dialog]` 恒为 0，
只有 `im-saas-popup-container-VRUrNR` 空壳（`input[type=file]` 有 2 个、「完成」按钮 0 个、`visibilityState=hidden`）。
门一的阈值来自 run7 帧证据，下次真跑时以 `cover43-done-ready` 记录里的 `sd` 字段为准复核。

## 2026-12-09 14:47 · 原则六从「文档里的规矩」变成「代码里的拒绝」

**起因**：2026-12-09 那次发布，从开工到发布 22 分钟，发布按钮点下去到 URL 跳转只用 17 秒 ——
中间 14 分钟是 `.tmp` 下 16 个一次性探针（probe.mjs / probe2 / probe3 / t1–t8 / tc / tc2 / tc3 / tv / boot）。
原则六在 SKILL.md 第 40–50 行写着「开工第一条动作就是写 `.tmp/publish.mjs`，不是跑 `cdp.mjs xxx` 单命令」，
连「流程不熟就在脚本里边跑边探」这句堵口的话都在，pitfalls §13 也记了一遍 —— 照样违反。

**结论**：这类问题在文档层已经没有增量空间。第三次写「不要写探针」不会改变任何行为，
所以改成在**唯一的执行入口**上拒绝。

**改了什么**：

1. 新增 `scripts/gate.mjs`（97 行）：`gateTick(cmd, port)` + `GATE_BANNER`。
   状态存 `state/gate.json`，按端口分桶：`{ n, scriptAt, lastAt, overrides, blockedAt }`。
2. `scripts/cdp.mjs` 在 `main()` 开头接门（第 250–254 行），`init` / `gate` 两条命令在这里就返回，不连浏览器。
   判据：**同一端口 45 分钟内单步命令满 3 条、且没有 `init` 过 → exit 2 拒绝执行**并打印原则六原文。
3. 不计数：`init` / `gate` / `status` / `targets` / `kill` / `revive`（浏览器掉了不算违规）。
4. 逃生口 `CDP_GATE_OVERRIDE=1` 放行一次并计入 `overrides`（有记录，不是无痕）。
5. `SKILL.md` 原则六末尾补闸门说明（含 `execFileSync("node", [CDP, "init"])` 的正确用法与「为什么是 3 不是 1」）；
   `references/pitfalls.md` §13 的判据从「事后数探针」改写成「运行时每条命令都在数」。

**为什么是 3**：一条单步命令摸不清页面，但第 4 条一定是「我该写脚本了」。

**实测（端口 9399，无浏览器，只看闸门）**：

| 动作 | 结果 |
|---|---|
| `gate`（全新） | `steps:0 scriptMode:false` |
| 连续 3 条 `url` | 全部放行（exit 1 = fetch failed，浏览器不存在） |
| 第 4 条 `page` | **exit 2** + 打印原则六原文 |
| `CDP_GATE_OVERRIDE=1` 后再来一条 | exit 1（放行），`overrides:1` 落盘 |
| 紧接着再一条 | **exit 2**（override 只放行一次） |
| `init` 后来一条 | exit 1（放行，`n` 归零） |

**没验证到的**：带真实浏览器时 `init` 之后的长时间链（十几条单步命令）没有重跑；
逻辑上 `scriptAt` 在 45 分钟内有效就一律放行，但真实链路没实测过。

**这条门的边界**：它只拦 `cdp.mjs` 单命令。绕过它的方式是直接在 run_code 里手搓 WebSocket 或写探针脚本 ——
那属于明知故犯，不在机械拦截范围内。闸门的作用不是防作弊，是**在「顺手再跑一条」的那一瞬给出阻力**。

## 2026-12-09 15:12 · 原则六补上骨架：template-publish.mjs

**用户的判断是对的**：原则六写了「要写一体化脚本」，却没给骨架。
agent 打开 `.tmp/publish.mjs` 看到的是空白，于是先跑一条命令看页面 —— 那不是准备，是违规第一步。
前面我加闸门、加延迟、加产物绑定，都是在**加阻力**；真正缺的是**降低正确动作的成本**。

**新增**：`scripts/template-publish.mjs`（21475 B / 307 行，node --check 通过）。
由五次实测跑通的 `自动发布视频skill/.tmp/publish.mjs` 改写而来，把整条链写死在里面：
上传 → 标题 → 简介（含话题浮层处理）→ 横封面 → 竖封面 → 合集 → 机检 → 发布。

**6 处 TODO（7 个常量）**：`VIDEO` / `TITLE` / `DESC` / `C43` / `C34` / `COLLECT` / `PUBLISH`。
新增 `PUBLISH` 开关（默认 `false`，停在发布按钮前，用户说「发」才改 `true`）—— 模板默认不做出不可逆动作。

**改动细节**：

- `CDP` 路径用 `fileURLToPath` 解析（不用 `URL.pathname`，本机会产出百分号编码目录），并改成同目录 `cdp.mjs`。
- 文件头第一行调用 `cdp.mjs init`，声明自己在脚本模式，不占原则六额度。
- 缺浏览器 / 缺页面时不再抛 `fetch failed` 堆栈，改为打印 `NO_BROWSER` / `NO_PAGE` 加具体启动命令，exit 3。
- `C34` 为 `null` 时跳过竖封面；`COLLECT` 为 `null` 时跳过合集，并取消对应硬断言。
- 合集改为按 `COLLECT` 关键字挑选项（原先固定点第一个）。

**SKILL.md 原则六末尾新增「抄这个文件，别从空文件开始写」**：两条命令的复制用法、7 个常量对照表、
以及「不需要先探测页面」的依据（几何全在运行时算、选择器按语义挑）。

**未验证**：模板本体只做了语法检查与无浏览器冒烟（拿到 NO_BROWSER 提示，exit 3）；
没有拿真实视频跑完整条链。要跑需要 Edge + 登录态 + 一条真实视频，约 40 秒。
## 2026-12-09 15:23 · template-publish.mjs 真机跑通（5.9 秒到发布按钮前）

起因：用户 m03919「明明就是一个脚本的事，为什么你做的想的这么复杂？」→ 上一版只给了规矩（原则六）没给骨架，
打开空文件的人只能先探页面。这一轮的任务是让模板在真机上 exit 0。

### 结果

真机 Edge 157 / 端口 9311 / 草稿已在编辑页，从开跑到达发布按钮前：**exit=0，5.9 秒**。

| 步骤 | 耗时 | 备注 |
|---|---|---|
| 标题 | 0.7s | 24 字，读回一致 |
| 简介 | 3.1s | len 247 / nl 5 / litN 0，含话题浮层处理 |
| 横封面 | 0.5s | 注入 186900B → canvas sd 71.1 → 弹窗自动关 → 缩略图 1440×1079 ratio 1.33 |
| 竖封面 | 1.4s | 注入 197927B → canvas sd 64.2 → done=ok → 缩略图 809×1080 ratio 0.75 |
| 合集 | 0.8s | 示例合集 共12个作品 / 第13集 |
| 机检 | 0.1s | 作品未见异常 |

首次跑还多一步上传 0.6s。`PUBLISH=true` 之后平台服务端还要约 20 秒做封面检测。

### 这一轮修掉的 4 个 bug（全是页面结构反直觉导致的）

1. **封面标签串横竖**：`innerText` 在封区块上是空的，标签在父级 `coverControl-XXXXXX`。
   向上找 3 层时，第 2 层同时含「横封面」「竖封面」，用它判归属必串。
   修法：只认 `up===0`（最近一层父级文本正好是精确标签），或该层文本里不含另一个封面关键字。
   `OPEN_FN` 与 `THUMB_FN` 两处都要改，只改一处就会出现「点对了块、校验读错块」。
2. **封区块选择器过宽**：`div[class*=cover-]` 会命中推荐封面列表里的 `cover-box-` / `cover-info-` / `cover-tip-` / `cover-occupy-`。
   修法：`/^cover-[A-Za-z0-9]+/` 且排除后四个关键词，宽高都 >40px。
3. **竖封面 file input 找不到**：竖封面弹窗父链里没有 `canvas` / `selectArea`（横封面才有）。
   实测 total=2，链是 `upload-btn-PdfuUv > DIV > cropUploadWrapper-Svb4Il ...`。
   修法：回退 `ins.filter(/cropUpload|upload-btn/)` 再退 `ins[0]`（原来的 `-1` 取最后一个更不可靠）。
4. **已设过封面时块内文案不含「选择封面」**：是「更换封面」/「重新上传」。
   修法：正则放宽成 `/选择封面|更换封面|重新上传/`。

### 同步更新

- `SKILL.md` 「抄这个文件，别从空文件开始写」段：补真机实测数字、行数 307→330、新增
  「页面结构里四个反直觉的事实」（封区块 innerText 为空 / cover- 前缀陷阱 / 已设过封面的文案 / 竖封面 input 父链）。
- `scripts/template-publish.mjs` 24845 B / 330 行，`node --check` 通过。

### 没验证到的

- `PUBLISH=true` 的完整发布链路没重跑（本轮按用户默认停在发布按钮前）。之前 v1 脚本实测过点击→管理页 17 秒。
- 定时发布、合集超过一页（滚动选项列表）都没覆盖。

### 追加：同草稿重跑时「完成」按钮会长期 disabled（2026-12-09 15:27）

第二次跑同两张封面时两个弹窗的「完成」都定格在 `disabled`，各等 26 秒（80×300ms 轮询上限）。
此时**平台已经把图应用上去了**：兜底检查缩略图，横 1440×1079 ratio 1.33、竖 1078×1440 ratio 0.75，都是真图。

改动：`doCover` 的「完成」等待从 25×300ms 放宽到 80×300ms；等不到时不再直接 exit 12，
先读一次缩略图，`"ok":true` 就继续（exit 12 只在缩略图也不是真图时才给）。

结果：仍是 `exit=0` 到发布按钮前，全程 54.9 秒（干净草稿 5.9 秒）。
**判成功看退出码，不看秒数**；机检里 `封面检测通过` / `暂未发现封面低质问题` 都出现了。

另外把 `CDP` 定位改成三层自动解析（`DOUYIN_CDP` 环境变量 → 同目录 → skill 安装位置），
所以复制到 `.tmp` 后不用改这一行；模板头部「5 处 TODO」的错标也一并修正为「7 个常量 / 6 处 TODO」。
