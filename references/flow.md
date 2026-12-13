# 主流程：逐步调用与判据

前置：§bootstrap 全部通过，`bsk browsers` 有 instance_id，会话已登录。

所有调用都带 `session`。`contextId` 从最近一次 `bsk_session({action:'sync'})` 的**顶层**
`context_id` 取；需要 `press` / 无 target 的动作时，还要顶层 `observation_id`。

---

## 步骤 -2 · 执行模型门（**开工第一件事，先于一切探测**）

**这一节是硬门：先写完 `.tmp/publish.mjs` 再跑，不许用 `cdp.mjs xxx` 一条一条交互。**

实测对照（2026-12-08，同一台机器、同一个 skill、抖音侧耗时都是 21 秒）：

| 维度 | 一体化脚本 | 手工交互 |
|---|---|---|
| 全链耗时 | **42 秒** | **13 分钟** |
| 进程 | 1 个常驻 node | 每步新起 node（冷启 1–3 秒） |
| 等待 | 轮询判据 | 固定 sleep 2–5 秒 |
| 取证 | 只在判据翻红时读 | 每步截图 + 回读 |

脚本的固定骨架（照抄，不要改成一条条命令）：

1. **一次连接**：`fetch /json/list` → 挑 `creator.douyin.com` 的 page → 开 ws → `send()` / `ev()` 两个封装，全程复用。
2. **一次探测**：一条 `ev()` dump 全量几何（控件 rect、className、父链、file input 序号与父链），要探的东西**一次问完**。
3. **等待一律轮询**：`for (let k=0;k<N;k++){ if (ok) break; await sleep(200); }`，不要 `await sleep(3000)` 赌渲染。
4. **判据绿了就往下写**，不截图、不 readback；只有判据翻红才 `Page.captureScreenshot` 存证并 `finish('blocked: …')`。
5. **抖音侧真正要等的只有进度条**（上传转码），其余步骤都是毫秒级 —— 别给它配 3 秒 sleep。

**这一条没有豁免情形**：不以「只跑一次」「流程不熟」「bsk 太慢」为理由走交互式。
流程不熟就在脚本里边跑边探，把探到的几何写回脚本常量。
对照数据与 CDP 直塞上传的命令链见 `references/pitfalls.md` §11。

---

## 步骤 -1 · 备料门（**没有这一节，后面全是返工**）

开会话之前，这五件 + 一个合集名必须是**已经落盘的成品**。逐条 `fs.statSync` 一遍、都不是 0 字节才开会话。

| # | 件 | 形态 | 检查 |
|---|---|---|---|
| 1 | 视频 | 本地 mp4，横屏 1920×1080 | `stat` 有、> 1 MB |
| 2 | 标题 | 一行字符串 | 字数 ≤30（UTF-16 计） |
| 3 | 简介全文 | **`.txt` 文件**，真 UTF-8、段落用真换行；含 `#话题` 时**文件末尾必须有一个换行** | 字节数 > 0、字数 120–300、段落数已数过、`#` 数量已知 |
| 4 | 横封面 | 本地 png，**4:3**（如 1440×1080） | `stat` 有、约 150–200 KB 最稳 |
| 5 | 竖封面 | 本地 png，**3:4**（如 1080×1440） | 同上 |
| 6 | 合集名 | 字符串（现存合集之一） | 已在 5.1 的下拉清单里读到过 |

**为什么这一门是硬的**：抖音这条链有 5 分钟会话寿命。在上传页现写文案、现做封面，
等于拿「还没被回收的登录态」去换「本来一分钟就能在离页做完的活」。2026-11-17 那次离页 18 分钟没掉登录态是运气，不是余量。

---

## 步骤 0 · 开会话

```js
const s = await bsk_session({
  action: 'start',
  browser: 'ea561327',              // bsk browsers 给的 instance_id
  url: 'https://creator.douyin.com/creator-micro/content/upload',
  width: 1600, height: 1000,
  noFocus: true
});
// → { sessionId: 'mmil', tabId: 230597351 }
```

`sessionId` 是随机四字母，不要硬编码，每次读返回值。

---

## 步骤 1 · 上传视频

**先 sync 拿 contextId，再上传。**

```js
const sync = await bsk_session({ action: 'sync', session });
// 从 observation 里找上传区的 ref（accept 含 video/* 的 file input 附近的 drop 区域）

await bsk_interact({
  action: 'upload',
  session,
  target: '@e20',                    // 可见的拖放区 ref
  mode: 'drop',                      // ← 必须 drop
  files: ['<VIDEO_PATH>'],
  contextId: sync.context_id
});
```

**为什么必须 drop**：

- `target: 'input[type=file]'` → `The pointer target is covered or unavailable; synchronize before clicking`
- 即使定位到具体 file input ref 也可能因为不可见而被拒

**成功返回**：`{ session, tab_id, used_ref, file_names }]。

**自动跳转**：约 3–8 秒后 URL 变为
`https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page`。
等到这条 URL 就够了 —— **不要等进度条 100%、不要等「上传成功」文案**。URL 一变，标题框和简介框就能写，
而此时视频字节往往还在背后传；立刻去做步骤 2、3，把这段窗口吃满。

```js
// 只等 URL 变，等到了就往下走
for (let i = 0; i < 30; i++) {
  const t = await bsk_inspect({ action: 'observe', session });
  if (String(t.url || '').includes('post/video')) break;
  await sleep(500);
}
```

### Intent WAL 阻断

若前一次 upload 以「不确定副作用」结束，之后**所有** mutating action 都会被拦：

```
mutating action blocked: prior tool.upload on selector:input[type=file] (files=1)
(operation op-<uuid>) ended with an uncertain side effect
```

**修复（唯一正解）**：

```js
await bsk_session({ action: 'sync', session, settle: true });
// 该 op 被标 RECONCILED（reconciled_by=cooperate_sync），然后可继续
```

不要反复重试同一个 upload —— 每次重试都在 WAL 里再留一条 uncertain。

---

## 步骤 2 · 标题（**上传还在跑的时候就开始填**）

视频字节还在背后传的时候，这一步已经可以做了。别等进度条。

```js
await bsk_interact({
  action: 'fill', session,
  target: 'input[placeholder*="作品标题"]',
  value: '改个文件夹名，工作区就失效了？',
  contextId
});
```

**读回校验**：

```js
const r = await bsk_inspect({
  action: 'read', session, contextId,
  selector: 'input[placeholder*="作品标题"]',
  readFields: JSON.stringify([{ key: 'title', read: 'value' }])
});
// r.items[0].values.title 应等于你填的值
```

placeholder 原文是「填写作品标题，为作品获得更多流量」，所以 `[placeholder*="作品标题"]` 能命中。

`valueLength` 按 **UTF-16** 计，中文一字算 1，与字数基本一致。

---

## 步骤 3 · 简介（同样在上传期间填）

简介是 `contenteditable` 富文本。这一步是整条链上最"慢"的手工动作（逐行键盘通道），
所以更要和上传并行——上传窗口往往正好够它跑完。**内容必须来自事先备好的 `.txt`**（步骤 -1 第 3 件），
不要在会话里现拼字符串。

**错误做法**（会报错）：

```js
target: '@e40'   // 指向显示「作品描述」的 button
// → fill requires an enabled text input, textarea, date/time control,
//   or contenteditable editing host; target the editor root
//   rather than an internal paragraph or span
```

**正确做法**：

```js
await bsk_interact({
  action: 'fill', session,
  target: 'div[contenteditable=true]',
  value: '<简介全文>',
  contextId
});
```

**校验**：`div[contenteditable=true]`.innerText.length，注意开头会带一个 `\u200b`（零宽空格）+ 换行。

上限 1000 字（页面计数 `N / 1000`）。**120–200 字**是抖音简介的舒适区。

### 3.1 换行专用通道（简介超过一行就必须走这条，2026-12-06 实测）

`bsk fill --value` 经过 pwsh → CLI 两层之后，**多行文本里的换行会变成字面字符 `n`**。
症状是页面上看到一长条里夹着 `n`，或者 `innerText` 里出现 `hasBacktick:true` 且 `idx` 出现一串等距位置。

**判据（一次 evaluate 查清，别靠肉眼）**：

```js
(()=>{const t=document.querySelector('[contenteditable=true]').innerText;
  return JSON.stringify({len:t.length, nl:(t.match(/\n/g)||[]).length, litN:(t.match(/\\n/g)||[]).length});})()
```

`litN > 0` 就是脏了。`nl` 应该等于你简介里的**段落数 − 1**（四段 → 3~9 个，含段落间空行）。

**正解（2026-12-08 修正）：走 CDP 键盘通道，逐行 `Input.insertText` + 真回车。**

⚠️ 2026-12-08 实测：下面 2026-12-06 记的 `execCommand` 三连**已经不再产生换行** ——
`len=293` 但 `nl=0`、`<br>` 数 0，全挤成一行。再叠 `insertLineBreak` / `insertHTML '<br>'` 也是
`nl=0`、`brCount=0`。这个编辑器是 ace 富文本，段落只能靠**真实回车事件**产生。

四步：

1. 简介全文写成真 UTF-8 文件 `<工作区>\.tmp\desc.txt`，**不要从代码里拼字符串传**；
2. 读回全文，按 `\n` 切成行数组；
3. **写之前先清空**：聚焦编辑器 → `Input.dispatchKeyEvent` 发一次 `Backspace`
   （只选 range 再 `execCommand('delete')` **清不干净** —— 实测残留 292 字，最后 len 变 595，内容写两遍）；
4. 逐行 `Input.insertText({ text: line })`，行间发**回车三段**（间隔 120ms）：
   `keyDown` → `char`（`text: '\r'`）→ `keyUp`，三段都带 `windowsVirtualKeyCode: 13`。

```js
// 骨架（细节见 .tmp/filldesc.mjs 的实现，纯 CDP，不经 bsk）
await send('Input.insertText', { text: line });
await send('Input.dispatchKeyEvent', { type:'keyDown', windowsVirtualKeyCode:13, nativeVirtualKeyCode:13, key:'Enter', code:'Enter' });
await send('Input.dispatchKeyEvent', { type:'char',    text:'\r', windowsVirtualKeyCode:13, nativeVirtualKeyCode:13, key:'Enter', code:'Enter' });
await send('Input.dispatchKeyEvent', { type:'keyUp',   windowsVirtualKeyCode:13, nativeVirtualKeyCode:13, key:'Enter', code:'Enter' });
```

2026-12-08 实测结果：`{"len":595,"nl":6,"litN":0,"counter":"588"}` —— 页面计数 588/1000、7 个段落、内容正确。
（len 595 是因为第 3 步清空之前有残留，判据只看 `nl` 与 `litN`。）

**2026-12-06 的旧法（留档，遇到编辑器又换实现时可回退试一次）**：`el.focus()` →
`document.execCommand('selectAll')` → `document.execCommand('delete')` → `document.execCommand('insertText', false, TEXT)`，
当时 `len=296, nl=9, litN=0`。

**不要用 `el.innerText = ...` 或 `el.textContent = ...`** —— React 受控组件不会同步，页面计数不更新、发布时丢内容。

---

## 步骤 4 · 封面（两张，顺序不能反）

> **这一步是全链唯一"必须等"的地方**：视频没解出首帧，封面弹窗里就没有画布可注入。
> 但也正因为它必须等，**两张图必须在上传之前就做好**（步骤 -1 的第 4、5 件）。
> 一旦点开弹窗才发现要现裁图、现调尺寸，就是拿会话寿命换手工活 —— 立刻停手，让用户离页补。

### 4.1 打开弹窗

**「选择封面」不是 `<button>`**（2026-12-08 实测：页面上真实节点是 `div.cover-Jg3T4p` 两个 /
`div.filter-k_CjvJ` / `div.title-wA45Xd`，没有一个是 button）。`cdp.mjs` v2.2 起 `clicktext` 能命中 `div`，
但这一处仍**推荐直接 `eval` 点 `div.cover-*`**：不用管文案是「选择封面」还是「编辑封面」，一次点击 0 重试。

一条命令开弹窗，0 重试：

```js
// cdp.mjs eval
[...document.querySelectorAll('div[class*="cover-"]')][0].click()   // [0] 横封面，[1] 竖封面
```

判据：`document.querySelector('[role=dialog]')` 的 innerText 含「设置横封面 设置竖封面 … 横封面预览（4:3）」。
类名带 hash 会变，先 `cdp.mjs eval` 现读一次 `[...document.querySelectorAll('div[class*="cover-"]')].map(e=>e.className)` 再点。

弹窗结构：

```
[设置 横 封面] [设置 竖 封面]        ← 两个 tab
[AI封面] [模板] [贴纸] [标题] [文字] [滤镜]
上传封面
  点击上传文件或拖拽文件到这里        ← 可见 drop 区
封面检测
横封面预览（4:3）
[完成]
```

### 4.2 为什么不能用 file input

弹窗里藏着若干个 `input[type=file]`，class 是 `semi-upload-hidden-input` /
`semi-upload-hidden-input-replace`，`accept="image/png,image/jpeg,image/jpg,image/bmp,image/webp,image/tif"`。

- CSS 选择器 `'[role=dialog] input[type=file]'` → `selector matched N elements; use a VOM ref or a narrower selector`
- 定位到具体那个 → `element not visible (no content quads, box model, or visible descendant bounds)`

**两条链的实际结构（2026-11-17 实测，1600×1000 视口，```[...document.querySelectorAll('input[type=file]')]``` 分类读出）**：

| 索引 | 父链 | 作用 |
|---|---|---|
| `0` / `1` | `semi-upload → list-Ldrppp → container-Xnz3EO → topbar-ASchSL`（正常态 + `-replace` 态） | 缩略图位，换不了画布主图 |
| `2` / `3` | `semi-upload.upload-BvM5FF → container-ZxaV9h.upload-ZOJTUA → container-qVqwfQ → selectArea-BCIYQD → main-DAkOod`（正常态 + `-replace` 态） | **画布主图走这条** |

另有页面级 `upload-btn-input-*`（视频那个，accept 含 `video/mp4`）。

**注（2026-11-17 晚修正）**：旧版本让「取 `selectArea-*` / `main-*` 链上的**最后一个**」，
在那次 4 个 input 的弹窗里最后一个 = index 3 = `-replace` 替换态，画布主图其实在 **index 2**。
**父链是唯一判据，序号不是。** 现成脚本已经内置这条判据：

```powershell
node "<skill>\scripts\cdp.mjs" inject canvas <COVER_4X3>
# → ok files=1 size=186661 | picked=semi-upload.upload-BvM5FF > ... | total=4
```

返回串里 `picked=` 是真正被写的那条父链、`total=` 是弹窗内 input 总数 —— 两个都读一眼再往下走。

一次读全的探针（替代逐个数）：

```js
(() => {
  return JSON.stringify([...document.querySelectorAll('input[type=file]')].map((e, i) => {
    const q = e.getBoundingClientRect();
    return { i, vis: !!(q.width && q.height),
             r: [Math.round(q.x), Math.round(q.y), Math.round(q.width), Math.round(q.height)],
             accept: (e.getAttribute('accept') || '').slice(0, 24),
             chain: [e.parentElement, e.parentElement && e.parentElement.parentElement]
                      .map(p => p ? (String(p.className || '').split(' ')[0] || p.tagName) : '-') };
  }));
})()
```

### 4.3 横封面：首选 `cdp.mjs inject canvas`，drop 作备选

> **2026-11-17 晚实测（含完整发布那次）**：横竖两张都是 `inject canvas` 一次成功、0 重试。
> 当时 hit-test 结果：右侧大拖放区 `[902,527,54,112]` → `ok:false`（top=`main-*`），
> 左侧小方块 `[447,543,30,39]` → `ok:true`（那是缩略图那条链，不是画布）。
> 也就是说：**drop 可行的那块并不是要的那块**，这时继续追 drop 只会绕圈。
>
> ```powershell
> node "<skill>\scripts\cdp.mjs" inject canvas "<COVER_4X3>"
> # → ok files=1 size=186661 | picked=semi-upload upload-* > container-* > ... | total=4
> node "<skill>\scripts\cdp.mjs" clicktext 完成      # 回 REFUSED 就等 3 秒重跑
> node "<skill>\scripts\cdp.mjs" url                # 判据：仍含 /content/post/video
> ```
>
> **规则**：先 hit-test；如果「中心点命中自己」的那块是缩略图链（父链含 `list-*`/`topbar-*`），
> 直接走 `inject canvas`，不要为了用 drop 去点一块错的区域。下面是 drop 走法，保留给「拖放区真的可命中」的页面版本。

```js
// 横封面（默认就在这个 tab）—— target 必须是下面 hit-test 里 ok:true 的那块
await bsk_interact({ action:'upload', session, target:'<ok:true 的 .semi-upload-drag-area ref>', mode:'drop',
                     files:['<COVER_4X3>'], contextId });
// 出现「完成」按钮，点它
await bsk_interact({ action:'click', session, target:'<「完成」按钮 ref>', contextId });
```

**弹窗里有多个文本一模一样的节点（「点击上传文件或拖拽文件到这里」），但只有一个是真能接 drop 的。**
选错的典型报错就是 `file-drop target is not the topmost element at its action point`。
第三次试跑（2026-11-16 晚）实测：`@e363`（drag-area-text）、`@e376`（drag-area-main-text）、
`@e371`/`@e372`（semi-upload-drag-area / semi-upload 外层）全部报 topmost，只有 **`@e375`**（`.semi-upload-drag-area` 本体）过。

**`__covA` 重贴标签法（2026-11-17 实测，最省事的一条）**

VOM ref 难挑时，不要在几十个 ref 里找——**自己给目标元素贴一个 id，然后用 CSS 选择器当 target**：

```js
// 1) 找出所有 class 含 upload 的元素里，可见且中心点命中自己的那个，贴 id
const r = await ev(`(() => {
  const cands = [...document.querySelectorAll('[class*="upload"]')];
  for (const e of cands) {
    const q = e.getBoundingClientRect();
    if (!q.width || !q.height) continue;
    const top = document.elementFromPoint(q.x + q.width / 2, q.y + q.height / 2);
    if (top && (top === e || e.contains(top))) {
      e.id = '__covA';
      return 'hit ' + (e.className || e.tagName).toString().slice(0, 40)
             + ' rect=' + [q.x, q.y, q.width, q.height].map(Math.round);
    }
  }
  return 'none';
})()`);
// 本次命中 semi-upload，rect [301,601,43,56]（就是 k=0 那个缩略图方块的中心）
```

```powershell
# 2) 直接拿这个 id 当 drop target
& bsk upload '#__covA' --mode drop --file '<COVER_4X3>' --json
# → used_ref e110, file_names ['cover-4x3.png']
```

> **hit-test 的经典反例**：同一轮里，`.semi-upload-drag-area` 有两处，
> `[447,543,30,39]` 中心 `ok:true`，`[902,527,54,112]` 中心 `ok:false`（top = `main-DAkOod`）。
> 也就是说**右侧那个大大的拖放区反而被盖住了，左侧工具栏的小方块才是能接的**——跟直觉完全相反。
> 所以判断标准只有一个：中心点 `elementFromPoint` 是否 `=== e || e.contains(top)`。

**别猜序号，用一次 hit-test 选出来**（这套写法对横竖两个 tab 都适用）：

```js
// 候选：弹窗里所有 .semi-upload-drag-area
const r = await bsk_interact({ action:'evaluate', session, contextId, unverified:true, expression:`(()=>{
  return JSON.stringify([...document.querySelectorAll('.semi-upload-drag-area')].map(e=>{
    const q=e.getBoundingClientRect();
    const top=document.elementFromPoint(q.x+q.width/2, q.y+q.height/2);
    return { r:[Math.round(q.x),Math.round(q.y),Math.round(q.width),Math.round(q.height)],
             ok: !!top && (top===e || e.contains(top)),      // 中心点真的落在自己身上才算能接 drop
             top: top ? (top.className||top.tagName).toString().slice(0,32) : null };
  }));})()` });
```

再拿 `ok:true` 那块的矩形，去 VOM 里找同 class、同坐标的 ref（`bsk_inspect({action:'read', selector:'.semi-upload-drag-area'})`），
第三次试跑横封面的结果就是：`[447,543,30,39]` 的中心落在 `wrap-*`（`disabled-*` 包裹层）→ `ok:false`；
`[902,497,54,112]` 的中心落在 `semi-upload-drag-area-main-text`（后代）→ `ok:true` → `@e375` 一次过。

> ref 每轮都会重排：第一次试跑是 `@e113`/`@e114` → 完成 `@e116`，
> 第二次试跑是 `@e117`/`@e118` → 完成 `@e120`，第三次是 `@e375` → 完成 `@e365`。
> **永远现 sync 现取，别抄数字；选法看 hit-test，不看序号大小。**

### 4.2b 点封面之前：先收话题浮层，再过 hit-test（**2026-12-08 实测新增**）

**症状**：简介写完直接滚到封面区点缩略图，动作照常执行、日志照常记录，但弹窗没开；
`inject` 回 `no input total=0`，白等十几秒仍是 `none`，最后一张封面都没有。

**成因**：打 `#xxx` 时弹出的**话题联想浮层**会一直盖到「设置封面」的缩略图上。
run3 实况：t=24.86 简介写完 → t=26.745 点 `(597,625)` 期望命中横封面 → 实际命中「# 开发工具分享」
（浮层里那一行刚好落在这个坐标）→ 弹窗根本没开 → 横封面丢失，只有竖封面成功。

**注意：这跟「简介末尾补分隔符」是两件事。** 补分隔符解决「标签不被平台认领」，
浮层是输入期间弹的，末尾有没有分隔符无关。打完就点封面，它一定还开着。

#### ① 收浮层（按顺序试，第一个生效就停）

```js
// a. 点到简介框以外 —— 最稳，不改正文
document.querySelector('input[placeholder*="作品标题"]').click()
// b. 或者直接丢焦点
document.activeElement && document.activeElement.blur()
// c. 最后一招：Escape（可能报 strict observation changed，属正常）
```

#### ② 判据：浮层候选行必须归零

```js
(() => {
  const t = document.body.innerText;
  return JSON.stringify({
    suggestRows: (t.match(/^#\s+/gm) || []).length,        // 行首「# 」
    heatLines:   (t.match(/\d+(\.\d+)?万?$/gm) || []).length
  });
})()
```

`suggestRows` **必须是 0**。不是 0 就重试或停手，**不许往下点封面**。

#### ③ hit-test：坐标上真的是缩略图吗

```js
((x, y) => {
  const el = document.elementFromPoint(x, y);
  if (!el) return JSON.stringify({ hit: 'blocked', tag: 'none' });
  const cover = el.closest('div[class*="cover-"]');
  return JSON.stringify({ hit: cover ? 'ok' : 'blocked', tag: el.tagName,
                          cls: String(el.className || '').slice(0, 60) });
})(COORD_X, COORD_Y)
```

`hit:'ok'` 才点。`blocked` = 有东西盖着，先回 ① 收浮层再重新取坐标，不要硬点。

### 4.3a 横/竖封面怎么定位（**2026-12-08 run3→run5 实测：两个块 className 一模一样，序号无效**）

两个封面控制块的 className **完全相同**（实测同为 `cover-Jg3T4p`）。所以：

```js
// 错法一：按序号 —— [0] 和 [1] 命中的是同一块，打开的是横封面那扇窗
[...document.querySelectorAll('div')].filter(e => /^cover-[A-Za-z0-9]+$/.test(e.className))[1]
// 错法二：只读块自己的 innerText —— 块内可能没有文案，或者两块文案一致
```

run3 的 `inject` 回 `no input total=0`，就是这条的直接后果：打开的那扇窗里没有画布主图 input。

**正解（run5 用它跑通）：往上找父级文案，按「横封面4:3」/「竖封面3:4」认块。**

```js
// 每个 cover-* 块 + 向上 4 层内找到的文案 + 它自己的中心坐标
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

判据三条，缺一即停：

1. 含「横封面」的块、含「竖封面」的块**各命中且只有一个**；
2. 两块 `cx` 必须不同 —— 相同就说明又拿到同一个块了；
3. 点之前拿 `cx/cy` 走 §4.2b 的 hit-test，`hit:"ok"` 才点。

**挑不到或命中多个就是停手信号，不要退回序号硬点。**

**开窗后三道门，缺一即停**（`cover34-open` 之后立刻查）：

```js
(() => {
  const d = document.querySelector('[role=dialog]');
  const done = d && [...d.querySelectorAll("button")].some(b => b.innerText.trim() === "完成");
  const ins = d ? [...d.querySelectorAll('input[type=file]')] : [];
  return JSON.stringify({ dialog: !!d, doneBtn: !!done, fileInputs: ins.length });
})()
```

`dialog` 与 `doneBtn` 必须 true，`fileInputs` **必须 > 0**。任一不满足 = 进错窗或弹窗没起来，当场停。

**为什么不能只看 input 数量**：那些 `input[type=file]` 比弹窗挂载更早出现在 DOM 里，
只看它会「判据全绿、弹窗还没开」—— 旧版就是这么把 `inject` 打在空气上的。
门里必须有一条证明「弹窗真的在」的判据。

### 4.3a2 inject 失败不许静默跳过（2026-12-08 实测：白等 14.4 秒仍 `none`）

`inject canvas` 返回 `no input total=0` / 超时 / 任何非 `ok` 开头的串，都是**这一步没做**，不是「等一会儿就好」。

- **不要继续等「完成」**：画布没换图，按钮永远不会 ready（实测 24 轮 × 600ms = 14.4 秒，状态恒为 `none`）；
- **不要继续往下走**：会得到一张没有竖封面的片子，而且日志里看不出来（`real-run1` 就是写了条 `cover34-committed` 盖住了事实）。

判据链必须一路绿：`ok files=1 size=…` → 画布换图 → 「完成」ready → 点完成 → `location.href` 仍是 `/content/post/video`。

### 4.3b 竖封面：优先 drop，被遮挡时才走 CDP

切到竖 tab 之后同样有几个「点击上传文件或拖拽文件到这里」。**先 hit-test，再决定用 drop 还是 inject canvas**：

- hit-test 里 `ok:true` 的那块**父链含 `list-*`/`topbar-*`** → 它是缩略图位，不是画布主图 → **直接 `inject canvas`**，别用 drop。
- hit-test 里 `ok:true` 的那块**父链含 `selectArea-*`/`main-*`** → 它就是要的画布拖放区 → drop 一次。

历史记录：2026-11-16 第二次试跑 drop 一次成功（`used_ref` 命中第一个拖放区）；
同日晚第三次试跑竖 tab 的 `.semi-upload-drag-area`（77×161 @951,578）中心点被盖住，drop 报 topmost；
2026-11-17 晚完整那次，两个 tab 的 `ok:true` 都落在缩略图位，于是两张都走 `inject canvas`，各一次成功。

**只有 drop 报 topmost 失败时**，才是几何遮挡 —— 2026-11-16 第一次试跑就是这种：

```
.semi-upload.upload-<hash>        77×48  @ (951, 535)   ← 上传方块
  div.tools-<hash>               597×22  @ (505, 541)   ← 浮在上面的图片工具条
```

上传方块的中心点 (989, 559) 落在工具条腹地里；只有方块**下部**（y ≈ 581）还能命中
`.semi-upload-drag-area-main-text`。bsk 的 drop 走元素可见中心点判定，
这时换哪个 ref 都会命中工具条。

**兜底（L4）：走 CDP 直写那个隐藏的 file input。** 这是全流程唯一需要 CDP 的环节，
只在 drop 已经失败之后用，不要一上手就用它 —— 它是脏动作，多一次就多一份自动化痕迹。

> **2026-11-17 关键修正：`DOM.setFileInputFiles` 单独用不够。**
> 它返回 `result: {}` 只代表 nodeId 被设置成功，**React 的 onChange 不触发，画布不换图**（实测截图无变化）。
> 必须再补一次页面内的真 File 赋值。两条路线，**优先 ①**。

```js
// ① 正解：page 内构造 File + DataTransfer，赋给 input.files，再派发 input/change
//    取谁：父链含 selectArea-* / main-* 的那个（不要取最后一个 —— 4 个 input 时最后一个是 -replace 态）
//    现成脚本等价于：node scripts/cdp.mjs inject canvas <COVER>
const b64 = fs.readFileSync('<COVER>').toString('base64');
const r = await ev(`(() => {
  const ins = [...document.querySelectorAll('[role=dialog] input[type=file]')];
  const chain = e => { const a = []; let p = e.parentElement; for (let i = 0; i < 6 && p; i++, p = p.parentElement) a.push(String(p.className || '').split(' ')[0] || p.tagName); return a.join('>'); };
  const el = ins.find(e => /selectArea|main|canvas/.test(chain(e)));
  if (!el) return 'no canvas input (total ' + ins.length + ') | ' + ins.map(chain).join(' || ');
  const bin = atob(${JSON.stringify(b64)});
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const f = new File([arr], '<FILE_NAME>', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(f);
  el.files = dt.files;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok files=' + el.files.length + ' size=' + f.size;
})()`);
// 期望 "ok files=1 size=188995"；3 秒内画布换成目标图，右侧预览同步

// ② 次选：DOM.setFileInputFiles 之后再手写一次 change（本次这样做没换图，① 才生效）
await send('DOM.enable');
const { result: { root } } = await send('DOM.getDocument', { depth: -1, pierce: true });
const { result: { nodeIds } } = await send('DOM.querySelectorAll', {
  nodeId: root.nodeId,
  selector: '[class*="semi-upload"][class*="upload-"] input[type=file]',
});
await send('DOM.setFileInputFiles', { nodeId: nodeIds[nodeIds.length - 1], files: ['<COVER_3X4>'] });
await ev(`document.querySelectorAll('[role=dialog] input[type=file]')
             .forEach(e => e.dispatchEvent(new Event('change', { bubbles: true })))`);
```

**2026-11-17 晚实测（完整的端到端跑通）**：横 `cover-4x3.png` 186661B、竖 `cover-3x4.png` 159061B，
两条各一次 `cdp.mjs inject canvas` 都成功（`ok files=1 size=186661/159061`，`total=4`），
3.5 秒内画布换图、右侧预览比例同步。**比自己找 drop 区快得多，也更稳。**

> base64 直接拼进 expression 可行（188995 字节 → 约 252KB 的 b64），没有长度墙；
> 但表达式里**不能出现未转义的双引号** —— pwsh/CLI 会双层吞掉，`bsk evaluate` 报
> `invalid_params: unexpected argument ... found`。用单引号或 `JSON.stringify` 拼。

**「完成」按钮（CDP 版）**：`[...dialog.querySelectorAll('button')].find(b=>b.innerText.trim()==='完成').click()`
—— `el.click()` 对按钮生效；对缩略图不生效（见 4.3c）。

**同一轮内**截图确认预览区已经渲染成目标比例，再点「完成」。这一步不要跨轮、不要等——见 `references/session-and-timing.md`。

### 4.3c 两个 tab 怎么切（**2026-12-08 修正：`el.click()` 可以，比真实鼠标稳**）

tab 头部那两个 `设置 横 封面` / `设置 竖 封面` 文本节点点不动（点了没反应、或弹 promo 卡住）。
真正可点的是**封面缩略图容器**（2026-11-17 时类名是 `.coverControl-<hash>`，2026-12-08 实测已改成
`div.cover-<hash>` —— 类名会随改版变，选之前先现读一次）：

```
[0] 横  160×147 @ (517, 565)
[1] 竖   90×147 @ (685, 565)     // 2026-11-17 实测浮动到 (685, 457)，每次布局会动几像素
```

点第 2 个 → dialog 标题变成「设置 竖 封面 …」，预览区出现 `竖封面预览（3:4）`，此时才算切了 tab。

> **两条路都通，优先用 `el.click()`（2026-12-08 实测）**：在 evaluate 里对
> `[...document.querySelectorAll('div[class*="cover-"]')][1]` 直接 `.click()`，一次成功、0 重试。
> 2026-11-17 记的「`el.click()` 无效」针对的是 `.coverControl-*` 这个类名 —— 抖音改版后类名是
> `div.cover-<hash>`，「选择封面」也是它（见 §4.1 的坑 5）。类名先现读一次再点。
>
> 真实鼠标事件仍可用作兜底（CDP `Input.dispatchMouseEvent` 三段：moved → pressed → 60ms → released）：
>
> ```js
> await send('Input.dispatchMouseEvent', { type:'mouseMoved', x, y });
> await send('Input.dispatchMouseEvent', { type:'mousePressed',  x, y, button:'left', clickCount:1 });
> await new Promise(r => setTimeout(r, 60));
> await send('Input.dispatchMouseEvent', { type:'mouseReleased', x, y, button:'left', clickCount:1 });
> // 竖封面实测坐标：(730,530)、(730,650) 两次都成 —— 随布局浮动，别当常量
> // 判据：2.5 秒后 dialog 内文字以「设置竖封面」开头
> // 缺点：坐标每次布局会飘几像素，2026-12-08 之后统一改用上面那条 el.click()
> ```
>
> 现状排查法：`node scripts/cdp.mjs click 730 650` → 再 `node scripts/cdp.mjs dialog`。
> `click` 现在会自动先把 `browser-skill-overlay` 置 `pointer-events:none`（见 4.3d）。

### 4.3d 点了没反应的两个新元凶（2026-11-17 晚实测，都踩过）

**① `browser-skill-overlay` 吃掉鼠标事件。**

BrowserSkill 扩展会往页面注入一个自定义元素 `<browser-skill-overlay>`，铺在右侧那块，
用来承载它自己的面板。它**没有 `pointer-events:none`**，所以：

```js
document.elementFromPoint(1270, 705)   // → BROWSER-SKILL-OVERLAY
```

一旦按钮落在这个坐标下，`cdp.mjs clicktext 完成` 会正常打印「clicked button 完成 at 1270,705」，
**但弹窗纹丝不动** —— `Input.dispatchMouseEvent` 发出去的事件被浮层接走了。

三条判据/正解：

```powershell
node "<skill>\scripts\cdp.mjs" top 1270 705      # 命中 BROWSER-SKILL-OVERLAY 就是踩了
node "<skill>\scripts\cdp.mjs" overlay list      # 看有几块、矩形在哪
node "<skill>\scripts\cdp.mjs" overlay clear     # 置 pointer-events:none（默认只摘 pointer-events）
node "<skill>\scripts\cdp.mjs" clicktext 完成    # click/clicktext 内部已自动先摘一次
```

> **不要 `remove()`。** 那个元素同时是 bsk 面板的宿主，摘掉会把面板一起干掉（bsk 侧状态更难恢复）。
> `pointer-events:none` 就够——鼠标事件穿透，浮层照旧存在。
>
> 几何绕行也成：按钮左半区通常在浮层左边界之外（实测量到按钮 @1148,705、浮层左边界右移到 1270，
> 点 `click 1235 705` 能中）。但这是碰运气，优先用 `overlay clear`。

**② 注入图片后，弹窗三个按钮集体 `disabled`。**

`cdp.mjs inject canvas` 返回 `ok files=1 size=...` 之后，抖音会进「檢測中」——
这 2–5 秒里「AI生成封面 / 取消 / 完成」三个按钮的 class 带 `semi-button-disabled`、属性带 `disabled=""`。

```js
const b = [...document.querySelectorAll('[role=dialog] button')].find(x => x.innerText.trim() === '完成');
b.disabled                 // true
b.className                // "... semi-button-disabled ..."
```

这时点它有三种失败形态，全都白费：`el.click()` 无效果、`clicktext` 报 clicked 但无效果、
硬发 `dispatchMouseEvent` 也无效果。**`clicktext` 现在会先读 disabled，读到就打印
`REFUSED: button "完成" is disabled ...` 并主动不点。**

判据：看到 `REFUSED` → 等 3 秒，重跑同一条 `clicktext`。**不要换手段、不要 remove 元素、
不要刷新页面。** 一般第二次就过。

**「设置竖封面获更多流量」promo 别点。** 点了之后 `@e119 设置竖封面` 会推你进一个半残状态，
再点 `@e118 暂不设置` 关不掉残留层。直接用上面 `div[class*="cover-"]` 第二个缩略图进竖 tab。

**两个 tab 的底部按钮栏不一样，别按位置点错**：

| tab | 底部按钮 |
|---|---|
| 横封面 4:3 | 封面检测 · **完成** · 设置竖封面 |
| 竖封面 3:4 | 重新检测 · 取消 · **完成** |

竖 tab 的弹窗正文（2026-11-17 实测，一次 `dialog` 读全）：
`设置竖封面 | AI封面 | 模板 | 贴纸 | 标题 | 文字 | 滤镜 | 生成中 | 生成参考图 | 智能参考 | AI生成封面 | 增强 | 对比 | 上传封面 | 点击上传文件或拖拽文件到这里 | 重新检测 | 取消 | 完成 | 竖封面预览（3:4）`

### 4.4 顺序陷阱

**必须先在横封面 tab 传完并点「完成」，再切到竖封面 tab。**
直接往同一区域传第二张，会**覆盖横封面的底图**，而不是生成第二张封面。

### 4.5 完成判据

回到编辑页后：

- 两个按钮从「选择封面」变成「**编辑封面**」，分别标「横封面4:3」「竖封面3:4」
- 页面出现「**封面效果检测通过**」（中途会先显示「封面检测中80%」）
- 两个预览缩略图都在

**进步骤 5 之前的封面门（2026-12-08 新增，缺一块就不许走）**：

```js
(() => {
  const t = document.body.innerText;
  return JSON.stringify({ c43: t.includes('横封面4:3'), c34: t.includes('竖封面3:4') });
})()
```

两块**都** true 才继续。只有一块 = 那一张没传（`real-run1` 就是只有 `c43`），
回去按 §4.3a 重新定位重做，不要跳过，也不要靠「反正有一张了」蒙过去。

**但这一门只读了文案，文案不是状态。** 「横封面4:3」这几个字是**标签**，它一直在；
缩略图里有没有图要读像素（2026-12-08 补）：

```js
(() => {
  const pick = (kw) => {
    for (const b of [...document.querySelectorAll('div')]) {
      if (!/^cover-[A-Za-z0-9]+$/.test(b.className)) continue;
      const lab = String(b.parentElement && b.parentElement.innerText || '');
      if (lab.includes(kw)) return b.querySelector('img');
    }
    return null;
  };
  const one = (kw) => { const im = pick(kw); return im ? { nw: im.naturalWidth, nh: im.naturalHeight } : { nw: 0, nh: 0 }; };
  return JSON.stringify({ c43: one('横封面4:3'), c34: one('竖封面3:4') });
})()
```

判据：两块都 `nw > 0 && nh > 0`；横图 `nw/nh > 1.2`、竖图 `nw/nh < 0.85`。
（反例：占位图或旧图也可能 `nw > 0`，所以要连宽高比一起看——横槽里出现竖图就是串了。）

#### 4.5b 点完「完成」≠ 封面在了（2026-12-08 run6 实测，出口必须读像素）

旧写法点完「完成」的断言只有一句「`location.href` 没变」，读到没变就记 `committed`。
那条断言只能证明**页面没跳走**，证明不了**缩略图里长了图**。这两件事必须分开：

| 断言 | 能证明什么 | 证明不了什么 |
|---|---|---|
| `location.href` 未变 | 作品没被提交 | 封面有没有画上去 |
| 缩略图 `img.naturalWidth > 0` | 槽位里真的有一张渲染完的图 | 那张图是不是你要的那张（还要看宽高比） |

所以出口写两道：

```js
// ① 主判据：缩略图像素（最多 12 轮 × 300ms）
((kw, orient) => {
  for (const b of [...document.querySelectorAll('div')]) {
    if (!/^cover-[A-Za-z0-9]+$/.test(b.className)) continue;
    if (!String(b.parentElement && b.parentElement.innerText || '').includes(kw)) continue;
    const im = b.querySelector('img');
    if (!im || !im.naturalWidth) return JSON.stringify({ found: true, ok: false, nw: 0 });
    const r = im.naturalWidth / im.naturalHeight;
    return JSON.stringify({ found: true, ok: orient === 'land' ? r > 1.2 : r < 0.85, nw: im.naturalWidth, nh: im.naturalHeight });
  }
  return JSON.stringify({ found: false, ok: false });
})('横封面4:3', 'land')

// ② 附属判据：地址没跳走
await ev('location.href')
```

`ok:false` / `found:false` = **这张没成**，停手报错（`finish("blocked: cover43 thumb …")`），
**不许记一条 committed 然后往下走**。这就是 run1 / run3 「日志全绿、成品缺一张」的同一形态。

**合集同病**：点完选项只记「点了哪」不读回「选中了什么」。点完回读 `[class*="select-collection-"]` 文本，
还是「请选择合集」就是没选上。

> 活页复核（2026-12-08 18:16，run6 收尾后的页面）：横 `nw=1440 nh=1079`、竖 `nw=1078 nh=1440`、
> `complete=true`，旁边有「封面检测通过」——**那次两张其实都在**。末帧看着空是页面被滚下去了
> （`scrollY=587`，缩略图 `top=-22` 已在视口上方）。
> 这道门防的不是「假丢」，是「真丢时日志照样绿」——两者外观完全一样，只有读像素能分开。

**每次点完「完成」的第一件事是读 `location.href`，不是滚动页面。**
2026-11-17 实况：竖封面点「完成」后为了看发文助手把页面滚到底，页面自己跳了一下，
再读 URL 已经是 `/creator-micro/content/manage?enter_from=publish` —— 作品被提交了（用户只能手动接管）。
纪律：

```js
// 点「完成」之后立刻、且只做这一件事
await ev('location.href')           // 期望仍含 /creator-micro/content/post/video
// 若变成 /creator-micro/content/manage  → 已提交，立刻停手、截图、如实报错，别再点任何东西
```

**竖封面这一次必须当场盯到它渲染出来。** 一旦点了「完成」而页面开始转圈、
按钮集体 `[disabled]`、正文冒出「登陆失效，请重新登陆」——那是会话已经被回收，
不要重试、不要刷新，按 `references/session-and-timing.md` 的判据停下来报错。

#### 4.5c 白图：尺寸全对、内容全白（2026-12-08 run7 实测，出口还要再过一道像素门）

§4.5 / §4.5b 两道门在 run7 里**全绿通过**：

```
cover43-inject      29.268  "ok size=372672"
cover43-done-ready  29.884  d43="ready"          ← 按钮解禁，脚本立刻点了「完成」
cover43-committed   32.631  {ok:true, nw:1051, nh:788}   ← 宽高比 1.33，合规
```

平台随后在封面上挂了「**封面不佳 · 请勿使用截屏当封面**」，并用这张白图派生了一张竖封面。
活页复核：横封面缩略图 `nw=1051 nh=788`、灰度 `sd=0.05`、`mean=255` —— **纯白**；
同页竖封面 `nw=1078 nh=1440`、`sd=33.79` —— 有画面。

**根因：按钮解禁比渲染早。** 逐帧读弹窗画布区的灰度标准差：

| 帧时刻 | 画布区灰度 sd | 当时脚本在干什么 |
|---|---|---|
| t=29.395 | 0.0（全白） | 注入完成 0.13 s |
| t=29.895 | 0.0（全白） | 按钮已 `ready`，**已点下「完成」** |
| t=30.099 | 2.2 | 已在填竖封面 |
| t=30.603 | 9.1（可见「DSH 启动器 / 双击，就快了」） | — |

也就是说：**注入到出图约 1.3 秒，按钮只用了 0.6 秒就解禁**。脚本在中间那 0.7 秒的空窗里交了卷。
这不是「太快」的问题——run5 与 run6 同一步耗时几乎完全一致（inject 29.399 / ready 30.007 / commit 32.746 vs
28.219 / 28.832 / 31.544），run5 的横封面是好的。差别只在**那一瞬画布上有没有像素**，而这只能读出来。

**怎么读像素：本页只有 `OffscreenCanvas` 一条路。**

```js
// ✗ 平台把普通 canvas 的读像素阉了（原型和实例上都没有）
HTMLCanvasElement.prototype.getImageData   // undefined
c.getImageData(0,0,1,1)                    // TypeError: c.getImageData is not a function

// ✓ OffscreenCanvas 可用
const oc = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
const g = oc.getContext("2d");
g.drawImage(img, 0, 0);
const d = g.getImageData(0, 0, oc.width, oc.height).data;
// 抽样算灰度均值与标准差，步长 400 足够（十几万像素里抽几百个点）
```

判据门槛：**`sd < 3` 当白图**。实测白图 0.0–0.1、出图后 9–34，中间没有灰区，阈值放 3 很安全。

**两道门，缺一不可**：

1. **门一（点「完成」之前）**：取 `[role=dialog]` 里 `getBoundingClientRect` 面积最大的 `img/canvas`，读它的 `sd`。
   `sd < 3` 就 `continue` 继续等，**不要看按钮 `disabled=false`**——那正是 run7 踩的坑。
2. **门二（出口）**：§4.5b 的 `waitCover` 里，`nw/nh` 与宽高比都过了之后，再按父级文案挑块读缩略图 `sd`。
   `sd < 3` 同样判白图，`finish("blocked: cover43 thumb blank sd=…")` 停手。

| 读什么 | 能证明 | 证明不了 |
|---|---|---|
| 按钮 `disabled=false` | 页面认为可以提交了 | 画布上有没有像素 |
| `img.naturalWidth > 0` | 槽位里有图 | 图里是不是白的 |
| 灰度 `sd >= 3` | 图里有内容 | 内容是不是你要的那张（人眼复核或比 hash） |

白图不是「传丢了」——它确实传上去了，所以任何「检查有没有图」的门都会放行。
它是**内容**这一类，比前几类都靠后：命令没报错 → 动作有回显 → 状态读得回 → 尺寸合规 → 内容非空。

---

## 步骤 5 · 合集（**必做**，不是可选；选项必须走 CSS）

### 5.0 为什么单独立一节

2026-11-16 第二次试跑：上传 / 标题 / 简介 / 横封面 / 竖封面 / 机检全部绿，
**合集没选就交回去了**，用户回来自己补的。
合集是平台侧的分发入口，漏了这条片子进不了合集流 —— 与封面同级，**不当「可选设置」跳过**。

开工前若用户没给合集名，先打开下拉读一遍现有清单（一步 click + 一次 evaluate），
把候选报给用户确认，而不是「没给就跳过」。

### 5.1 一级：**先读是否已预填**，未填才点触发器选（选项走 CSS，**VOM 里没有选项的 ref**）

**第一步永远是读，不是点。** 2026-11-17 实测：竖封面点完「完成」后，页面正文已经直接是
`添加合集 | 合集 | 示例合集 | 共7个作品 | 第8集` —— 触发器和集号都填好了，**这时再点下拉反而会改动它**。

```js
(() => {
  const c = document.querySelector('[class*="select-collection-"]');
  const o = document.querySelector('[class*="sel-order-"]');
  return JSON.stringify({ col: c && c.innerText.replace(/\n/g, ' '), ep: o && o.innerText });
})()
// {"col":"示例合集 共7个作品","ep":"第8集"}  → 已预填，本节跳过，直接进步骤 6
// {"col":"请选择合集","ep":null}              → 未填，走下面的点选流程
```

> **预填是草稿残留，不是平台默认行为。** 来源是服务端保存的草稿（上一次中途点「放弃」也可能把合集/集号存下来）。
> 所以：**每轮都要读**，读到才算数；读不到就老老实实点。不要因为「上次是自动的」就直接跳过。

触发器在 VOM 里会被渲染成三个重复 button：

```
StaticText "添加合集"
  @eNNN button "合集"
  @eNNN button "合集"
  @eNNN button "请选择合集"
  @eNNN button "请选择合集"
```

点任意一个「合集 / 请选择合集」button 都能打开下拉（本轮实测是 @e283，数字每轮会变）。但 **sync 之后的 VOM 里依然只有这几个 button，
下拉选项（不选择合集 / 合集名 共N个作品）没有 ref** —— 这一步只能用 CSS：

```js
// ① 打开下拉
await bsk_interact({ action:'click', session, target:'<「请选择合集」ref>', contextId, observationId,
                     expect:[{ target:'<「请选择合集」ref>', field:'exists', equals:true }] });

// ② 选项：带 .collection-option 的那个就是「合集名 共N个作品」
//    不带该 class 的第一项是「不选择合集」
await bsk_interact({ action:'click', session,
                     target:'.semi-select-option.collection-option', contextId });
```

**实测几何**（1600×1000 视口）：

```
.semi-select.select-collection-<hash>      436×32  @ (633, 628)   ← 触发器
.semi-select-option-list                   435×86  @ (634, 665)   ← 下拉面板
  .semi-select-option  "不选择合集"         435×36  @ (634, 665)
  .semi-select-option.collection-option    435×46  @ (634, 701)   ← 点这个
    .option-title-<hash>   "<合集名>"       86×20  @ (704, 714)
    .option-extra-text-<hash> "共7个作品"   55×20  @ (1001,714)
```

有多个合集时该选择器会命中多个 —— 先 evaluate 取索引，再用
.semi-select-option.collection-option:nth-of-type(k)。不要退回用 ref（没有）。

### 5.2 二级集号：**自动预填，不需要点**

选完合集后页面**立刻长出**一个新的 select：

```
.semi-select.sel-order-<hash>   552×32  @ (517, 668)
```

它的文字**已经是下一个集号**（本次实测直接是「第8集」），不是占位「第N集」。
不需要展开、不需要确认、**也不需要 Escape 收起**。

> `press Escape` 在这一步会报 `The strict observation changed before this action`
> —— 因为选集合本身改动了页面（多了 sel-order 控件）。这是正常现象，不是错误，
> 别去修它，别重复 press。

### 5.3 判据（一次 evaluate 读全，别分三次）

```js
(() => {
  const c = document.querySelector('[class*="select-collection-"]');
  const o = document.querySelector('[class*="sel-order-"]');
  return JSON.stringify({
    col: c ? c.innerText.replace(/\n/g, ' ') : null,   // "<合集名> 共7个作品"
    ep:  o ? o.innerText : null,                        // "第8集"
  });
})()
```

class hash 会随抖音构建变，一律用前缀属性选择器 `[class*="..."]`，别写死 `select-collection-nkL6sA`。

### 5.4 集号不可控

集号由抖音按合集现有作品数**自动给下一个**，不能自定义编号，也不能插空。
本次实况：合集「示例合集 共7个作品」→ 自动给「第8集」。
如果内容顺序与自动编号不符（例如合集里已有 7 个、而这支其实是第 3 集），
需要人工决策：换合集、或接受编号。**不要试图改它。**

---

## 步骤 6 · 机检与停手

读右栏「发文助手」：

- 「**作品未见异常**」（温馨提示：结果由机器检测提供）
- 「**封面检测通过**」
- 「**暂未发现封面低质问题**」

三条全绿 → 干跑完成。

**定位发布按钮**（用于确认它存在且可点，但不点）：

```js
[...document.querySelectorAll('button')].find(b => b.innerText.trim() === '发布')
// 检查 .disabled === false
```

**确认没发布**（第二重保险）：

```js
// URL 仍是 /content/post/video
// 正文里不含「发布中」「已发布」「提交中」
```

**截图存证** → 交付 → 停手。

> **2026-11-17 实况：第二重保险失灵过一次，必须靠第一重。**
> 竖封面点「完成」之后为了看发文助手把页面滚到底，页面自己跳了一下，
> 再读 URL 已是 `/creator-micro/content/manage?enter_from=publish` —— 作品已发布，
> **全程没有任何弹窗、没有二次确认、正文也没出现「发布中」**。
> 所以：**URL 是唯一可靠判据**，每次点「完成」/每次离开编辑页前都读一次
> （`node scripts/cdp.mjs url` 或 `cdp.mjs eval "location.href"`）。

---

## 步骤 7 · 真要点发布（仅当用户当轮明确要求）

**2026-11-17 18:52 全程真跑通一次，下面是当时的确切步骤。**

发布按钮不在默认视口里，要先滚：

```js
window.scrollTo(0, 900)                                     // 不滚就读不到按钮的可见矩形
const b = [...document.querySelectorAll('button')].find(x => x.innerText.trim() === '发布');
b.disabled                                                  // false
// 本轮实测中心点 (483, 813)，1600×1000 视口 —— 每次布局会动，必须现算
```

判定 + 点击（bsk 可用时走 ref，不可用时走 CDP）：

```powershell
node "<skill>\scripts\cdp.mjs" clicktext 发布      # 内置 disabled 判定 + overlay 穿透
node "<skill>\scripts\cdp.mjs" url                # 立即读：期望 /creator-micro/content/manage?enter_from=publish
```

```js
await bsk_interact({ action:'click', session, target:'<发布按钮 ref>', contextId });
```

**判据是 URL，不是任何 toast。** 本轮实测：点下去的同一秒 URL 就变成
`https://creator.douyin.com/creator-micro/content/manage?enter_from=publish`，
**全程没有二次确认弹窗、没有「发布中」文案**。

### 7.1 发布之后：立刻回读内容管理首条

```js
// 内容管理页第一条就是刚才这条
const first = document.querySelector('[class*="video-card"], [class*="content-card"]');
```

本轮实测能读到：缩略图时长 `00:35`、标题、状态「**审核中**」、发布时间「2026年11月17日 18:52」。

**但 `[class*="video-card"]` / `[class*="content-card"]` 在 2026-12-06 那版页面上命中 0 个。**
那一版的内容管理卡没有这两个 class，**别为选择器耗时间**——直接读整页文本再切：

```js
(()=>{const t=document.body.innerText.replace(/\n{2,}/g,'\n');
  return JSON.stringify({url:location.href, head:t.slice(0,1200)});})()
```

首条永远是 **时长 → 标题 → 简介前 60 字 → 日期 → 播放/点赞/评论/分享/收藏/完播率/2秒跳出率** 连排，
第二块数据就是上一条作品，用来核对「确实插到第一位了」。2026-12-06 实测读到的：

```
内容管理 / 作品 (32) / 审核状态 / 体裁 / 发布日期 / 最新发布 / 导出数据 / 合集管理
00:30
一个3.4MB的exe，把DSH开机从82秒压到25秒 双击 DSH 要等 82.6 秒…
2026年12月06日 19:04
播放 0  点赞 0  评论 0  分享 0  收藏 0  完播率 0%  2秒跳出率 0%  吸粉量 0
```

> **注意列表里不显示「审核中」这三个字。** 那条状态标签要 `审核状态` 的**筛选下拉**才看得到
> （`eval` 里筛 `审核|通过|正常` 只会命中筛选器的类名 `dy-creator-content-select-selection-text`）。
> 交付时按「已提交、刚发布、数据全 0」表述，不要凭空写「审核中」——要写就先去筛选器里读。
> 截图存证最有说服力：左上第一条 + 时间 + 全 0 数据，一眼就能对上。

> **审核中的作品拿不到分享链接。** 点「分享」会弹
> 「当前作品状态，暂不支持查看详情数据」——这是平台侧限制，不是选择器错了。
> 所以**别承诺「把作品链接回给用户」**：审核期只能给标题 + 发布时间 + 状态，
> 链接要等审核通过后才有。交付话术照实写：「已提交，状态审核中」。

**定时发布**：发布设置里选「定时发布」后会多出时间选择器，填完的时间同样按不可逆动作对待。

---

## 可选设置项

| 项 | 默认 | 位置 |
|---|---|---|
| 谁可以看 | 公开 | 发布设置 / radio：公开 · 好友可见 · 仅自己可见 |
| 保存权限 | 允许 | 发布设置 / radio：允许 · 不允许 |
| 发布时间 | 立即发布 | 发布设置 / radio：立即发布 · 定时发布 |
| 自主声明 | 未选 | 扩展信息上方，「请选择自主声明」 |
| 添加标签（控件） | 空 | 平台标签，**与简介正文里的 `#话题` 是两套东西**：控件加的不写进正文，正文的 `#` 才算话题。两套混用最常见的结果就是「正文里有 # 但不生效」，规则见 SKILL 步骤 3 §3.1 |
| 简介里的 `#话题` | — | 分词规则「`#` 起、遇分隔符止」；**最后一行末尾必须补一个空格或换行**，否则最后一个标签失效 |
| 位置 / 关联热点 | 空 | 扩展信息 |

这些都是可选的，不填走默认值。
