#!/usr/bin/env node
/**
 * 扩展装载 + cookie 注入（一条龙；cookies.json 不存在时自动只装扩展）。
 *
 * 为什么不用 --load-extension：Edge/Chrome 137+ 会给命令行装载的未打包扩展打上
 * disable_reasons = [16777216]（DISABLE_UNSUPPORTED_DEVELOPER_EXTENSION），
 * 而开发者模式存在受 MAC 保护的 Secure Preferences 里，外部改不动。
 * 正解是带 --enable-unsafe-extension-debugging 启动，再用 CDP Extensions.loadUnpacked。
 *
 * 前置：Edge 已带调试端口跑着（用 scripts/launch-edge.ps1 起）。
 * 用法：node bootstrap-browser.mjs
 *   装扩展 + 注入 cookie。state\cookies.json 不存在 = 只装扩展、跳过注入（原 load-extension.mjs 的能力，
 *   已合并进来）。只想装扩展不碰 cookie：设 BSK_COOKIE_FILE 指向一个不存在的路径即可。
 * 退出码：0 = service worker 起来了；1 = 装载失败；2 = 装载成功但 SW 未起（profile 已被拉黑）
 *
 * 环境变量（都有默认值，一般不用设）：
 *   BSK_CDP_PORT     默认 9311
 *   BSK_EXT_PATH     默认 <skill>\state\bsk-ext\unpacked
 *   BSK_COOKIE_FILE  默认 <skill>\state\cookies.json（不存在则跳过注入）
 *
 * 所有默认路径都从本脚本位置推导（<skill>/scripts/ -> <skill>/state/），
 * 不写死盘符、不写死用户名：整个 skill 目录搬到哪都跟着走。
 */
// 全新 profile + 运行时装载扩展 + 注入 cookie 的一体化引导
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(SKILL_ROOT, 'state');
const PORT = Number(process.env.BSK_CDP_PORT || 9311);
const EXT_PATH = process.env.BSK_EXT_PATH || path.join(STATE_DIR, 'bsk-ext', 'unpacked');
const COOKIE_FILE = process.env.BSK_COOKIE_FILE || path.join(STATE_DIR, 'cookies.json');

const ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
const send = (m, p = {}, s) => new Promise((res, rej) => {
  const i = ++id;
  const t = setTimeout(() => { pending.delete(i); rej(new Error('timeout ' + m)); }, 20000);
  pending.set(i, x => { clearTimeout(t); res(x); });
  const msg = { id: i, method: m, params: p }; if (s) msg.sessionId = s;
  ws.send(JSON.stringify(msg));
});
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise(r => ws.onopen = r);

// 1. 装扩展
const load = await send('Extensions.loadUnpacked', { path: EXT_PATH });
if (load.error) { console.log('load failed: ' + JSON.stringify(load.error)); process.exit(1); }
const extId = load.result.id;
console.log('ext loaded: ' + extId);

// 2. 注入 cookie（Storage.setCookies 是浏览器级方法；Network.setCookie 要 target session，浏览器级调用一律失败）
let raw = [];
try {
  const parsed = JSON.parse(await readFile(COOKIE_FILE, 'utf8'));
  // 两种落盘格式都认：裸数组 / {savedAt, login, cookies:[...]}
  raw = Array.isArray(parsed) ? parsed : (parsed.cookies || []);
} catch {
  console.log('cookies: 跳过（' + COOKIE_FILE + ' 不存在，浏览器里已有的 cookie 保留不动）');
  raw = null;
}
// 过期过滤：落盘时 CDP 对会话 cookie 也会给一个远期 expires（实测拿到 2027 年），
// 照着注进去只会得到一堆「看着像登录、点开是扫码墙」的废票。所以先按真实时间筛一遍。
const NOW_S = Date.now() / 1000;
const LOGIN_KEYS = ['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt', 'sid_guard'];
const dropped = [];
const cookies = (raw || []).filter(c => {
  const exp = typeof c.expires === 'number' ? c.expires : (typeof c.expirationDate === 'number' ? c.expirationDate : 0);
  if (exp > 0 && exp < NOW_S) { dropped.push(c.name + '(过期)'); return false; }
  if (c.session === true) { dropped.push(c.name + '(session)'); return false; }
  if (typeof c.value !== 'string' || !c.value) { dropped.push(c.name + '(空值)'); return false; }
  return true;
}).map(c => {
  const o = { name: c.name, value: c.value, domain: c.domain, path: c.path || '/' };
  const exp = typeof c.expires === 'number' ? c.expires : (typeof c.expirationDate === 'number' ? c.expirationDate : 0);
  if (exp > 0) o.expires = exp;
  o.httpOnly = !!c.httpOnly;
  o.secure = !!c.secure;
  if (c.sameSite && ['Strict','Lax','None'].includes(c.sameSite)) o.sameSite = c.sameSite;
  return o;
});
if (dropped.length) console.log('cookies: 丢弃 ' + dropped.length + ' 条不可用（' + dropped.slice(0, 6).join(', ') + (dropped.length > 6 ? ' …' : '') + '）');
if (!raw || !raw.length) { /* 没东西可注入 */ }
const setr = cookies.length ? await send('Storage.setCookies', { cookies }) : { result: null };
if (cookies.length) console.log('cookies: ' + (setr.error ? 'ERR ' + JSON.stringify(setr.error) : 'set ' + cookies.length));
const chk = await send('Storage.getCookies', {});
const live = (chk.result?.cookies || []).filter(c => /douyin/i.test(c.domain));
console.log('verify douyin cookies now = ' + live.length);
// 真正有意义的判据：五张登录票里有几张「存在且没过期」，而不是 cookie 总数。
const okKeys = live.filter(c => LOGIN_KEYS.includes(c.name) && (!c.expires || c.expires < 0 || c.expires > NOW_S)).map(c => c.name);
console.log('login tickets: ' + (okKeys.length ? okKeys.join(', ') : 'NONE（这套票已废，页面会落扫码墙 —— 需要人扫一次码）'));

// 3. 等扩展 service worker
await new Promise(r => setTimeout(r, 4000));
const t = await send('Target.getTargets');
const sw = t.result.targetInfos.filter(x => (x.url || '').includes(extId));
console.log('service_worker: ' + (sw.length ? 'up' : 'not found'));
ws.close();
process.exit(sw.length ? 0 : 2);
