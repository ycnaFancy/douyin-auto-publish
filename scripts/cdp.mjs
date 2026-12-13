#!/usr/bin/env node
/**
 * cdp.mjs — 抖音发布链的 CDP 兜底客户端（bsk 停手时用）
 *
 * 只依赖 node 内置模块。全部子命令都带超时 + 结束时 close()，不会挂住进程。
 *
 * 用法（在任意目录）：
 *   node scripts/cdp.mjs status
 *   node scripts/cdp.mjs url
 *   node scripts/cdp.mjs eval "document.title"
 *   node scripts/cdp.mjs eval --file probe.js
 *   node scripts/cdp.mjs dialog
 *   node scripts/cdp.mjs page
 *   node scripts/cdp.mjs shot shots/x.png
 *   node scripts/cdp.mjs files '[role=dialog] input[type=file]'
 *   node scripts/cdp.mjs inject canvas <COVER_4X3>   ← 推荐：按父链自动挑画布主图那个 input
 *   node scripts/cdp.mjs inject 2 <COVER_4X3>        ← 序号法，只在 files 已确认过时用
 *   node scripts/cdp.mjs overlay                     ← 查/摘 browser-skill-overlay（吃鼠标事件的元凶）
 *   node scripts/cdp.mjs click 730 530               ← 真实鼠标三段，会自动绕过 overlay
 *   node scripts/cdp.mjs clicktext 完成           ← 命中 overlay 自动改走页面内 .click()
 *   node scripts/cdp.mjs clicktext 完成 --js      ← 强制走页面内 .click()
 *
 *   ── 渲染进程卡死专用（这三个不经过 page 级 ws，哑掉时照样能用）──
 *   node scripts/cdp.mjs targets                    ← 列出所有 page target（id / url / 序号）
 *   node scripts/cdp.mjs revive                     ← 从 browser 端点关掉 creator.douyin.com 的所有 page
 *   node scripts/cdp.mjs kill <targetId|序号>        ← 精确关掉某一个
 *
 *   ── 原则六闸门（没有它，这条链会被切成十几个探针）──
 *   node scripts/cdp.mjs init    ← 一体化脚本第一行调用，解锁并清零计数
 *   node scripts/cdp.mjs gate    ← 看当前计数（只读）
 *
 * 端口默认 9311（launch-edge.ps1 的 -Port），可用 --port 覆盖。
 */
import fs from 'node:fs';
import path from 'node:path';
import { gateTick, GATE_BANNER } from './gate.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
let port = 9311;
const rest = [];
for (let i = 1; i < argv.length; i++) {
  if (argv[i] === '--port') { port = Number(argv[++i]); }
  else rest.push(argv[i]);
}

// ⚠️ 定时器一律 unref()。Promise.race 里那个 20s 超时如果不清掉，进程会一直挂到它到期才退出
// —— 2026-12-08 实测每条 cdp.mjs 命令都白等 20 秒（真实 CDP 往返只有 36ms）。
const T = (ms, label) => {
  let t;
  const p = new Promise((_, rej) => { t = setTimeout(() => rej(new Error('timeout: ' + label + ' after ' + ms + 'ms')), ms); });
  if (t && t.unref) t.unref();
  return p;
};

async function listTargets() {
  return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
}

// ⚠️ 2026-12-08：旧版兜底是「匹配不上就随便拿第一个 page」——多标签时会悄悄选错 tab，
// 表现为「录制进程没匹配到页面」或命令作用在错误的页面上。现在只认严格匹配：
//   ① url 含 creator.douyin.com  ② 只有一个 page 时用它  ③ 否则报错并列出候选，由人决定。
async function pickPage() {
  const list = await listTargets();
  const pages = list.filter(t => t.type === 'page');
  const hit = pages.find(t => /creator\.douyin\.com/.test(t.url || ''));
  if (hit) return hit;
  if (pages.length === 1) return pages[0];
  if (!pages.length) throw new Error('no page target on port ' + port);
  throw new Error('ambiguous target on port ' + port + ' — ' + pages.length + ' pages, none is creator.douyin.com:\n' +
    pages.map((t, i) => '  [' + i + '] ' + t.url).join('\n') +
    '\n先跑 cdp.mjs targets 看清，再用 cdp.mjs kill 指定要关的那个。');
}

async function connect() {
  const page = await pickPage();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pend = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  // ⚠️ 这个 setTimeout 必须 clearTimeout：不清的话 Node 的事件循环会一直等它，
  // 每条命令都白搭 8 秒才退出（2026-12-08 实测 36ms 的连接被拖成 8085ms 进程寿命）。
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('ws open timeout')), 8000);
    timer.unref && timer.unref();
    ws.addEventListener('open', () => { clearTimeout(timer); res(); });
    ws.addEventListener('error', (e) => { clearTimeout(timer); rej(e); });
  });
  const send = (method, params = {}) => Promise.race([
    new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); }),
    T(20000, method),
  ]);
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    const rr = r.result || {};
    if (rr.exceptionDetails) return 'EXC: ' + JSON.stringify(rr.exceptionDetails.exception && rr.exceptionDetails.exception.description || rr.exceptionDetails.text).slice(0, 400);
    return rr.result ? rr.result.value : undefined;
  };
  const shot = async (out) => {
    const cap = await send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, Buffer.from(cap.result.data, 'base64'));
    return { file: out, bytes: fs.statSync(out).size };
  };
  // browser-skill-overlay 是扩展注入的浮层，会吃掉 Input.dispatchMouseEvent（elementFromPoint 返回它）。
  // 置 pointer-events:none 即可让事件穿透，不用 remove()（remove 会把 bsk 的面板也一起干掉）。
  const clearOverlay = () => ev(`(() => {
    const os = [...document.querySelectorAll('browser-skill-overlay')];
    if (!os.length) return 'no overlay';
    os.forEach(o => { o.style.pointerEvents = 'none'; });
    return 'overlay pointer-events=none x' + os.length;
  })()`);
  const topAt = (x, y) => ev(`(() => {
    const e = document.elementFromPoint(${x}, ${y});
    if (!e) return 'null';
    return (e.tagName || '?') + '.' + String(e.className || '').split(' ')[0]
         + ' | ' + String(e.innerText || '').replace(/\\s+/g, ' ').slice(0, 24);
  })()`);
  const click = async (x, y) => {
    await clearOverlay();
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await new Promise(r => setTimeout(r, 60));
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  // callFunctionOn：把大参数（封面 base64）当 CDP 参数传，绕开 JS 源码解析
  const callOn = async (fnSrc, args) => {
    const doc = await send('Runtime.evaluate', { expression: 'document' });
    const objectId = doc.result && doc.result.result && doc.result.result.objectId;
    if (!objectId) throw new Error('no document objectId');
    const r = await send('Runtime.callFunctionOn', {
      objectId: objectId,
      functionDeclaration: fnSrc,
      arguments: (args || []).map(v => ({ value: String(v) })),
      returnByValue: true,
      awaitPromise: true,
      userGesture: true,
    });
    const rr = r.result || {};
    if (rr.exceptionDetails) return 'EXC: ' + JSON.stringify((rr.exceptionDetails.exception && rr.exceptionDetails.exception.description) || rr.exceptionDetails.text).slice(0, 400);
    return rr.result ? rr.result.value : undefined;
  };
  // 页面内 .click()：overlay 吃鼠标事件时唯一还能走通的一条路（实测弹窗「完成」只认它）
  const clickTextJs = (t) => ev('(function(){var b=Array.prototype.slice.call(document.querySelectorAll("button")).filter(function(x){return (x.innerText||"").trim()===' + JSON.stringify(t) + ';})[0];if(!b)return "no button";b.click();return "js-clicked";})()');
  return { page, send, ev, callOn, clickTextJs, shot, click, topAt, clearOverlay, close: () => { try { ws.close(); } catch {} } };
}

const FILE_INSPECT = `(() => {
  const sel = SEL;
  return JSON.stringify([...document.querySelectorAll(sel)].map((e, i) => {
    const q = e.getBoundingClientRect();
    return { i, vis: !!(q.width && q.height), r: [Math.round(q.x), Math.round(q.y), Math.round(q.width), Math.round(q.height)],
             accept: (e.getAttribute('accept') || '').slice(0, 24),
             chain: [e.parentElement, e.parentElement && e.parentElement.parentElement].map(p => p ? (String(p.className || '').split(' ')[0] || p.tagName) : '-') };
  }));
})()`;

// 注入封面：不要把这个函数做成「内联 base64 的字符串模板」。500KB 的 base64 拼进 JS 源码后
// V8 解析会报 missing ) after argument list（实测 cover-4x3.png 一次必炸）。
// 正解：Runtime.callFunctionOn 把 base64 当参数传（JSON 通道，不经过 JS 解析器）。
const INJECT_FN = function (b64, name, type, pick) {
  var scope = document.querySelector('[role=dialog]') || document;
  var ins = Array.prototype.slice.call(scope.querySelectorAll('input[type=file]'));
  var chainOf = function (e) {
    var a = [];
    var p = e.parentElement;
    for (var i = 0; i < 6 && p; i++, p = p.parentElement) a.push(String(p.className || '').split(' ')[0] || p.tagName);
    return a.join(' > ');
  };
  var el = null;
  if (pick === 'canvas') {
    el = ins.filter(function (e) { return /canvas|selectArea|main/.test(chainOf(e)); })[0] || null;
  } else {
    var idx = Number(pick);
    el = idx < 0 ? ins[ins.length + idx] : ins[idx];
  }
  if (!el) return 'no input (pick=' + pick + ', total=' + ins.length + ') | ' + ins.map(chainOf).join(' || ');
  var bin = atob(b64);
  var arr = new Uint8Array(bin.length);
  for (var k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
  var f = new File([arr], name, { type: type });
  var dt = new DataTransfer();
  dt.items.add(f);
  el.files = dt.files;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return 'ok files=' + el.files.length + ' size=' + f.size + ' | picked=' + chainOf(el).slice(0, 70) + ' | total=' + ins.length;
}.toString();
// ═══ 渲染进程卡死时的恢复路径（2026-12-08 实测形态）══════════════════════
// 症状：/json/list 还响应（browser 进程活着），但 Runtime.evaluate /
// Page.captureScreenshot 全部 20s 超时（渲染进程哑了）。此时 connect() 那条
// page 级 WebSocket 就是个哑巴，所有子命令必然超时 —— 重试无用。
//
// 唯一有效动作：从 **browser 端点** 关掉那个 target，让 DSH/宿主自己重建页面。
// browser 端点的 ws 走 /json/version 的 webSocketDebuggerUrl，不经过渲染进程，
// 所以它照样有应答。这也正是 mem-guard.mjs 的 HANG_RECOVER 用的手法。
async function browserWs() {
  const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const url = v.webSocketDebuggerUrl;
  if (!url) throw new Error('no webSocketDebuggerUrl on /json/version');
  const ws = new WebSocket(url);
  let id = 0;
  const pend = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('browser ws open timeout')), 5000);
    timer.unref && timer.unref();
    ws.addEventListener('open', () => { clearTimeout(timer); res(); });
    ws.addEventListener('error', (e) => { clearTimeout(timer); rej(e); });
  });
  const send = (method, params = {}) => Promise.race([
    new Promise(res => { const i = ++id; pend.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); }),
    T(8000, method),
  ]);
  return { ws, send, close: () => { try { ws.close(); } catch {} } };
}

// 关掉一个 target（真的把渲染进程带走）。targetId 来自 /json/list 的 id 字段。
//
// ⚠️ 2026-12-08 实测踩到：Edge 关掉**最后一个** page 时会**整个浏览器退出**
// （msedge 进程数归 0，9311 端口消失，profile 还在但要重新 launch）。所以在关之前
// 先开一个 about:blank 占位 tab，保证浏览器里始终至少有一个窗口。
async function closeTarget(targetId, { keepAlive = true } = {}) {
  const b = await browserWs();
  try {
    let spare = null;
    if (keepAlive) {
      const list = await listTargets();
      const pages = list.filter(t => t.type === 'page');
      if (pages.length <= 1) {
        const c = await b.send('Target.createTarget', { url: 'about:blank' });
        spare = c.result && c.result.targetId;
      }
    }
    const r = await b.send('Target.closeTarget', { targetId });
    // 占位 tab 用完就收掉？不行 —— 收掉又变成 0 个 window。留着，让人自己关。
    return Object.assign({}, r.result || r.error || {}, spare ? { spareTarget: spare } : {});
  } finally { b.close(); }
}

const main = async () => {
  if (!cmd) { console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]); return; }

  // ── 原则六闸门（实现在 scripts/gate.mjs）：init / gate 在这里就返回，不连浏览器 ──
  const gate = gateTick(cmd, port);
  if (gate.msg) console.log(gate.msg);
  if (gate.block) { console.error(GATE_BANNER); process.exitCode = 2; return; }
  if (cmd === 'init' || cmd === 'gate') return;
  // ── 下面三个子命令**不碰 page 级 ws**，所以渲染进程哑了它们照样能用 ──
  if (cmd === 'targets') {
    const list = await listTargets();
    console.log(JSON.stringify(list.filter(t => t.type === 'page').map((t, i) => ({ i, id: t.id, url: t.url, title: (t.title || '').slice(0, 60) })), null, 2));
    return;
  }
  if (cmd === 'kill' || cmd === 'revive') {
    // kill <id|index>  关掉指定 target（渲染进程随之消失）
    // revive           先关掉所有 creator.douyin.com 的 page，再提示重新打开
    let ids = [];
    const list = await listTargets();
    const pages = list.filter(t => t.type === 'page');
    if (cmd === 'revive') {
      ids = pages.filter(t => /creator\.douyin\.com/.test(t.url || '')).map(t => t.id);
      if (!ids.length) { console.log('没有 creator.douyin.com 的 page 可关。用 targets 看看现状。'); return; }
    } else {
      const arg = String(rest[0] || '');
      if (!arg) { console.log('usage: cdp.mjs kill <targetId|index>   （先跑 targets 看 id 与序号）'); return; }
      const byIdx = /^\d+$/.test(arg) ? pages[Number(arg)] : null;
      ids = [byIdx ? byIdx.id : arg];
    }
    for (const id of ids) {
      const r = await closeTarget(id);
      console.log('closed ' + id + ' -> ' + JSON.stringify(r));
    }
    console.log('已从 browser 端点关闭。宿主（DSH/Edge）通常会自己重建页面；若没有，用 launch-edge.ps1 -StartUrl 重新打开上传页，cookie 在 profile 里，不需要重新扫码。');
    return;
  }

  const c = await connect();
  try {
    if (cmd === 'status') {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      console.log(JSON.stringify(list.filter(t => t.type === 'page').map(t => ({ url: t.url, id: t.id })), null, 2));
    } else if (cmd === 'url') {
      console.log(await c.ev('location.href'));
    } else if (cmd === 'eval') {
      const expr = rest[0] === '--file' ? fs.readFileSync(rest[1], 'utf8') : rest[0];
      const v = await c.ev(expr);
      console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
    } else if (cmd === 'dialog') {
      console.log(await c.ev(`(()=>{const d=document.querySelector('[role=dialog]');return d?d.innerText.replace(/\\s+/g,' '):'no dialog';})()`));
    } else if (cmd === 'page') {
      console.log(await c.ev(`document.body.innerText.replace(/\\s*\\n\\s*/g,' | ').slice(0,3000)`));
    } else if (cmd === 'shot') {
      console.log(JSON.stringify(await c.shot(rest[0] || 'shot.png')));
    } else if (cmd === 'files') {
      console.log(await c.ev(FILE_INSPECT.replace('SEL', JSON.stringify(rest[0] || 'input[type=file]'))));
    } else if (cmd === 'inject') {
      // pick: 'canvas'（推荐，按父链挑画布主图）| 数字序号 | 负数（-1 = 最后一个）
      const pick = String(rest[0]);
      const file = rest[1];
      if (!file) { console.log('usage: inject <canvas|index> <file>'); return; }
      const buf = fs.readFileSync(file);
      const ext = path.extname(file).toLowerCase();
      const type = ext === '.png' ? 'image/png' : (ext === '.jpg' || ext === '.jpeg') ? 'image/jpeg' : 'video/mp4';
      console.log(await c.callOn(INJECT_FN, [buf.toString('base64'), path.basename(file), type, pick]));
    } else if (cmd === 'overlay') {
      // 查 / 摘掉 browser-skill-overlay：它会让 click 全哑。默认只摘 pointer-events，不 remove。
      const sub = rest[0] || 'clear';
      const out = await c.ev(`(() => {
        const os = [...document.querySelectorAll('browser-skill-overlay')];
        const rect = os.map(o => { const q = o.getBoundingClientRect(); return [Math.round(q.x), Math.round(q.y), Math.round(q.width), Math.round(q.height)]; });
        if ('${sub}' === 'list') return JSON.stringify({ n: os.length, rect });
        os.forEach(o => { o.style.pointerEvents = 'none'; });
        return JSON.stringify({ n: os.length, rect, act: 'pointer-events=none' });
      })()`);
      console.log(out);
    } else if (cmd === 'top') {
      console.log(await c.topAt(Number(rest[0]), Number(rest[1])));
    } else if (cmd === 'click') {
      await c.click(Number(rest[0]), Number(rest[1]));
      console.log('clicked ' + rest[0] + ',' + rest[1] + ' (overlay bypassed)');
    } else if (cmd === 'clicktext') {
      const forceJs = rest.indexOf('--js') >= 0;
      const t = rest.filter(x => x !== '--js')[0];
      // ⚠ 抖音很多「按钮」是 div + span，不是 <button>：封面那两个「选择封面」就全都是 DIV
      //   （div.cover-Jg3T4p / div.filter-k_CjvJ / div.title-wA45Xd）。只查 <button> 会报 button not found，
      //   所以查不到时回退到任意可见元素里「文本完全相等且面积最小」的那个（最深的一层，点它会冒泡到可点容器）。
      // ⚠ 这个 filter 的回调里必须有 return。少一个 return，回调变成「求值后丢弃」的语句，
      //   filter 永远拿到 undefined，hit 恒空，clicktext 对任何存在的按钮都报 no clickable element
      //   （2026-12-08 实测：弹窗里「完成」明明在 1095,689，仍报找不到）。
      const pos = await c.ev('(function(){var all=Array.prototype.slice.call(document.querySelectorAll("button,div,span,a,li"));var hit=all.filter(function(x){return (x.innerText||"").trim()===' + JSON.stringify(t) + ';}).filter(function(x){return x.offsetParent!==null;});if(!hit.length)return "null";hit.sort(function(a,b){var ra=a.getBoundingClientRect(),rb=b.getBoundingClientRect();return ra.width*ra.height-rb.width*rb.height;});var b=hit[0];var r=b.getBoundingClientRect();return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),dis:!!b.disabled||/disabled/.test(b.className||""),tag:b.tagName,cls:(b.className||"").toString().slice(0,40)});})()');
      if (pos === 'null' || pos === 'EXC') { console.log('no clickable element with text: ' + t); return; }
      const p = JSON.parse(pos);
      // 弹窗按钮在图片检测期间会集体 disabled，点了白点还可能把状态搞脏 —— 读到 dis 就停，让调用方等几秒再来。
      if (p.dis) { console.log('REFUSED: button "' + t + '" is disabled at ' + p.x + ',' + p.y + ' — wait a few seconds and retry'); return; }
      const top = String(await c.topAt(p.x, p.y));
      // browser-skill-overlay 盖在按钮上时，真实鼠标三段会被它吃掉（返回 clicked 但弹窗纹丝不动）。
      // 实测只有页面内 .click() 能过 —— 命中 overlay 就自动切过去，不用调用方判断。
      if (forceJs || /BROWSER-SKILL-OVERLAY/.test(top)) {
        const r = await c.clickTextJs(t);
        console.log('clicked (js) ' + (p.tag || 'button') + ' "' + t + '" at ' + p.x + ',' + p.y + ' | ' + r + ' | why=' + (forceJs ? 'forced --js' : 'overlay covers point'));
        return;
      }
      await c.click(p.x, p.y);
      console.log('clicked ' + (p.tag || 'button') + ' "' + t + '" at ' + p.x + ',' + p.y + ' | top=' + await c.topAt(p.x, p.y) + (p.cls ? ' | cls=' + p.cls : ''));
    } else {
      console.log('unknown command: ' + cmd);
    }
  } finally {
    c.close();
  }
};

main().catch(e => { console.error('ERR: ' + e.message); process.exitCode = 1; });