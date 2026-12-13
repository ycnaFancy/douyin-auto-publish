# 会话寿命与时间纪律

本文件记录的是一条**整链跑通、最后一步死于会话回收**的实战。
它比任何一步的操作细节都重要——因为前面每一步都「返回 ok」，人是感觉不到危险的。

---

## 1. 那次是怎么死的

时间线（2026-11-16，真机 Edge 157，专用 profile）：

| T+ | 动作 | 结果 |
|---|---|---|
| 0m | 开会话、drop 上传 film.mp4（30.02s / 1920×1080） | ✓ 9 秒后自动跳发布设置页 |
| +1m | 填标题（23 字） | ✓ 回读一致 |
| +2m | 填简介（460 字） | ✓ innerText.length = 460 |
| +6m | 横封面 4:3 drop → 点「完成」 | ✓ 弹窗关闭，「完成」生效 |
| +9m | 竖封面 3:4（CDP 注入 file input）→ 点「完成」 | ✗ beforeunload 弹窗 → 「登陆失效，请重新登陆」 |
| +11m | Page.reload | 直接落扫码登录页 |

**注意这个断点位置**：同一个 dialog 里，横封面「完成」成功、竖封面「完成」失败，中间只隔了 3 分钟。
所以不是「一开始就没登录」，而是**会话在流程中途被服务端回收了**。

---

## 2. 为什么前面毫无征兆

抖音创作者中心是 SPA：**它不会主动校验会话**。

- 页面已经加载出来的 DOM 全部还能读、还能点
- 标题、简介、封面这些是**纯前端内存态**，写进去就渲染，不发请求
- `bsk_interact` 的 ok 只代表「动作发出去了」，不代表「服务端认了」

于是会一路绿灯，直到**第一个真正写服务端的动作**才炸。那次这个动作恰好是竖封面点「完成」。

推论：**「页面看着正常」不能作为登录态判据。** 必须看 cookie，而且要在关键节点重看。

---

## 3. 判据：怎么确认登录态还活着

### 3.1 开工前（必做，只读）

```js
// CDP Network.getAllCookies —— 不要 Network.enable（会挂住）
const r = await send('Network.getAllCookies');
const names = new Set(r.result.cookies
  .filter(c => /douyin|creator/.test(c.domain)).map(c => c.name));
const need = ['sessionid','sessionid_ss','sid_tt','uid_tt','sid_guard'];
const alive = need.filter(k => names.has(k));
```

全缺 = 游客态。但**全在也不等于活着**——服务端可以随时作废一个本地仍然存在的 sessionid。

### 3.2 会话失效的现场特征（认这个，比 cookie 可靠）

任一条出现，立即停手：

- 点任何按钮后**页面开始长期转圈**（`.semi-spin-wrapper` 不消失）
- 正文出现「**登陆失效，请重新登陆**」「登录已过期」
- 原本可点的按钮集体变成 `[disabled]`（连「取消」都点不了）
- 出现 `beforeunload` 类原生弹窗（`bsk_assist({action:'dialog-status'})` 能看到 `type: "beforeunload"`）

**这时候不要刷新、不要重试、不要以为再点一次就好。** 刷新会直接把你送到扫码页，
而且草稿里只有服务端存的那部分（视频本身可能在），标题/简介/两张封面全是前端内存态，**刷新即丢**。

### 3.3 为什么 cookie 还在、服务端却说你失效

那次排查结论（按嫌疑排序）：

1. **CDP 自动化痕迹命中风控**（最可能）。这一次为了传竖封面用了
   CDP 直写隐藏 input（`DOM.setFileInputFiles`，等效现在的 L4b），另外还跑过 `Runtime.evaluate`、
   以及一次**手滑发出的** `fetch('/api/media/user/info/?_signature=')`（空签名）。
   带签名的接口被空签名探一下，是很典型的机器特征。
2. **专用 profile 长期不活跃**：只在跑任务时开，中间隔了很久，服务端会话有空闲回收。
3. `beforeunload` 弹窗只是**结果**，不是原因。

排除项：不是本地 cookie 过期（42 条仍在，`sessionid` exp≈2027-01、`sid_guard` exp≈2027-11）。

---

## 4. 时间纪律（把整链压进 5 分钟）

那次失败最直接的教训：**流程拖到了 11 分钟**。上传后每一分钟都在给风控攒证据。

硬性目标：

| 阶段 | 预算 | 说明 |
|---|---|---|
| 体检 + 开会话 | ≤ 40s | `doctor.mjs` 一把过，不要边跑边试 |
| 上传视频 | ≤ 30s | 30 秒的片子 9 秒就传完；慢说明 profile/网络有问题 |
| 标题 + 简介 | ≤ 20s | `fill` 各一次，回读一次，不做多余 evaluate |
| 横封面 | ≤ 40s | drop → 完成，一次成 |
| 竖封面 | ≤ 40s | 先 drop；topmost 失败才 CDP 注入 → 截图确认 → 完成 |
| 合集 + 集号 | ≤ 30s | 点触发器 → CSS `.collection-option`；集号自动预填，不点不收 |
| 机检 + 截图 | ≤ 20s | 读完三条判据就停 |
| **合计** | **≤ 4 分钟** | 留 1 分钟余量，绝不超过 5 分钟 |

**跨轮最贵。** 每多一轮对话就多几十秒；如果某一步卡住超过 1 分钟没有进展，
不要在同一个页面反复试——按下面的降级链走，或者干脆停手重来。

---

## 5. 降级链（越往下越脏，能用上面就别用下面）

| 层级 | 手段 | 风控暴露 | 什么时候用 |
|---|---|---|---|
| L0 | 可见拖放区 + `mode:"drop"` | 低 | **默认**。横封面、视频上传都走这条 |
| L1 | `bsk_interact` 的 click/fill/press（真实事件） | 低 | 所有可见控件 |
| L2 | CDP `Input.dispatchMouseEvent`（真实鼠标事件） | 中 | bsk 点不动的 shadow DOM 元素 |
| L3 | CDP `Runtime.evaluate` 改 React 受控值 | 中高 | 只在 bsk `fill` 完全失败时 |
| L4a | 页面内 `new File` + `DataTransfer` 赋 `input.files` + 派发 `input/change`（**首选注入法**） | 高 | 仅当竖封面 drop 报 topmost（几何遮挡）时。不发 CDP DOM 命令，2026-11-17 实测**唯一换得动画布**的做法 |
| L4b | CDP `DOM.setFileInputFiles` 写隐藏 input | **高** | 同上。**单独用不换图**：返回 `{}` 只代表 nodeId 设上了，React onChange 不触发；要么改用 L4a，要么再手写一次 `change`（本次实测手写也没生效） |

**纪律**：

- **不要为了「确认一下」去调接口。** 任何接口探针都算一次签过名的请求，
  空签名/错签名的探针是最容易被标记的行为。要看状态就读 DOM。
- **不要在 L3/L4 上做多余的事**。L4 一次注入就够，别反复注入。
- **L4a 优于 L4b**：L4a 只在页面内造 File 对象，不发 `DOM.*` 命令；L4b 会往渲染进程塞文件系统路径。
  两个都能成的时候用 L4a。
- **bsk 整体停手时不要走降级链**，那是另一回事：直接 `node scripts/cdp.mjs`，
  见 `references/pitfalls.md` §8。降级链管「单个动作失败」，停手管「整个通道失效」。
- 一次脏动作之后，**尽快完成剩下的步骤并停手**，不要继续在页面上做实验。

---

## 6. 会话死了以后怎么办

1. **停手**，截图（`bsk_inspect action:"screenshot"`），把「登陆失效，请重新登陆」这一屏存证。
2. **不要刷新**当前页面。刷了就直接跳扫码页，且草稿状态全丢。
3. 如实告诉用户：哪几步成了、哪一步没成、页面现在什么状态、服务端可能还留着草稿。
4. 让用户**扫码**。扫完不需要重开 bsk browser——同一个 profile，登录态立刻回来。
5. 重跑时**整条链重来**，不要试图「从竖封面接着做」：编辑页的标题/简介已经丢了，
   接着做只会得到一个空壳页面。

---

## 6.5 第二次试跑的时间线（成功那次 · 用于对齐预期）

2026-11-16 晚，用户扫码恢复登录后重跑，全程 **约 3 分 20 秒**（预算 5 分钟）：

| 时刻 | 动作 | 结果 |
|---|---|---|
| T+0m00s | 开 session（browser c616a97e, 1600×1000, noFocus） | ✓ |
| T+0m10s | 有「上次未发布的视频，是否继续编辑？」→ 点「放弃」 | ✓ |
| T+0m30s | `upload drop` 投 film.mp4（30.0s / 1920×1080） | ✓ 9s 后跳 post/video |
| T+0m50s | fill 标题（23 字）→ read 回读一致 | ✓ |
| T+1m05s | fill 简介（404 字）→ innerText.length 一致 | ✓ |
| T+1m40s | 横封面 4:3：点「选择封面」→ drop → 点「完成」 | ✓ |
| T+2m20s | 竖封面 3:4：点「编辑封面」→ **drop 一次成功** → 点「完成」 | ✓ |
| T+2m50s | 合集：点 @e283 → CSS `.collection-option` | ✓ 示例合集 共7个作品 |
| T+2m55s | 集号 | ✓ 自动预填「第8集」 |
| T+3m10s | 机检 evaluate 一次读全 | ✓ 未见异常 / 封面检测通过 / 可发布 |
| T+3m20s | 停手截图 | ✓ 未点发布 |

**对比第一次失败那次**：同样的步骤拖到 T+9m，在竖封面「完成」处炸。
差异不在操作，**只在总时长** —— 这就是 5 分钟纪律的全部理由。

另记：这次竖封面点「完成」后出现过约 3–5 秒按钮集体 disabled 的窗口，
但 `dialog-status` 返回 `dialogs:[]`、`evaluate` 查 `dead=false` —— **只是渲染等待，不是会话死**。
判据要合起来看：**按钮 disabled 单独出现不算死**，必须同时有「登陆失效」文案或 beforeunload 弹窗。

## 6.6 第三次试跑（同日深夜 · 返工本次暴露的两件事）

用户手动补了合集却把页面留在编辑态，我回去补横竖封面时发现：**标题、简介、两张封面全被清空了**
（`title=""`、`descLen=1`、两个按钮回到「选择封面」），只有视频和合集/集号还在。

两条必记：

1. **重进/刷新过的编辑页只剩视频 + 合集，标题/简介/封面都是前端内存态。** 每次在「补一个字段」之前，
   先一次 evaluate 把 `title`、`descLen`、`cover-tip` 全读一遍，缺什么补什么，不要假设上次填的还在。
2. **横封面报 topmost 多半是选错节点，不是几何遮挡。** 弹窗里 `@e363`（drag-area-text）、`@e376`（main-text）、
   `@e371`/`@e372`（semi-upload 外层）全部报 topmost，只有 `@e375`（`.semi-upload-drag-area` 本体）过。
   选法用 `document.elementFromPoint(中心)` 判断 `top === e || e.contains(top)`，见 flow.md §4.3。
   竖封面那次扫点结果：`[951,578,77,161]` 只有 y≈586–618 三档命中自己，
   y≈634 往下被 `container-*`/`main-*`/`buttons-*` 吃掉 → 确认是几何遮挡，才走 CDP。

## 6.7 第四次试跑（2026-11-17 晚 · **完整发布**到点下去为止）

前三次都停在发布按钮前。这次用户明确要求「发布」，于是第一次把最后一步也走完了。
墙钟锚点：横封面弹窗注入完成 **18:34**，点发布后跳到内容管理 **18:52**。

| 阶段 | 动作 | 判据 / 结果 |
|---|---|---|
| 自举 | daemon（后台 job，别 kill）+ launch-edge.ps1（port 9311）+ bootstrap-browser.mjs + doctor.mjs | doctor 四项全绿：daemon pid / 扩展 instance / CDP 9311 / 抖音已登录 42 条 cookie |
| 开会话 | `bsk session start --browser <instance> --width 1600 --height 1000 --no-focus --json` + `bsk tab create --session <SID> --url "…/content/upload" --json` | `session start` **没有 --url**；扩展重连后 instance 会变，每次现取 `bsk browsers --json` |
| 上传 | `bsk upload @e20 --mode drop --file <mp4>` | used_ref e20；**12 秒**后 URL 已到 `/content/post/video?enter_from=publish_page` |
| 标题 | @e40 textbox placeholder「填写作品标题…」 | 23 字符，计数显示 `23 / 30` |
| 简介 | `--action fill --params '{"selector":"div[contenteditable=true]","value":...}'` | used_ref=e93；CDP 复核 innerText 长度 207，末段完整未被截断 |
| 横封面 4:3 | `cdp.mjs inject canvas cover-4x3.png` → `clicktext 完成` | `ok files=1 size=186661 | ... | total=4`；3.5 秒后画布换图；点完成后再读 URL 仍是 `/post/video`（没被误提交） |
| 竖封面 3:4 | ~~真实鼠标点缩略图 **(730,650)**~~ → **2026-12-08 起改为** `evaluate` 点 `div[class*="cover-"]` 第 2 个 → `inject canvas cover-3x4.png` → `clicktext 完成` | 2.5 秒后 dialog 以「设置竖封面」开头；`ok files=1 size=159061` |
| 合集 | 现读下拉（**不沿用上次的集号**） | 唯一选项「示例合集 共8个作品」→ 选中后自动长出「第9集」 |
| 机检 | 发文助手一次读全 | 「作品未见异常」「封面检测通过 · 暂未发现封面低质问题」 |
| 发布 | `window.scrollTo(0,900)` 后读按钮 → 点 (483,813) | `disabled:false`；点下去 **同一秒** URL 变 `/creator-micro/content/manage?enter_from=publish`，无二次确认、无「发布中」 |
| 事后 | 内容管理首条 | 缩略图 `00:35`、标题、状态「**审核中**」、时间「2026年11月17日 18:52」 |

### 这次新学到的四件事

1. **平台要的横封面是 4:3，不是 16:9。** 只有 16:9 与 3:4 时得中途现做一张 4:3（1440×1080）。
   投前应备齐三件：视频本体 + 横封面 4:3 + 竖封面 3:4；16:9 在抖音这条链上用不到。
2. **抖音会自动用横封面生成竖封面**，并在弹窗里问「已基于横封面为你生成竖封面。效果不满意？→ 独立编辑」。
   自己已有 3:4 就照常注入，别用它的生成图（生图带文字排版时经常糊）。
3. **发布之后拿不到分享链接。** 点「分享」弹「当前作品状态，暂不支持查看详情数据」——审核期的平台限制。
   所以交付模板只写：标题 / 发布时间 / 状态「审核中」，不要承诺回链。
4. **本次墙钟从 18:34 到 18:52，约 18 分钟，登录态没掉。** 中间还插了「新建 4:3 封面」「改 cdp.mjs」
   两段离页工作。这不构成「5 分钟纪律可以放宽」的证据——**能一次过是因为写操作本身够快**，
   而离页的十几分钟完全是运气。纪律不变：**所有离页准备（封面、文案、封面测字数）都在开会话之前做完。**

---

## 6.8 单进程计时法（唯一可信的测法 · 2026-12-08 傍晚）

**要回答「这条链到底几秒」，只有一个测法：把整条链写进一个 `chain.mjs`，自己 `console.error` 打点，
一次 `node chain.mjs` 跑完，最后打印 `TOTAL`。**

**反面测法（会给出完全错误的结论）**：用 agent 的工具调用一条一条执行，每条 `pwsh` 调一次
`node cdp.mjs xxx`，再在中间读回结果、决定下一步。同一条链这样测是 **240.49 秒**；
改成单进程是 **42.37 秒**。差出来的 198 秒**全部是调用往返空档**（每条 5–16 s），
不是技能慢、不是网络慢、不是页面慢。这个数字一旦被当成「技能要 4 分钟」记进文档，
后面所有人都会照着一个假数字去优化。

**chain.mjs 的骨架（照抄）**：

```js
const t0 = Date.now();
let last = t0;
const mark = (name) => { const now = Date.now(); console.error(`${String(now-last).padStart(6)} ms  ${name}  (T+${((now-t0)/1000).toFixed(2)}s)`); last = now; };
// … 每一步干完立刻 mark('步骤名')
mark('total');
```

**硬要求三条**：

1. **串行、不用 await 之外的控制流**，每一步的输入用上一步的内存变量，不要落盘再读回。
2. **每个 mark 只包住一个真实动作**，不要把「准备素材」算进去 —— 素材应该是提前备好的。
3. **跑三次取中位**。冷启动第一次含系统文件缓存未命中，会比后两次慢 1–3 s。

**2026-12-08 傍晚那次冷启动的完整读数**（Edge 已彻底关闭，`session=kuio`，TOTAL **42.37 s**）：

| # | 步骤 | 耗时 |
|---|---|---|
| 1 | 拉起 Edge + 直接开到上传页 | 1.79 s |
| 2 | bootstrap（装扩展 + 注 cookie） | 4.18 s |
| 3 | 等扩展注册上（instance 出现） | 0.03 s |
| 4 | `bsk session start` | 0.10 s |
| 5 | `bsk tab create` | 0.09 s |
| 6 | 等上传页就绪（video input 出现） | 2.31 s |
| 7 | 上传 5.4 MB 视频（`used_ref e25`） | 1.52 s |
| 8 | 等编辑页就绪 | 0.78 s |
| 9 | 取 VOM 标题 ref（`e41`） | 0.97 s |
| 10 | 填标题（18 字） | 1.35 s |
| 11 | 填简介（305 字 / 6 行 / counter 298） | 2.16 s |
| 12 | 横封面：开弹窗 + inject + 完成 | 2.77 s |
| 13 | 竖封面：开弹窗 + inject + 完成 | 2.36 s |
| 14 | 合集（示例合集 · 共11个作品 · 第12集） | 0.98 s |
| 15 | 机检（等平台做封面检测） | 20.96 s |
| | **TOTAL** | **42.37 s** |

**读法**：脚本真正花的力气是前 14 步合计 **21.41 s**；第 15 步那 20.96 s 是平台服务端在检测两张封面，
期间什么都做不了，也不占人手 —— 想压这条链，只能压前 14 步，而那 21 秒里最大的一块是 bootstrap 的 4.18 s
（一次性扩展装载 + cookie 注入，压不掉，压了就得扫码）。

**冷启动 vs 热态**：热态（浏览器已开、扩展已装）省掉第 1–2 步约 6 s，其余不变。

---

## 7. 收尾清单（每次停手前过一遍）

- [ ] 页面 URL 仍含 `/content/post/video`
- [ ] 正文不含「发布中 / 已发布 / 提交中 / 登陆失效」
- [ ] 标题 `value` === 期望
- [ ] 简介 `innerText.length` === 期望
- [ ] 两个封面按钮都是「编辑封面」，分别是「横封面4:3」「竖封面3:4」
- [ ] **合集已选**：`[class*="select-collection-"]`.innerText 形如 `<合集名> 共N个作品`
- [ ] **集号已自动预填**：`[class*="sel-order-"]`.innerText 形如 `第N集`（不需要点）
- [ ] 存在文本为「发布」的 button 且 `disabled === false`
- [ ] 截图已落盘到 `<skill>\state\shots`
- [ ] **没有点过发布按钮**

---

## 8. 运行时目录

运行时资产全部收在**本 skill 自己的 `state\\` 下**，脚本从自身位置推导路径
（`<skill>/scripts/xxx.mjs` → `<skill>/state/`），**没有一处写死盘符或用户名**：

```
<skill>\state\
  edge-profile\       ← 专用 Edge profile（cookies 在这，扫一次码长期有效）
  bsk-ext\unpacked\    ← BrowserSkill 0.5.0 解包后的扩展
  cookies.json        ← 抖音 cookie 落盘（cookies.mjs dump 写这里，bootstrap 从这里注入）
  shots\              ← 截图取证（要建就建这里）
  _legacy\            ← 迁移前散在别处、已废弃的 cookie 文件，只留档不再读
```

整个 skill 目录搬到哪，这些资产跟到哪，**不需要改任何路径**。
要指到别处用环境变量覆盖：`BSK_EXT_PATH` / `BSK_COOKIE_FILE` / `launch-edge.ps1 -ProfileDir` /
`doctor.mjs --state <dir>`。

**为什么不再放 runtimes / D 盘**：

1. 资产跟 skill 分家时，skill 一搬就断链（真实踩过：D 盘的 autopilot 目录被搬走后脚本全指向空路径）。
2. 旧位置曾有一个指回用户日常 Edge User Data 的 junction，万一哪次清理命令带了 `/MIR` 或递归删除，
   会直接端掉用户日常浏览器数据。已经摘掉了，别再建回来。
3. `~/.dsh/runtimes/` 下的旧 `edge-profile`（空壳）与 `edge-bot`（被扩展 ID 拉黑）都已归档到
   `~/.dsh/runtimes/douyin-publish/_archive/`，只留档，不再被任何脚本引用。
