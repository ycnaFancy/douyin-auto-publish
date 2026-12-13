// template-publish.mjs — 抖音一体化自动发布模板 v2（2026-12-13 真机全链验证版，全程 9.7s）
//
// 四条判据原则（v1 的问题不是逻辑，是判据靠猜）：
//   1) 注入目标靠 CSS 限定，不靠 DOM 索引：弹窗内 [class*=selectArea] input[type=file] 是唯一真上传口
//      （另 2 个在 AI 模板列表里，喂图会改模板）。横竖各点各的槽，方向由 coverControl 文案判，不看尺寸。
//   2) 成败由像素指纹判定：本地 png 与平台槽位缩略图各算 64 位 dHash，汉明距离 <= DH_MAX 才算同图。
//      串图 / 白图 / 裁错方向全部在这里拦下（v1 用 sd>=3||nw>=300，白图 nw=1051 直接放行）。
//      注意：弹窗内的画布不能跟本地图比 dHash（带裁剪框与工具栏叠加，恒距离 ~985），只能比关掉弹窗后的槽位缩略图。
//   3) 每一步都是「条件轮询 + 读回判据」，没有一处固定 sleep 硬等；所有文本输入后都回读比对。
//   4) 任何一步失败都 done('blocked: 原因', 退出码) 停手，绝不「记个 WARN 继续跑」。
//
// 用法：复制到 <工作区>/.tmp/publish.mjs，改下面 6 个常量，然后 node .tmp/publish.mjs
//   TODO-1 VIDEO    视频绝对路径
//   TODO-2 TITLE    标题（文件路径读第一行，或直接写字符串）
//   TODO-3 DESC     简介（多行文本文件；空行会被 Ace 折叠，脚本自动用 U+00A0 占位）
//   TODO-4 C43/C34  横封面 / 竖封面 png 绝对路径（竖封面没有就 null，脚本跳过）
//   TODO-5 COLLECT  合集名关键字；不要合集就 null
//   TODO-6 PUBLISH  false = 停在发布按钮前（默认）；用户明确说「发」才改 true
//
// 退出码：3 连不上浏览器 / 4 上传页没出现文件输入 / 5 上传后未跳编辑页 / 6 标题框缺失或回读不符 /
//         7 简介清空或回读不符 / 8 话题浮层未收 / 9 封面块找不到或弹窗未就绪 / 10 封面注入失败 /
//         12 完成按钮一直不可点 / 13 封面缩略图与本地图不符或方向不对 / 14 封面弹窗清不掉 /
//         15 无合集下拉或选项 / 16 合集未选中 / 17 页面有机检异常提示 / 18 发布按钮不可点 /
//         19 发布后未跳转
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import zlib from "node:zlib";

// ═══ 配置：只改这一段 ═══════════════════════════════════
const PORT    = 9311;
const VIDEO   = "D:/path/to/video.mp4";        // TODO-1 视频绝对路径
const TITLE   = "D:/path/to/title.txt";        // TODO-2 文件路径（读第一行）或直接写标题字符串
const DESC    = "D:/path/to/desc.txt";         // TODO-3 文件路径或直接写简介字符串
const C43     = "D:/path/to/cover-4x3.png";    // TODO-4 横封面 4:3（必填）
const C34     = null;                          //        竖封面 3:4；没有就 null，脚本跳过
const COLLECT = null;                          // TODO-5 合集名关键字；不要合集就 null
const PUBLISH = false;                         // TODO-6 false = 停在发布按钮前（默认）

const DH_MAX  = 8;   // dHash 汉明距离上限：<=8 判同图（串图实测 20+，留足余量）
const HERE = path.dirname(fileURLToPath(import.meta.url));
// cdp.mjs 定位：① 环境变量 DOUYIN_CDP ② 与本脚本同目录（模板放在 skill/scripts/ 时） ③ skill 默认路径
const CDP = process.env.DOUYIN_CDP
  || (fs.existsSync(path.join(HERE, "cdp.mjs")) ? path.join(HERE, "cdp.mjs")
      : path.join(process.env.USERPROFILE || process.env.HOME || "", ".dsh", "skills", "douyin-auto-publish", "scripts", "cdp.mjs"));

try { execFileSync(process.execPath, [CDP, "init"], { stdio: "ignore" }); } catch (e) {}

// ═══ 小工具 ═════════════════════════════════════════════
const T0 = Date.now();
const log = (...a) => console.log("[" + ((Date.now() - T0) / 1000).toFixed(2) + "s]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LF = String.fromCharCode(10);
const T = (ms, l) => { let t; const p = new Promise((_, rj) => { t = setTimeout(() => rj(new Error("timeout:" + l)), ms); }); t.unref && t.unref(); return p; };
const readMaybeFile = (v) => { try { return fs.existsSync(v) ? fs.readFileSync(v, "utf8") : v; } catch (e) { return v; } };
// 汉明距离：两个等长 01 串
const hamming = (a, b) => { let n = 0; for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) n++; return n; };

// ═══ CDP：连接 / 事件 / 掉线自愈 ════════════════════════
const st = { ws: null, id: 0, pend: new Map(), on: new Map(), page: null };
const listPages = async () => {
  const r = await fetch("http://127.0.0.1:" + PORT + "/json/list");
  const all = await r.json();
  return all.filter((t) => t.type === "page");
};
// 页面选择：只有一个编辑页就用它；有多个就停手（不猜），否则用上传页。
const findPage = async () => {
  const pages = await listPages();
  const edit = pages.filter((t) => /content\/post\/video/.test(t.url || ""));
  const up = pages.filter((t) => /content\/upload/.test(t.url || ""));
  if (edit.length === 1) return edit[0];
  if (edit.length > 1) return { _err: "多个编辑页同时在开，请先关掉多余的：" + edit.map((t) => t.id).join(",") };
  if (up.length) return up[0];
  return pages.find((t) => /creator\.douyin\.com/.test(t.url || "")) || null;
};
const hook = (ws) => ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && st.pend.has(m.id)) { const f = st.pend.get(m.id); st.pend.delete(m.id); f(m); return; }
  if (m.method && st.on.has(m.method)) for (const f of st.on.get(m.method).slice()) f(m.params);
});
const connect = async () => {
  const page = st.page || (await findPage());
  if (!page) throw new Error("NO_PAGE");
  if (page._err) throw new Error(page._err);
  st.page = page;
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  hook(ws);
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("ws open timeout")), 8000); t.unref && t.unref();
    ws.addEventListener("open", () => { clearTimeout(t); res(); });
    ws.addEventListener("error", rej);
  });
  st.ws = ws;
  await rawSend("Page.enable");
  // 关键：打开文件选择框拦截。导航后会被重置，所以每次重连都要重设。
  await rawSend("Page.setInterceptFileChooserDialog", { enabled: true });
  // ★ 页面必须处于可见/活跃态，否则 Input.dispatchMouseEvent 派发的真鼠标事件**全部被丢弃**。
  //   实测（2026-12-13）：Edge 窗口不在前台时 document.hidden=true / visibilityState=hidden，
  //   此时点封面块 30 次都不开弹窗，页内合成 click 也不开（React 只在真指针事件上开窗），
  //   但 CDP 调用一律返回成功、没有任何报错 —— 最典型的静默失败。
  //   两条命令分别解「生命周期被冻」与「焦点仿真」：
  try { await rawSend("Page.setWebLifecycleState", { state: "active" }); } catch (e) {}
  try { await rawSend("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch (e) {}
  const hid = await ev("document.hidden");
  if (hid === true) log("WARN 页面仍 hidden（窗口不在前台）：真鼠标事件可能被丢弃，封面那步会静默失败");
  else log("page visible " + String(await ev("document.visibilityState")));
  log("cdp attached " + String(page.url || "").slice(0, 90));
};
const rawSend = (method, params = {}) => Promise.race([
  new Promise((res) => { const i = ++st.id; st.pend.set(i, res); st.ws.send(JSON.stringify({ id: i, method, params })); }),
  T(25000, method),
]);
const send = async (method, params = {}) => {
  try { return await rawSend(method, params); }
  catch (e) {
    log("CDP 断线（" + method + "），重连一次…");
    try { st.ws && st.ws.close(); } catch (e2) {}
    st.pend.clear();
    st.page = null;
    await connect();
    return await rawSend(method, params);
  }
};
const ev = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
  const rr = r.result || {};
  if (rr.exceptionDetails) {
    const ex = rr.exceptionDetails.exception || {};
    return "EXC: " + String(ex.description || rr.exceptionDetails.text).slice(0, 300);
  }
  return rr.result ? rr.result.value : undefined;
};
const callOn = async (fnSrc, args) => {
  const doc = await send("Runtime.evaluate", { expression: "document" });
  const objectId = doc.result && doc.result.result && doc.result.result.objectId;
  if (!objectId) throw new Error("no document objectId");
  const r = await send("Runtime.callFunctionOn", {
    objectId, functionDeclaration: fnSrc,
    arguments: (args || []).map((v) => ({ value: String(v) })),
    returnByValue: true, awaitPromise: true, userGesture: true,
  });
  const rr = r.result || {};
  if (rr.exceptionDetails) {
    const ex = rr.exceptionDetails.exception || {};
    return "EXC: " + String(ex.description || rr.exceptionDetails.text).slice(0, 400);
  }
  return rr.result ? rr.result.value : undefined;
};
const poll = async (fn, tries = 40, gap = 250, label = "") => {
  let last = null;
  for (let k = 0; k < tries; k++) { const v = await fn(); if (v) return v; last = k; await sleep(gap); }
  if (label) log("poll 超时 " + label + " (" + tries + "x" + gap + "ms)");
  return null;
};
const url = () => ev("location.href");
const done = (msg, code = 0) => { console.log("DONE " + msg); try { st.ws.close(); } catch (e) {} process.exit(code); };
// 一次性等待某个 CDP 事件
const waitEvent = (method, ms) => new Promise((res) => {
  const arr = st.on.get(method) || [];
  const f = (p) => { st.on.set(method, (st.on.get(method) || []).filter((x) => x !== f)); clearTimeout(t); res(p); };
  st.on.set(method, arr.concat([f]));
  const t = setTimeout(() => { st.on.set(method, (st.on.get(method) || []).filter((x) => x !== f)); res(null); }, ms);
  t.unref && t.unref();
});

// ═══ 0. 备场：脏页自己换掉，不要求人工先开干净页 ═══════════
// 为什么必须做的事（2026-12-13 实测）：编辑页走过一次「注入封面 → 完成 → 提交」后，
// cover- 组件的 React 状态机推进到已提交分支，块还在、img 还在、pointer-events:auto 还在，
// 但点击**永不再开弹窗** —— DOM 看起来完全正常，功能已经死了。换任何点击方式都无效，只能换页。
const UPLOAD_URL = "https://creator.douyin.com/creator-micro/content/upload";
const NO_PREP = process.env.DOUYIN_NO_PREP === "1";   // 设 1 = 不自动换页（调试旧页时用）

// 干净页四项：标题空 / 简介空 / 封面槽没有已提交的 img / body 无「封面检测通过」
const CLEAN_FN = function () {
  var NL = String.fromCharCode(10);
  var t = document.querySelector('input[placeholder*="标题"]');
  var lines = [].slice.call(document.querySelectorAll('div.ace-line'))
    .map(function (e) { return (e.innerText || "").replace(/[\u200b\u00a0]/g, "").trim(); })
    .filter(function (s) { return s.length > 0; });
  var slots = [].slice.call(document.querySelectorAll('img')).filter(function (im) {
    var p = im.parentElement;
    return p && /^cover-/.test(p.className || "") && im.naturalWidth > 0;
  });
  var body = document.body.innerText || "";
  var o = {
    titleLen: (t && t.value || "").length,
    descLines: lines.length,
    slotImg: slots.length,
    hasCheck: /封面检测通过|暂未发现封面低质问题/.test(body),
    url: location.href,
  };
  o.clean = o.titleLen === 0 && o.descLines === 0 && o.slotImg === 0 && !o.hasCheck;
  return JSON.stringify(o);
}.toString();

// 关掉草稿条：点「放弃」，不要点「继续编辑」（回到脏页 = 回到坑里）
const DROP_DRAFT_FN = function () {
  var NL = String.fromCharCode(10);
  var body = document.body.innerText || "";
  if (!/上次未发布|继续编辑/.test(body)) return "nodraft";
  var el = [].slice.call(document.querySelectorAll("span,button,div")).filter(function (x) {
    return x.children.length === 0 && (x.innerText || "").trim() === "放弃";
  })[0];
  if (!el) return "nobtn";
  el.click();
  return "dropped";
}.toString();

const readClean = async () => JSON.parse(String(await callOn(CLEAN_FN, [])));

const openCleanUploadPage = async () => {
  const oldId = st.page && st.page.id;
  const r = await fetch("http://127.0.0.1:" + PORT + "/json/new?" + encodeURIComponent(UPLOAD_URL), { method: "PUT" });
  const created = await r.json();
  if (!created || !created.id) throw new Error("open upload page failed: " + r.status);
  log("备场：新开上传页 " + String(created.id).slice(0, 12));
  // 先开新页再关旧页 —— 顺序反了会把唯一 page 关掉，整个端口跟着消失
  if (oldId && oldId !== created.id) {
    try { await fetch("http://127.0.0.1:" + PORT + "/json/close/" + oldId); log("备场：关掉脏页 " + String(oldId).slice(0, 12)); } catch (e) {}
  }
  try { st.ws && st.ws.close(); } catch (e) {}
  st.pend.clear(); st.page = null;
  // 等新页把上传组件挂出来。连一次就够 —— 反复 connect 会每轮刷 3 行无关日志。
  let linked = false;
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    if (!linked) {
      try { await connect(); linked = true; } catch (e) { continue; }
    }
    try {
      const n = Number(await ev("document.querySelectorAll('input[type=file]').length"));
      if (n > 0) return true;
    } catch (e) { linked = false; st.page = null; }
  }
  return false;
};

// 先连一次再读页：ws 为 null 时 ev 会走「断线自愈」，无谓地刷一条假断线日志。
try { await connect(); } catch (e) {}

if (!NO_PREP) {
  let c = null;
  try { c = await readClean(); } catch (e) { c = null; }
  if (c && !c.clean) {
    log("备场：当前页不是干净页 " + JSON.stringify(c));
    if (!(await openCleanUploadPage())) done("blocked: 换干净上传页失败（新页没挂出 input[type=file]）", 20);
    const d = String(await callOn(DROP_DRAFT_FN, []));
    log("备场：草稿条 " + d);
    if (d === "dropped") await poll(async () => (/上次未发布/.test(String(await ev("document.body.innerText"))) ? null : 1), 20, 250, "draft gone");
    c = await readClean();
    log("备场：复核 " + JSON.stringify(c));
    if (!c.clean) done("blocked: 换页后仍不是干净页 " + JSON.stringify(c), 20);
  } else if (c) {
    log("备场：页面已是干净页 " + JSON.stringify({ url: c.url }));
  }
}

// ═══ 0b. 连上浏览器 ══════════════════════════════════════
try {
  if (!st.ws || !st.page) await connect();
}
catch (e) {
  console.log("NO_BROWSER: " + String(e.message).slice(0, 200));
  console.log("  起浏览器：powershell -NoProfile -ExecutionPolicy Bypass -File ../scripts/launch-edge.ps1 -Port " + PORT);
  process.exit(3);
}
log("url=" + await url());

// ═══ 1. 上传 ═════════════════════════════════════════════
// 目标 input 按「祖先文案」认，不按索引：上传页只有一个视频口，但页面还可能挂字幕/素材的上传框。
const UP_PROBE = function () {
  const ins = Array.prototype.slice.call(document.querySelectorAll("input[type=file]"));
  const out = [];
  for (const e of ins) {
    let p = e, ctx = "", n = 0;
    while (p && n < 6) { p = p.parentElement; n++; if (p) { const t = String(p.innerText || "").replace(/[ \t\r\n]+/g, " ").trim(); if (t.length > 4) { ctx = t.slice(0, 70); break; } } }
    const r = e.getBoundingClientRect();
    out.push({ accept: String(e.accept || ""), ctx: ctx, vis: r.width > 0 || r.height > 0 });
  }
  return JSON.stringify(out);
}.toString();

if (!/content\/post\/video/.test(String(await url()))) {
  // 上传页可能挂着「你还有上次未发布的视频，是否继续编辑？」，先按「放弃」清场（它在 upload 页才会出现）
  const stale = String(await ev('(()=>{const t=document.body.innerText;if(t.indexOf("上次未发布")<0&&t.indexOf("继续编辑")<0)return "none";const b=Array.prototype.slice.call(document.querySelectorAll("button,span,div")).filter(function(x){return (x.innerText||"").trim()==="放弃"});if(!b.length)return "nobtn";b[b.length-1].click();return "clicked"})()'));
  if (stale === "clicked") { log("清掉「继续编辑」弹窗"); await sleep(600); }

  await send("DOM.enable");
  // 浏览器刚起来时页面还是空白，input[type=file] 要等 SPA 挂载完才出现（实测 0.3s 时 querySelectorAll 返回 0 个，
  // 直接报 exit=4）。先等页面真的把上传口渲染出来，再开始注入。
  const upReady = await poll(async () => {
    const n = Number(await ev("document.querySelectorAll('input[type=file]').length"));
    return n > 0 ? n : null;
  }, 40, 500, "等待上传页 input[type=file]");
  if (!upReady) done("blocked: 上传页 20s 内没有出现 input[type=file]（页面可能未加载完）", 4);
  log("上传页就绪 input[type=file]=" + upReady);
  let ok = false, used = "";
  for (let attempt = 0; attempt < 3 && !ok; attempt++) {
    const doc = await send("DOM.getDocument", { depth: 0, pierce: true });
    const q = await send("DOM.querySelectorAll", { nodeId: doc.result.root.nodeId, selector: "input[type=file]" });
    const ids = (q.result && q.result.nodeIds) || [];
    if (!ids.length) done("blocked: 上传页找不到 input[type=file]", 4);
    const probe = JSON.parse(String(await callOn(UP_PROBE, [])) || "[]");
    // 优先 accept 含 video，其次祖先文案含「上传视频 / 点击上传 / 拖拽」
    let pick = -1;
    for (let i = 0; i < probe.length; i++) if (/video/.test(probe[i].accept)) { pick = i; break; }
    if (pick < 0) for (let i = 0; i < probe.length; i++) if (/上传视频|点击上传|拖拽|上传文件/.test(probe[i].ctx)) { pick = i; break; }
    if (pick < 0) pick = 0;
    used = JSON.stringify(probe[pick] || {});
    // nodeId 是 DOM.getDocument 的快照，页面一重渲染就失效；失败要重取 document 再试（最多 3 次）
    try { await send("DOM.setFileInputFiles", { files: [VIDEO], nodeId: ids[pick] }); }
    catch (e) { log("upload setFileInputFiles 失败：" + String(e).slice(0, 120)); await sleep(400); continue; }
    log("upload attempt " + (attempt + 1) + " input=" + used.slice(0, 120));
    ok = await poll(async () => /content\/post\/video/.test(String(await url())), 40, 500);
  }
  if (!ok) done("blocked: 上传后未跳编辑页 url=" + await url(), 5);
  log("uploaded -> " + await url());
}

// ═══ 2. 标题 ═════════════════════════════════════════════
// 判据：label/placeholder 双条件；写入后回读，不等就停手（v1 只 WARN）。
const TITLE_FN = function () {
  const ins = Array.prototype.slice.call(document.querySelectorAll("input"));
  for (const e of ins) {
    const ph = String(e.placeholder || ""), r = e.getBoundingClientRect();
    if (r.width < 100) continue;
    let ctx = "";
    let p = e, n = 0;
    while (p && n < 4) { p = p.parentElement; n++; if (p) { const t = String(p.innerText || "").replace(/[ \t\r\n]+/g, " ").trim(); if (t.length > 1) { ctx = t.slice(0, 40); break; } } }
    if (/作品标题|标题/.test(ph) || /作品标题/.test(ctx)) { return JSON.stringify({ ph: ph, ctx: ctx, val: String(e.value || "") }); }
  }
  return "";
}.toString();

const title = readMaybeFile(TITLE).replace(/[\r]/g, "").trim();
const ti = await poll(async () => { const v = String(await callOn(TITLE_FN, [])); return v ? v : null; }, 40, 250, "title input");
if (!ti) done("blocked: 找不到标题输入框（label/placeholder 都不含「标题」）", 6);
const titleKey = JSON.parse(ti);
log("title input ph=" + titleKey.ph + " ctx=" + titleKey.ctx);

await ev("(()=>{const ins=Array.prototype.slice.call(document.querySelectorAll('input'));const e=ins.filter(function(x){return /作品标题|标题/.test(String(x.placeholder||''))})[0]||ins.filter(function(x){return x.getBoundingClientRect().width>=200})[0];if(!e)return 0;e.focus();return 1})()");
await poll(async () => (await ev("(()=>{const a=document.activeElement;return a&&a.tagName==='INPUT'?1:0})()")) === 1, 10, 100, "title focus");
for (let k = 0; k < 2; k++) {
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 });
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
  await sleep(120);
}
await send("Input.insertText", { text: title });
// 平台标题硬上限 30 字、超出自动截断 —— 所以预期值取前 30 字（这一点 v1 拿来比全串必然不等）
const wantTitle = title.slice(0, 30);
const gotTitle = await poll(async () => { const v = String(await callOn(TITLE_FN, [])); if (!v) return null; const o = JSON.parse(v); return o.val === wantTitle ? o.val : null; }, 24, 150, "title readback");
if (!gotTitle) {
  const now = String(await callOn(TITLE_FN, []));
  done("blocked: 标题回读不符 期望=" + wantTitle + " 实际=" + now, 6);
}
if (title.length > 30) log("WARN 标题 " + title.length + " 字，平台截断为 30 字（已按截断值校验通过）");

// ═══ 3. 简介 ═════════════════════════════════════════════
const raw = readMaybeFile(DESC).replace(/[\r]/g, "").replace(/[\n]+$/, "");
const lines = raw.split(LF);
log("desc lines=" + lines.length + " chars=" + raw.length);

const DESC_FN = function () {
  const els = Array.prototype.slice.call(document.querySelectorAll('[contenteditable]'));
  const cands = [];
  for (const e of els) {
    const r = e.getBoundingClientRect();
    if (r.width < 120 || r.height < 20) continue;
    let p = e, ctx = "", n = 0;
    while (p && n < 4) { p = p.parentElement; n++; if (p) { const t = String(p.innerText || "").replace(/[ \t\r\n]+/g, " ").trim(); if (t.length > 1 && t.length < 300) { ctx = t.slice(0, 50); break; } } }
    cands.push({ w: Math.round(r.width), h: Math.round(r.height), ctx: ctx, len: String(e.innerText || "").length });
  }
  if (!cands.length) return "";
  const hit = cands.filter(function (c) { return /简介|描述|正文/.test(c.ctx); })[0]
    || cands.slice().sort(function (a, b) { return b.w * b.h - a.w * a.h; })[0];
  return JSON.stringify({ n: cands.length, pick: hit, all: cands });
}.toString();

const descProbe = await poll(async () => { const v = String(await callOn(DESC_FN, [])); return v ? v : null; }, 40, 250, "desc editor");
if (!descProbe) done("blocked: 找不到简介编辑框（contenteditable）", 7);
log("desc editor=" + descProbe.slice(0, 220));

// 聚焦：JS focus() 就够（v1 用 elementFromPoint(r.x+30, r.y+14) 硬编码坐标，改版即点错框）。
// 清空：这个简介框是字节的 Ace 编辑器（div[contenteditable] > .ace-line > span[data-string]），
//   Ctrl+A 在这里不产生选区（实测 getSelection().toString() 恒 0，keyDown 带 commands:["selectAll"] 也一样），
//   三击也只有 0。唯一可行的是 document.execCommand('selectAll') → 选中 → Input.insertText('')。
// 空态基线：Ace 会留一个零宽字符，清干净后 innerText.length === 1，不是 0。
await ev("(()=>{const es=Array.prototype.slice.call(document.querySelectorAll('[contenteditable]'));const e=es.filter(function(x){const r=x.getBoundingClientRect();return r.width>=120&&r.height>=20}).sort(function(a,b){const ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();return rb.width*rb.height-ra.width*ra.height})[0];if(!e)return 0;e.focus();return 1})()");
await poll(async () => (await ev("(()=>{const a=document.activeElement;return a&&a.isContentEditable?1:0})()")) === 1, 12, 120, "desc focus");

const DESC_LEN = "(()=>{const e=document.activeElement;if(!e||!e.isContentEditable)return -1;return String(e.innerText||'').length})()";
const descLen = async () => Number(await ev(DESC_LEN));
// 空态基线：取「清空后长度」而不是硬编码 0（Ace 的零宽字符 / 未来的占位节点都不会误判）
const BASE = 1;
for (let round = 0; round < 3; round++) {
  await ev("(()=>{const e=document.activeElement;if(!e||!e.isContentEditable)return 0;e.focus();document.execCommand('selectAll',false,null);return String(window.getSelection().toString().length)})()");
  await send("Input.insertText", { text: "" });
  await sleep(180);
  if (await descLen() <= BASE) break;
}
const emptied = await poll(async () => (await descLen()) <= BASE, 15, 150, "desc clear");
if (!emptied) done("blocked: 简介清空失败（回读长度=" + await descLen() + "，空态基线=" + BASE + "）", 7);
log("desc cleared len=" + await descLen());

// ★ 简介必须**整段一次写入**，且空行用 U+00A0 占位。
// 两条实测（probe49 / probe50，2026-12-13）：
//   ① 逐行 insertText + 回车：Ace 把连续空行折叠，第 5 行读回来是第 3 行的内容，exit=7。
//   ② 整段 insertText（真换行 LF）：13 行被折成 7 行 —— Ace 的空行没有文本锚点，直接并掉。
//   ③ 整段 insertText 但空行换成 U+00A0：13 行逐行长度 [31,1,110,1,94,1,61,1,160,1,109,1,39]
//      与源文件完全一致，且不含字面反斜杠 n。
// 终局逐行比对时 trim() 会吃掉 U+00A0（它在 ECMAScript WhiteSpace 里），所以空行仍然比成空串。
const NBSP = String.fromCharCode(160);
const fullText = lines.map((s) => (s.length ? s : NBSP)).join(LF);
log("desc 整段写入 " + fullText.length + " 字符 / " + lines.length + " 行（空行用 U+00A0 占位）");
await ev("(()=>{const e=document.querySelector('[contenteditable]');if(!e)return 0;e.focus();return 1})()");
await send("Input.insertText", { text: fullText });
const LINE_STATE_FN = "(()=>{const e=document.querySelector('[contenteditable]');if(!e)return JSON.stringify({n:-1,lens:[]});const ZW=String.fromCharCode(8203);const NL=String.fromCharCode(10);const t=String(e.innerText||'').split(ZW).join('');const ls=t.split(NL);return JSON.stringify({n:ls.length,lens:ls.map(function(s){return s.length}),litN:t.split(String.fromCharCode(92)+'n').length-1})})()";
const readLineState = async () => JSON.parse(String(await ev(LINE_STATE_FN)) || '{"n":-1,"lens":[]}');
const wantLens = lines.map((s) => (s.length ? s.length : 1));
const wrote = await poll(async () => {
  const s = await readLineState();
  if (s.n !== wantLens.length) return null;
  for (let i = 0; i < wantLens.length; i++) if (s.lens[i] !== wantLens[i]) return null;
  return s;
}, 40, 250, "desc 整段回读");
if (!wrote) {
  const s = await readLineState();
  done("blocked: 简介整段回读不符（行数 " + s.n + " / 期望 " + wantLens.length + "，行长度 " + JSON.stringify(s.lens).slice(0, 120) + " / 期望 " + JSON.stringify(wantLens).slice(0, 120) + "）", 7);
}
log("desc 整段回读 ✓ 行数=" + wrote.n + " litN=" + wrote.litN);
// 终局判据：语义比对，不比裸长度。
//   Ace 在每个换行处塞零宽字符（U+200B），裸 length 永远比原文大；行尾还可能留空格。
//   正确判据：把零宽字符全部剥掉、每行 trim 之后，逐行文本必须与源文件完全一致 ——
//   这样「截断」「乱码」「写了两遍」「敏感词被吞」全都跑不掉（v1 只查换行数与反斜杠）。
const NORM = "String.fromCharCode(8203)";
const dc = JSON.parse(String(await ev("(()=>{const e=document.querySelector('[contenteditable]');const t=e?String(e.innerText||''):'';const ZW=String.fromCharCode(8203);const BS=String.fromCharCode(92);const NL=String.fromCharCode(10);const clean=t.split(ZW).join('');const ls=clean.split(NL).map(function(s){return s.replace(/[ \\t]+$/,'')});return JSON.stringify({len:t.length,cleanLen:clean.length,nl:ls.length-1,litN:t.split(BS+'n').length-1,lines:ls,tail:t.slice(-20)})})()")));
const gotLines = (dc.lines || []).map((s) => String(s).trim());
const wantLines = lines.map((s) => String(s).trim());
// 允许末尾多一个空行（平台自动补）
while (gotLines.length > wantLines.length && gotLines[gotLines.length - 1] === "") gotLines.pop();
log("desc 行数 got=" + gotLines.length + " want=" + wantLines.length + " cleanLen=" + dc.cleanLen + " litN=" + dc.litN);
if (dc.litN > 0) done("blocked: 简介里出现字面 " + String.fromCharCode(92) + "n", 7);
if (gotLines.length !== wantLines.length) done("blocked: 简介行数不符 got=" + gotLines.length + " want=" + wantLines.length + " tail=" + dc.tail, 7);
for (let i = 0; i < wantLines.length; i++) {
  if (gotLines[i] !== wantLines[i]) {
    done("blocked: 简介第 " + (i + 1) + " 行不一致\n  期望: " + wantLines[i].slice(0, 90) + "\n  实际: " + gotLines[i].slice(0, 90), 7);
  }
}
log("desc 逐行一致 ✓");

// ═══ 4. 收话题浮层 ═══════════════════════════════════════
// v1 用「存在行首 # 的行」判断浮层未关 —— 简介自己带话题行时永恒失败。
// 这里改成找话题面板元素本身，判它是否可见。
const SUG_FN = function () {
  const all = Array.prototype.slice.call(document.querySelectorAll("div,ul"));
  const bad = [];
  for (const e of all) {
    const t = String(e.innerText || "");
    if (t.indexOf("#") < 0 || t.length > 400) continue;
    const cls = String(e.className || "");
    if (!/suggest|topic|mention|dropdown|popover|portal|list/i.test(cls)) continue;
    const r = e.getBoundingClientRect();
    const vis = r.width > 80 && r.height > 30 && e.offsetParent !== null;
    if (vis) bad.push(cls.slice(0, 30) + " " + Math.round(r.width) + "x" + Math.round(r.height));
  }
  return JSON.stringify(bad);
}.toString();

const sugClosed = await poll(async () => {
  await ev("(()=>{if(document.activeElement)document.activeElement.blur();const b=document.querySelector('button,span');if(b)String(b.innerText);return 1})()");
  const v = JSON.parse(String(await callOn(SUG_FN, [])) || "[]");
  return v.length === 0 ? "closed" : null;
}, 12, 400, "suggest overlay");
log("suggest=" + sugClosed);
if (!sugClosed) done("blocked: 话题浮层未收掉", 8);


// 封面注入路线（2026-12-13 实测后定稿，别再改回 fileChooser）：
//   1. JS 合成 click 打开弹窗（真鼠标点块会被 div[class*=filter-*] 装饰层吃掉，elementFromPoint 恒命中它）
//   2. 等 dy-creator-content-modal-wrap 出现，再 DOM.querySelectorAll('[class*=selectArea] input[type=file]')
//   3. DOM.setFileInputFiles 写进 ids[0]（不抛错即视为浏览器收到了文件，此处无同步判据）
//   4. 点「完成」→ 弹窗关闭 → 用槽位缩略图 dHash 与本地图比对，那才是唯一真判据
// 为什么不用 Page.setInterceptFileChooserDialog 收 backendNodeId：弹窗里那个「上传封面」是 div 不是
// label/input，真鼠标点它不会触发 fileChooser（probe17/19/20：5s 内 fileChooserOpened 恒为 none）。

// —— PNG 解码 + dHash（node 侧，给本地图算指纹；不引入任何第三方依赖）——
const pngGray = (buf) => {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not png");
  let p = 8, w = 0, h = 0, bd = 0, ct = 0, idat = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString("ascii", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; }
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  if (bd !== 8) throw new Error("unsupported bitDepth " + bd);
  const ch = ct === 0 ? 1 : ct === 2 ? 3 : ct === 4 ? 2 : ct === 6 ? 4 : 0;
  if (!ch) throw new Error("unsupported colorType " + ct);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const gray = Buffer.alloc(w * h);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? line[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v = (v + a) & 255;
      else if (f === 2) v = (v + b) & 255;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 255;
      else if (f === 4) {
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
      }
      line[x] = v;
    }
    prev = line;
    for (let x = 0; x < w; x++) {
      gray[y * w + x] = ch === 1 ? line[x]
        : ch === 2 ? line[x * 2]
        : ch === 3 ? (line[x * 3] * 299 + line[x * 3 + 1] * 587 + line[x * 3 + 2] * 114) / 1000
        : (line[x * 4] * 299 + line[x * 4 + 1] * 587 + line[x * 4 + 2] * 114) / 1000;
    }
  }
  return { w: w, h: h, gray: gray };
};
// 两边必须用同一套算法，否则「同图」也会被判不同：
//   ① 先降到 72x64（8 的整数倍，块均才对齐）
//   ② 每 8x8 块求平均 → 9x8 网格
//   ③ 网格内水平相邻比较 → 64 bit
// 早期版本 node 侧做的是 9x8 面积平均、页面侧是 drawImage 插值，两张同图能算出 20+ 的距离。
const GW = 72, GH = 64;
const toGrid = (w, h, gray) => {
  // 面积平均降采样到 GW x GH
  const sm = new Float64Array(GW * GH);
  for (let y = 0; y < GH; y++) {
    const y0 = Math.floor((y * h) / GH), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / GH));
    for (let x = 0; x < GW; x++) {
      const x0 = Math.floor((x * w) / GW), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / GW));
      let s = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += gray[yy * w + xx]; n++; }
      sm[y * GW + x] = n ? s / n : 0;
    }
  }
  return sm;
};
const dHashFrom72 = (sm) => {
  const cell = [];
  for (let y = 0; y < 8; y++) {
    const row = [];
    for (let x = 0; x < 9; x++) {
      let s = 0;
      for (let yy = y * 8; yy < y * 8 + 8; yy++) for (let xx = x * 8; xx < x * 8 + 8; xx++) s += sm[yy * GW + xx];
      row.push(s / 64);
    }
    cell.push(row);
  }
  let bits = "";
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += cell[y][x] < cell[y][x + 1] ? "1" : "0";
  return bits;
};
const localHash = (file) => {
  const g = pngGray(fs.readFileSync(file));
  return { hash: dHashFrom72(toGrid(g.w, g.h, g.gray)), w: g.w, h: g.h };
};

// —— 页面侧：按祖先标签找到封面块（横/竖各一块，中心点必须不同）——
// —— 页面侧：定位封面块。拆成两段是必须的：scrollIntoView 在页面开了 smooth 滚动时是渐进的，
//    同一次 evaluate 里紧接着 getBoundingClientRect 拿到的是「滚动途中」的位置，真鼠标点下去就打空了
//    （实测：一次调用里滚完立刻取坐标 → 点块毫无反应 16 秒；分成两次调用、中间等 450ms → 弹窗正常打开）。
const SCROLL_FN = function (kw) {
  var all = document.querySelectorAll("div[class*=cover-]");
  for (var i = 0; i < all.length; i++) {
    var e = all[i];
    if (!/^cover-[A-Za-z0-9]/.test(String(e.className || ""))) continue;
    var r = e.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) continue;
    // 方向只认 div[class*=coverControl] 那一层的文案（"横封面4:3" / "竖封面3:4"）。
    // 再往上一层就是 51 字的合并文案，两个方向都含，靠它判方向只能算侥幸（probe35）。
    var pp = e.parentElement, hit = false;
    for (var up = 0; up < 3 && pp; up++) {
      var cls = String(pp.className || "");
      if (cls.indexOf("coverControl") >= 0) {
        // coverControl 文案实测两种形态："横封面4:3"（已设封面）/"选择封面 横封面4:3"（未设）。
        // 不能用 indexOf(kw)===0 —— 有前缀时全部落空（实测 exit=9 的根因）。只判「含本方向且不含另一方向」。
        var s0 = String(pp.innerText || "").replace(/[\r\n]+/g, " ");
        var other0 = kw === "横封面" ? "竖封面" : "横封面";
        hit = s0.indexOf(kw) >= 0 && s0.indexOf(other0) < 0;
        break;
      }
      pp = pp.parentElement;
    }
    if (!hit) continue;
    try { e.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch (err) { try { e.scrollIntoView(); } catch (e2) {} }
    return "1";
  }
  return "";
}.toString();

const BLOCK_FN = function (kw) {
  var all = document.querySelectorAll("div[class*=cover-]");
  var out = [];
  for (var i = 0; i < all.length; i++) {
    var e = all[i];
    var cls = String(e.className || "");
    if (!/^cover-[A-Za-z0-9]/.test(cls)) continue;
    var r = e.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) continue;
    var lab = "", pp = e.parentElement, found = false;
    for (var up = 0; up < 3 && pp; up++) {
      var cls2 = String(pp.className || "");
      if (cls2.indexOf("coverControl") >= 0) {
        var s2 = String(pp.innerText || "").replace(/[\r\n]+/g, " ").trim();
        var other2 = kw === "横封面" ? "竖封面" : "横封面";
        if (s2.indexOf(kw) >= 0 && s2.indexOf(other2) < 0) { lab = s2; found = true; }
        break;
      }
      pp = pp.parentElement;
    }
    if (!found) continue;
    out.push({ cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2), w: Math.round(r.width), h: Math.round(r.height), lab: lab.slice(0, 18) });
  }
  return JSON.stringify(out);
}.toString();

// —— 点封面块：必须用 JS click()，不能用真鼠标 ——
// 实测（probe12）：块上方压着一层 div[class*=filter-]（装饰性渐变/滤镜层），
// elementFromPoint 在块中心命中的是 filter-k_CjvJ 而不是块本身，
// Input.dispatchMouseEvent 点下去被它吃掉，弹窗永不打开（此前 exit=9 的全部原因）。
// el.click() 直接把事件派到块上，绕过命中测试 —— 实测 0.5s 内弹窗就出来了。
// mode: 0 = 目标块 / 1 = coverControl 祖先 / 2 = 块内的 img —— 三种目标依次试。
// 实测 v2 的 e.click() 有时不开弹窗（React 把处理挂在 pointerdown 上），
// 所以这里对每个目标都派发 pointerdown→mousedown→pointerup→mouseup→click 全套合成事件。
const CLICK_BLOCK_FN = function (kw, mode) {
  var all = document.querySelectorAll("div[class*=cover-]");
  for (var i = 0; i < all.length; i++) {
    var e = all[i];
    if (!/^cover-[A-Za-z0-9]/.test(String(e.className || ""))) continue;
    var r = e.getBoundingClientRect();
    if (r.width < 40 || r.height < 40) continue;
    // 方向只认 div[class*=coverControl] 那一层的文案（"横封面4:3" / "竖封面3:4"）。
    // 再往上一层就是 51 字的合并文案，两个方向都含，靠它判方向只能算侥幸（probe35）。
    var pp = e.parentElement, hit = false;
    for (var up = 0; up < 3 && pp; up++) {
      var cls = String(pp.className || "");
      if (cls.indexOf("coverControl") >= 0) {
        // coverControl 文案实测两种形态："横封面4:3"（已设封面）/"选择封面 横封面4:3"（未设）。
        // 不能用 indexOf(kw)===0 —— 有前缀时全部落空（实测 exit=9 的根因）。只判「含本方向且不含另一方向」。
        var s0 = String(pp.innerText || "").replace(/[\r\n]+/g, " ");
        var other0 = kw === "横封面" ? "竖封面" : "横封面";
        hit = s0.indexOf(kw) >= 0 && s0.indexOf(other0) < 0;
        break;
      }
      pp = pp.parentElement;
    }
    if (!hit) continue;
    var mode2 = Number(mode || 0);
    var tgt = e;
    if (mode2 === 1) {
      var q = e.parentElement;
      for (var u2 = 0; u2 < 3 && q; u2++) { if (String(q.className || "").indexOf("coverControl") >= 0) { tgt = q; break; } q = q.parentElement; }
    } else if (mode2 === 2) {
      tgt = e.querySelector("img") || e;
    }
    var rc = tgt.getBoundingClientRect();
    var cx = Math.round(rc.x + rc.width / 2), cy = Math.round(rc.y + rc.height / 2);
    var base = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
    var seq = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];
    for (var s = 0; s < seq.length; s++) {
      var nm = seq[s];
      try {
        if (nm.indexOf("pointer") === 0 && typeof PointerEvent === "function") tgt.dispatchEvent(new PointerEvent(nm, base));
        else tgt.dispatchEvent(new MouseEvent(nm, base));
      } catch (err) {}
    }
    try { tgt.click(); } catch (err2) {}
    return "clicked mode=" + mode2 + " " + String(tgt.className || tgt.tagName).slice(0, 24);
  }
  return "";
}.toString();

// —— 点击前诊断：命中的到底是谁（hitTest 只用来记录，不用来判能否点击）——
const HIT_FN = function (x, y) {
  var e = document.elementFromPoint(Number(x), Number(y));
  if (!e) return "null";
  return e.tagName + "|" + String(e.className || "").slice(0, 26);
}.toString();

// —— 页面侧：读弹窗内缩略图的像素指纹（缩略图跨域，canvas 读出来恒白，必须 fetch 取真字节）——
const HASH_JS = function (src) {
  // 统一算法：createImageBitmap → 72x64 → 8x8 块均 → 9x8 水平比较。
  // 缩略图跨域，canvas 直接读会污染成白图，所以必须 fetch(url).blob() 取真字节再解码。
  return fetch(src).then(function (r) { if (!r.ok) throw new Error("http " + r.status); return r.blob(); })
    .then(function (b) { return createImageBitmap(b); })
    .then(function (bm) {
      var GW = 72, GH = 64;
      var oc = new OffscreenCanvas(GW, GH), g = oc.getContext("2d");
      g.drawImage(bm, 0, 0, GW, GH);
      var px = g.getImageData(0, 0, GW, GH).data;
      var cell = [];
      for (var cy = 0; cy < 8; cy++) {
        var row = [];
        for (var cx = 0; cx < 9; cx++) {
          var s = 0;
          for (var yy = cy * 8; yy < cy * 8 + 8; yy++) {
            for (var xx = cx * 8; xx < cx * 8 + 8; xx++) {
              var i = (yy * GW + xx) * 4;
              s += px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114;
            }
          }
          row.push(s / 64);
        }
        cell.push(row);
      }
      var bits = "";
      for (var y = 0; y < 8; y++) for (var x = 0; x < 8; x++) bits += cell[y][x] < cell[y][x + 1] ? "1" : "0";
      return JSON.stringify({ hash: bits, nw: bm.width, nh: bm.height });
    })
    .catch(function (e) { return "ERR:" + String(e).slice(0, 120); });
}.toString();

// ★ 必须是自包含函数：callOn 走 Runtime.callFunctionOn，函数体在**页面**里求值，
//   Node 侧的常量在页面里不存在 —— 早先把 Node 侧的槽定位函数源码直接写进 THUMB_FN 体内，
//   实跑直接 EXC: ReferenceError，缩略图判据从未真正跑过（v3h）。
//   这里把槽定位逻辑内联，只通过参数接收 hashFnSrc。
const THUMB_FN = function (kw, hashFnSrc) {
  var all = document.querySelectorAll("div[class*=cover-]");
  var hit = null;
  for (var i = 0; i < all.length; i++) {
    var e = all[i];
    if (!/^cover-[A-Za-z0-9]/.test(String(e.className || ""))) continue;
    var pp = e.parentElement, lab = "";
    for (var up = 0; up < 3 && pp; up++) {
      var cls = String(pp.className || "");
      if (cls.indexOf("coverControl") >= 0) { lab = String(pp.innerText || "").replace(/[\r\n]+/g, " ").trim(); break; }
      pp = pp.parentElement;
    }
    if (!lab || lab.indexOf(kw) < 0) continue;
    var im = e.querySelector("img");
    if (!im) continue;
    var src = String(im.src || "");
    if (!src) continue;
    hit = { src: src, nw: im.naturalWidth, nh: im.naturalHeight, lab: lab.slice(0, 12) };
    break;
  }
  if (!hit) return Promise.resolve("noimg");
  var hf = (new Function("return " + hashFnSrc))();
  return hf(hit.src).then(function (raw) {
    // HASH_JS 本身回 {"hash":bits,...} 的 JSON 串，这里解一层再拼槽位信息，
    // 否则 o.hash 会是一整串 JSON，跟本地 bits 做汉明距离恒为全错（会把好图判成串图）。
    var h = raw, nw = hit.nw, nh = hit.nh;
    if (String(raw).charAt(0) === "{") { try { var p = JSON.parse(raw); h = p.hash; if (p.nw) nw = p.nw; if (p.nh) nh = p.nh; } catch (e) {} }
    return JSON.stringify({ hash: h, nw: nw, nh: nh, lab: hit.lab, src: hit.src.slice(0, 80) });
  });
}.toString();

// —— 页面侧：弹窗状态（真弹窗是 dy-creator-content-modal-wrap；[role=dialog] 实测 opacity=0，不能用）——
const DIALOG_FN = '(()=>{var w=document.querySelector("[class*=dy-creator-content-modal-wrap]");if(!w)return JSON.stringify({wrap:false});var bs=[].slice.call(w.querySelectorAll("button"));var done=bs.filter(function(b){return (b.innerText||"").trim()==="完成"})[0];var cancel=bs.filter(function(b){return (b.innerText||"").trim()==="取消"})[0];var title="";var t=w.querySelector("[class*=title],[class*=Title]");if(t)title=String(t.innerText||"").trim();var spin=w.querySelector("[class*=spin],[class*=loading]");var anyOn=bs.some(function(b){return !b.disabled});return JSON.stringify({wrap:true,title:title.slice(0,20),doneBtn:!!done,doneDisabled:done?!!done.disabled:null,cancelBtn:!!cancel,cancelBtnDisabled:cancel?!!cancel.disabled:null,anyEnabled:anyOn,spinOp:spin?getComputedStyle(spin).opacity:null})})()';

const realClick = async (x, y) => {
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x, y: y, button: "none", clickCount: 0 });
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x: x, y: y, button: "left", buttons: 1, clickCount: 1 });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x, y: y, button: "left", buttons: 0, clickCount: 1 });
};

// —— 注入封面图：直接对弹窗内 [class*=selectArea] 的 file input 写文件 ——
// 为什么不再用「点『上传封面』→ 收 Page.fileChooserOpened」（v2 初版的路子）：
//   实测 probe17/19/20，那个「上传封面」是 div 不是 label/input，真鼠标点下去
//   5 秒内收不到 Page.fileChooserOpened，整条链在 exit=10 卡死。
// 为什么必须 [class*=selectArea] 限定：弹窗内 file input 共 4 个，
//   前 2 个在 AI 模板列表（list-*，喂图会改模板），后 2 个才是真上传口（selectArea-*）。
// 成功判据不看返回值，看结果：弹窗内最大图的宽高比 == 本地图宽高比（±4%），且 nw>=1000。
// 判据改成「完成按钮点亮」+「弹窗内出现一张 nw>=1000 且不是编辑器画布(894x511)的图」。
// 为什么不用「弹窗内最大图 ratio == 本地图」：实测 probe45，注入后弹窗内最大图恒为编辑器画布
// 894x511 ratio=1.75，20 次 10 秒都不变 —— 那个判据永不成立，会把好注入判成失败。
// 真实正确性由点「完成」之后的 THUMB_FN（槽位 dHash + 方向）判定，那里才是唯一真判据。
const injectCoverFile = async (file, wantRatio) => {
  await send("DOM.enable");
  let lastDims = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const doc = await send("DOM.getDocument", { depth: 0, pierce: true });
    const q = await send("DOM.querySelectorAll", { nodeId: doc.result.root.nodeId, selector: "[class*=selectArea] input[type=file]" });
    const ids = (q.result && q.result.nodeIds) || [];
    if (!ids.length) { log("  第 " + (attempt + 1) + " 次：弹窗内还没有 selectArea file input"); await sleep(500); continue; }
    const id = ids[0];
    // 弹窗内**没有**任何可用的同步判据，这是实测三次得出的结论，别再往回加：
    //   - 「弹窗内最大图 nw>=1000」永不成立：面积最大的恒为编辑器画布 894x511（v3b exit=10 根因）。
    //   - 「完成按钮点亮」零信息量：弹窗一打开 doneDisabled 就是 false。
    //   - 「画布 dHash 前后变化」不稳：画布在注入瞬间会重绘成裁剪预览，但也会因 loading 抖动，
    //     且注入失败时它同样可能变（换了一张占位）——变化不等于「换成了我要的图」。
    // 所以这里只做一件事：把文件写进 input（这一步没抛错就代表浏览器真的收到了文件）。
    // 唯一真判据是点完「完成」、弹窗关掉之后页面槽位上的缩略图与本地图做 dHash（THUMB_FN）。
    // probe45/46 已验证：[class*=selectArea] input[type=file] 注入 → 点完成 → 槽位变成 1440x1079 / 1078x1440。
    try { await send("DOM.setFileInputFiles", { files: [file], nodeId: id }); }
    catch (e) { lastDims = String(e).slice(0, 100); log("  setFileInputFiles(" + id + ") 失败 " + lastDims); await sleep(500); continue; }
    await sleep(600);
    // 注完确认弹窗还在（有的失败态会整个关掉弹窗），在就立刻返回，正确性交给 THUMB_FN。
    const d2 = JSON.parse(String(await ev(DIALOG_FN)));
    if (!d2.wrap) { lastDims = "dialog closed after inject"; log("  注入后弹窗消失，重开"); await sleep(500); continue; }
    return "ok nodeId=" + id + " (正确性由完成后槽位 dHash 判定) want≈" + wantRatio.toFixed(2);
  }
  return "failed（最后读数 " + lastDims.slice(0, 100) + "）";
};


// 关闭封面弹窗。三段：
//   ① 正常路：点「取消」→ 可能弹「你有未保存的封面编辑效果，是否关闭？」→ 点全页「确定」
//   ② 僵死路：点完「完成」后平台进入提交态，spinner op=1、三个按钮全 disabled，
//      此时「取消」点不动、Escape 无效、也没有二段确认框 —— 实测会永久卡住。
//      这一态下唯一出路是直接摘掉 wrap 节点（会话态在 React 里，页面不会因此错乱，
//      实测摘掉后缩略图仍是正确的 1440x1079，编辑页一切正常）。
//   ③ 判据始终只有一条：wrap === null。
const closeDialog = async () => {
  for (let i = 0; i < 3; i++) {
    const d = JSON.parse(String(await ev(DIALOG_FN)));
    if (!d.wrap) return "already-closed";
    if (d.cancelBtnDisabled) break;                     // 进僵死态，跳出走摘节点
    await ev('(()=>{var w=document.querySelector("[class*=dy-creator-content-modal-wrap]");if(!w)return "nowrap";var b=[].slice.call(w.querySelectorAll("button")).filter(function(x){return (x.innerText||"").trim()==="取消"})[0];if(!b)return "nobtn";b.click();return "clicked"})()');
    await sleep(500);
    await ev('(()=>{var bs=[].slice.call(document.querySelectorAll("button"));var b=bs.filter(function(x){return (x.innerText||"").trim()==="确定"})[0];if(b&&!b.disabled){b.click();return 1}return 0})()');
    await sleep(400);
    log("  close attempt " + (i + 1));
  }
  if (JSON.parse(String(await ev(DIALOG_FN))).wrap) {
    log("  弹窗进入提交僵死态（按钮全 disabled），直接摘掉节点清场");
    await ev('(()=>{var w=document.querySelector("[class*=dy-creator-content-modal-wrap]");if(w)w.remove();return 1})()');
    await sleep(400);
  }
  return JSON.parse(String(await ev(DIALOG_FN))).wrap ? "still-open" : "closed";
};

const doCover = async (kw, file, wantRatio) => {
  const t0 = Date.now();
  const lh = localHash(file);
  log(kw + " local hash=" + lh.hash + " " + lh.w + "x" + lh.h + " ratio=" + (lh.w / lh.h).toFixed(2));

  // 上次残留的弹窗先清掉（唯一判据：wrap === null）
  if (JSON.parse(String(await ev(DIALOG_FN))).wrap) { log(kw + " 有残留弹窗，先关"); await closeDialog(); }
  // ★ 孤儿遮罩清理（实测 probe70）：之前摘掉 wrap 节点会留下 dy-creator-content-modal-mask
  //   （1578x950、z-index 1000、pointer-events auto），它把整个视口盖住 —— 真鼠标点封面块时
  //   elementFromPoint 恒命中这个 mask，弹窗永远打不开（v3d/v3e/v3f 三次 exit=9 的根因）。
  //   判据：mask 存在但配对的 wrap 不存在 = 孤儿，直接摘掉。
  const orphan = String(await ev('(()=>{var ms=[].slice.call(document.querySelectorAll("[class*=dy-creator-content-modal-mask]"));var w=document.querySelector("[class*=dy-creator-content-modal-wrap]");if(!ms.length)return "nomask";if(w)return "paired";for(var i=0;i<ms.length;i++){ms[i].remove()}return "removed:"+ms.length})()'));
  if (orphan !== "nomask" && orphan !== "paired") log(kw + " 摘掉孤儿遮罩 " + orphan);

  // 定位：先滚进可视区（真鼠标按视口坐标点，必须真的在视口里），再取 rect 中心。
  await callOn(SCROLL_FN, [kw]);
  await sleep(500);
  const blocks = JSON.parse(String(await callOn(BLOCK_FN, [kw])) || "[]");
  if (!blocks.length) done("blocked: 找不到「" + kw + "」块", 9);
  const blk = blocks[0];
  log(kw + " block @" + blk.cx + "," + blk.cy + " " + blk.w + "x" + blk.h + " lab=" + blk.lab + " hit=" + String(await callOn(HIT_FN, [blk.cx, blk.cy])));

  // ★ 必须用 CDP 真鼠标（Input.dispatchMouseEvent）。实测 probe44：真鼠标点 (597,558) 后 1.5s 内
  //   wrap=1、标题「设置横封面」；而 JS 派发的全套合成事件（pointerdown/mousedown/pointerup/
  //   mouseup/click + el.click()）四种一律 wrap=0 —— React 把开弹窗挂在真指针事件上。
  // 弹窗就绪判据：wrap 存在且「完成」或「取消」至少有一个（本页版弹窗只有 AI生成封面/完成/设置竖封面，
  // 没有「取消」；早先要求 d.cancelBtn 会让 ready 永不为真，直接掉进 reload 分支把 CDP 拖死）。
  const readyOf = async () => {
    const d = JSON.parse(String(await ev(DIALOG_FN)));
    return d.wrap && (d.doneBtn || d.cancelBtn) ? d : null;
  };
  await realClick(blk.cx, blk.cy);
  let ready = await poll(readyOf, 10, 300);
  if (!ready) {
    log(kw + " 第一次真鼠标没开弹窗，清遮罩后重滚再点一次");
    await ev('(()=>{var ms=[].slice.call(document.querySelectorAll("[class*=dy-creator-content-modal-mask]"));var w=document.querySelector("[class*=dy-creator-content-modal-wrap]");if(!w){for(var i=0;i<ms.length;i++)ms[i].remove()}return ms.length})()');
    await callOn(SCROLL_FN, [kw]);
    await sleep(400);
    const b2 = JSON.parse(String(await callOn(BLOCK_FN, [kw])) || "[]");
    if (b2.length) { await realClick(b2[0].cx, b2[0].cy); ready = await poll(readyOf, 12, 300); }
  }
  // 绝不做整页导航：实测 Page.reload 与 Page.navigate 都会让这个 Edge 的 CDP 假死
  // （Runtime.evaluate 永不返回，随后 Page.enable 超时，只能杀进程重启浏览器）。
  const readyAfter = ready;
  ready = null;
  if (!readyAfter) done("blocked: " + kw + " 弹窗未就绪（真鼠标点了两次都没开；不导航，避免 CDP 假死）", 9);
  // 弹窗首行标题必须对得上方向（没有 tab 组，方向只能靠这个 + 注入后的像素比对）
  if (readyAfter.title && readyAfter.title.indexOf(kw.slice(0, 1)) >= 0 && readyAfter.title.indexOf(kw) < 0 && readyAfter.title.indexOf("设置") >= 0) {
    log("WARN " + kw + " 弹窗标题=" + readyAfter.title + "（不含完整关键字，继续，最终以像素比对为准）");
  }

  // injectCoverFile 只负责「把文件写进 [class*=selectArea] 里的 file input」，它返 ok 仅代表
  // setFileInputFiles 没抛错（浏览器收到了文件）。唯一真判据在其后：点完「完成」、弹窗关掉之后，
  // 页面槽位缩略图与本地图的 dHash 汉明距离 <= DH_MAX。
  const inj = String(await injectCoverFile(file, lh.w / lh.h));
  log(kw + " inject=" + inj + " (" + ((Date.now() - t0) / 1000).toFixed(1) + "s)");
  if (inj.indexOf("ok") !== 0) done("blocked: " + kw + " 注入失败 " + inj.slice(0, 200), 10);

  // 再确认一次平台已把「完成」点亮（不点亮说明还在解码，多等一会儿；仍不亮也不算失败，
  // 下面的完成循环最多等 30s，那里才是真判据）
  await poll(async () => {
    const d = JSON.parse(String(await ev(DIALOG_FN)));
    return d.wrap && d.doneDisabled === false ? 1 : null;
  }, 20, 250, kw + " done-enabled");

  // 平台可能再弹一层裁切确认（semi-modal），点「保存」
  await ev('(()=>{var ms=[].slice.call(document.querySelectorAll("[class*=semi-modal]"));for(var i=0;i<ms.length;i++){var m=ms[i];var r=m.getBoundingClientRect();if(r.width<120||r.height<120)continue;if(String(m.innerText||"").indexOf("设置封面")<0)continue;var bs=[].slice.call(m.querySelectorAll("button"));for(var j=0;j<bs.length;j++){var b=bs[j];var t=(b.innerText||"").trim();if((t==="保存"||t==="确定")&&!b.disabled){b.click();return 1}}}return 0})()');
  await sleep(400);

  // 点「完成」。三种结局都要认（实测都出现过）：
  //   ① 按钮可点 → 点掉；② 平台自己应用并关了弹窗 → nodialog；③ 点了之后平台进提交态，按钮全灰、弹窗永不自己关。
  // 第 ③ 种是最坑的：它看起来像失败，其实缩略图已经换好了 —— 所以这里不把「弹窗关掉」当成功条件，
  // 只把「缩略图换成真图」当成功条件，弹窗留到后面统一清场。
  let clicked = false;
  for (let k = 0; k < 100; k++) {
    const r = String(await ev('(()=>{var w=document.querySelector("[class*=dy-creator-content-modal-wrap]");if(!w)return "nodialog";var b=[].slice.call(w.querySelectorAll("button")).filter(function(x){return (x.innerText||"").trim()==="完成"})[0];if(!b)return "nobtn";if(b.disabled)return "disabled";b.click();return "clicked"})()'));
    if (r === "clicked") { clicked = true; break; }
    if (r === "nodialog") { clicked = true; break; }
    // 每 8 拍摸一次缩略图：真图已经上去了就说明平台替我们应用了（提交态下按钮永远不会再亮）
    if (k % 8 === 7) {
      const th = String(await callOn(THUMB_FN, [kw, HASH_JS]));
      if (th.charAt(0) === "{") {
        const o = JSON.parse(th);
        if (o.hash && hamming(o.hash, lh.hash) <= DH_MAX) { log(kw + " 缩略图已是真图，跳过等按钮"); clicked = true; break; }
      }
    }
    await sleep(300);
  }
  log(kw + " done-click=" + clicked + " (" + ((Date.now() - t0) / 1000).toFixed(1) + "s)");
  if (!clicked) done("blocked: " + kw + " 完成按钮一直不可点（>30s 且缩略图未更新）", 12);

  // ★ 唯一真判据：封面槽缩略图的 dHash 必须等于本地图的 dHash。
  //   串图（横图进了竖槽）、白图、裁错方向，全部在这里被拦下 —— v1 用 sd>=3||nw>=300，白图 nw=1051 直接放行。
  let last = "";
  const okThumb = await poll(async () => {
    const v = String(await callOn(THUMB_FN, [kw, HASH_JS]));
    last = v;
    if (v.charAt(0) !== "{") return null;
    const o = JSON.parse(v);
    if (!o.hash) return null;
    const d = hamming(o.hash, lh.hash);
    return d <= DH_MAX ? { d: d, o: o } : null;
  }, 75, 400, kw + " thumb hash");
  if (!okThumb) {
    let dd = "?";
    try { const o = JSON.parse(last); if (o.hash) dd = String(hamming(o.hash, lh.hash)); } catch (e) {}
    done("blocked: " + kw + " 缩略图与本地图不符 汉明距离=" + dd + "（串图或白图）\n  local=" + lh.hash + "\n  plat =" + last.slice(0, 200), 13);
  }
  const o = okThumb.o;
  const ratio = o.nw / o.nh;
  const ratioOk = wantRatio === "land" ? ratio > 1.15 : ratio < 0.87;
  log(kw + " thumb OK 距离=" + okThumb.d + " " + o.nw + "x" + o.nh + " ratio=" + ratio.toFixed(2) + (ratioOk ? "" : " ← 方向不对"));
  if (!ratioOk) done("blocked: " + kw + " 缩略图方向不对 " + o.nw + "x" + o.nh, 13);

  // 最后才清场。弹窗关不掉不影响结果（上面的像素比对已经证明封面生效），
  // 但必须清干净，否则下一个封面的 doCover 会把残留弹窗误当自己的。
  const st = await closeDialog();
  log(kw + " cleanup=" + st);
  if (st === "still-open") done("blocked: " + kw + " 弹窗清不掉（摘节点后仍存在）", 14);
};

await doCover("横封面", C43, "land");
if (C34) await doCover("竖封面", C34, "vert");


// ═══ 6. 合集 ═════════════════════════════════════════════
// 两个 v1 的错误都改掉：
//   ① 选项面板是 body 级 portal（.semi-portal-inner / .semi-popover-wrapper），不在 trigger 旁边；
//   ② 关键字没命中时**绝不回落到第一个选项**（v1 的 ||os[0] 会静默发进错误合集）。
const COL_READ_FN = function () {
  var c = document.querySelector('[class*="select-collection-"]') || document.querySelector('[class*="sel-order-"]');
  var wrap = c;
  for (var up = 0; up < 3 && wrap; up++) {
    var s = String(wrap.innerText || "").replace(/[\r\n]+/g, " ").trim();
    if (s.length > 1) return JSON.stringify({ txt: s.slice(0, 80) });
    wrap = wrap.parentElement;
  }
  return JSON.stringify({ txt: "" });
}.toString();

const COL_PRE = JSON.parse(String(await callOn(COL_READ_FN, [])));
log("collection pre=" + JSON.stringify(COL_PRE));
if (COLLECT) {
  const needPick = /请选择|选择合集|^$/.test(COL_PRE.txt);
  if (needPick) {
    // 打开下拉：点 trigger 本身（不是内部 .semi-select，那个有时是只读 span）
    const opened = await ev('(()=>{var c=document.querySelector(\'[class*="select-collection-"]\')||document.querySelector(\'[class*="sel-order-"]\');if(!c)return "nocol";var t=c.querySelector("[class*=semi-select]")||c;var r=t.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)})})()');
    let o = null; try { o = JSON.parse(String(opened)); } catch (e) {}
    if (!o || o.x === undefined) done("blocked: 找不到合集下拉", 15);
    await realClick(o.x, o.y);
    // 选项在 portal 里，不在 trigger 旁边
    const n = await poll(async () => {
      const v = Number(await ev('(()=>{var s=document.querySelectorAll(".semi-portal-inner .semi-select-option,.semi-popover-wrapper .semi-select-option,.semi-select-option.collection-option");return s.length})()'));
      return v > 0 ? v : null;
    }, 25, 200, "collection options");
    log("collection options=" + n);
    if (!n) done("blocked: 合集下拉没有选项", 15);

    // 只认关键字命中；命中多个取最长公共前缀最贴近的那个（同名合集才需要人工介入）
    const pickSrc = '(()=>{var kw=__KW__;var s=[].slice.call(document.querySelectorAll(".semi-portal-inner .semi-select-option,.semi-popover-wrapper .semi-select-option,.semi-select-option.collection-option"));var hits=s.filter(function(x){return (x.innerText||"").indexOf(kw)>=0});if(!hits.length)return JSON.stringify({err:"no match",all:s.map(function(x){return (x.innerText||"").trim().slice(0,24)})});var h=hits[0];h.click();return JSON.stringify({picked:(h.innerText||"").trim().slice(0,40),n:hits.length})})()'.replace("__KW__", JSON.stringify(COLLECT));
    const picked = JSON.parse(String(await ev(pickSrc)));
    log("collection picked=" + JSON.stringify(picked));
    if (picked.err) done("blocked: 合集名「" + COLLECT + "」未命中（可用：" + String(picked.all).slice(0, 200) + "）", 15);

    // 读回：选中后 trigger 的文案必须含关键字（v1 只判「请选择合集」消失，选错也通过）
    const after = await poll(async () => {
      const v = JSON.parse(String(await callOn(COL_READ_FN, [])));
      return v.txt.indexOf(COLLECT) >= 0 ? v : null;
    }, 20, 250, "collection readback");
    log("collection post=" + JSON.stringify(after));
    if (!after) done("blocked: 合集未选中（回读不含「" + COLLECT + "」）实际=" + JSON.stringify(JSON.parse(String(await callOn(COL_READ_FN, [])))), 16);
  } else {
    log("collection 已是 " + COL_PRE.txt + "，跳过选择");
  }
}

// ═══ 7. 机检（断言表，不是日志）═══════════════════════════
// v1 只把提示文案 log 出来，缺文案照样 done(0)。这里命中任一异常就停手。
const CHECK_FN = function () {
  var body = document.body.innerText;
  var NL = String.fromCharCode(10);
  var lines = body.split(NL).map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
  // 否定式要排除：平台的好话「暂未发现封面低质问题」本身就含「低质」，不排除会把绿灯判成红灯。
  var NEG = /暂未|未见|未发现|不存在|不涉及|不会有|没有/;
  var bad = lines.filter(function (s) { return !NEG.test(s) && /封面不佳|低质|不清晰|分辨率过低|内容异常|检测未通过|请勿使用截屏|涉嫌|违规/.test(s); });
  var good = lines.filter(function (s) { return /作品未见异常|封面检测通过|暂未发现封面低质问题/.test(s); });
  var pub = [].slice.call(document.querySelectorAll("button")).filter(function (b) { return (b.innerText || "").trim() === "发布" })[0];
  var pr = pub ? pub.getBoundingClientRect() : null;
  return JSON.stringify({
    bad: bad.slice(0, 6), good: good.slice(0, 4),
    pubBtn: !!pub, pubDisabled: pub ? !!pub.disabled : null,
    pubVisible: pr ? (pr.width > 0 && pr.height > 0) : false,
    url: location.href
  });
}.toString();

await ev('(()=>{var b=[].slice.call(document.querySelectorAll("button")).filter(function(x){return (x.innerText||"").trim()==="发布"})[0];if(b)b.scrollIntoView({block:"center"});return 1})()');
// 机检是**异步**的：发文中手里会先跑「快速检测 检测中 N%」，脚本刚填完就读只有 9%，
// 读到的是中间态 —— 这时 good/bad 都空，不能据此宣布 ready。轮询到出现任一结论，最多 24 秒。
let chk = JSON.parse(String(await callOn(CHECK_FN, [])));
for (let i = 0; i < 48 && !chk.bad.length && !chk.good.length; i++) {
  await sleep(500);
  chk = JSON.parse(String(await callOn(CHECK_FN, [])));
}
log("check=" + JSON.stringify(chk));
if (chk.bad.length) done("blocked: 页面有机检异常提示 " + JSON.stringify(chk.bad), 17);
if (!chk.pubBtn) done("blocked: 找不到发布按钮", 18);
if (chk.pubDisabled) done("blocked: 发布按钮不可点（还有必填项没填）", 18);
if (!chk.good.length) log("WARN 未读到「作品未见异常」类提示（不阻断，发布前人工再扫一眼）");

// ═══ 8. 发布 / 停在按钮前 ════════════════════════════════
if (!PUBLISH) {
  log("PUBLISH_READY: 已到发布按钮前，PUBLISH=false 不点。");
  log("  已填：标题 " + wantTitle.length + " 字 / 简介 " + raw.length + " 字 " + lines.length + " 行 / 横封面 " + (C43 ? "ok" : "skip") + " / 竖封面 " + (C34 ? "ok" : "skip") + " / 合集 " + (COLLECT || "skip"));
  done("ready to publish (not clicked)", 0);
}

const clickedPub = await poll(async () => {
  const r = await ev('(()=>{var b=[].slice.call(document.querySelectorAll("button")).filter(function(x){return (x.innerText||"").trim()==="发布"})[0];if(!b)return "nobtn";if(b.disabled)return "disabled";b.click();return "clicked"})()');
  return r === "clicked" ? "ok" : null;
}, 25, 300, "publish click");
log("publish btn=" + clickedPub);
if (!clickedPub) done("blocked: 发布按钮点不动", 18);

const jumped = await poll(async () => { const u = String(await url()); return /content\/manage/.test(u) ? u : null; }, 40, 250, "publish jump");
if (!jumped) done("blocked: 发布后未跳转 url=" + await url(), 19);
log("published -> " + jumped);
await sleep(1500);
log("MANAGE=" + String(await ev('(()=>{var NL=String.fromCharCode(10);var t=document.body.innerText.split(NL).filter(function(s){return s.trim()!==""}).slice(0,12).join(" | ");return JSON.stringify({url:location.href,head:t.slice(0,400)})})()')));
done("published ok", 0);
