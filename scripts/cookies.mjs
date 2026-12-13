#!/usr/bin/env node
/**
 * cookie 持久化：登录一次 → 落盘 → 之后每次冷启动注入，避开「会话 cookie 关机即失」。
 *
 * 用法：
 *   node cookies.mjs dump  [PORT]   导出当前登录态到 <skill>\state\cookies.json
 *   node cookies.mjs load  [PORT]   冷启动后注入（先注入再访问抖音）
 *   node cookies.mjs watch [PORT]   常驻，每 25 秒 dump 一次
 *
 * 两条硬约束（都是实测踩出来的）：
 *   1) 走浏览器级 socket + Storage.*Cookies。Network.getAllCookies / Network.setCookie
 *      是 target 级方法，在浏览器级 socket 上调用会静默返回 result === undefined。
 *   2) 绝不调 Network.enable —— 在有持续流量的页面上它永不返回，整个脚本静默挂死。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// state 目录跟脚本走（<skill>/scripts/ -> <skill>/state/），不写死盘符与用户名
const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.join(SKILL_ROOT, 'state');
const FILE = path.join(ROOT, 'cookies.json');
const mode = process.argv[2] || 'dump';
const port = process.argv[3] || '9311';

const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(4000) })).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
await new Promise((r, rej) => {
  ws.addEventListener('open', r);
  ws.addEventListener('error', rej);
  setTimeout(() => rej(new Error('ws timeout')), 8000);
});
const send = (method, params = {}) => new Promise((res, rej) => {
  const i = ++id;
  const t = setTimeout(() => { pending.delete(i); rej(new Error('cdp timeout: ' + method)); }, 10000);
  pending.set(i, (m) => { clearTimeout(t); res(m); });
  ws.send(JSON.stringify({ id: i, method, params }));
});

const DY = /douyin|bytedance|toutiao/i;
const pick = (all) => all.filter((c) => DY.test(c.domain)).map(
  ({ name, value, domain, path: p, expires, httpOnly, secure, sameSite }) =>
    ({ name, value, domain, path: p, expires, httpOnly, secure, sameSite }));

const dumpNow = async () => {
  const r = await send('Storage.getCookies', {});
  if (!r.result) throw new Error('Storage.getCookies 没返回 result（浏览器级 socket 上不该发生）');
  const keep = pick(r.result.cookies || []);
  const hasLogin = keep.some((c) => c.name === 'sessionid' || c.name === 'sid_tt');
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ savedAt: new Date().toISOString(), login: hasLogin, cookies: keep }, null, 2));
  return { keep, hasLogin };
};

const sameSite = (v) => {
  const s = String(v || '').toLowerCase();
  if (s === 'no_restriction' || s === 'none') return 'None';
  if (s === 'lax') return 'Lax';
  if (s === 'strict') return 'Strict';
  return undefined;
};

if (mode === 'watch') {
  let last = -1;
  const tick = async () => {
    try {
      const { keep, hasLogin } = await dumpNow();
      if (keep.length !== last || hasLogin) {
        last = keep.length;
        console.log(new Date().toISOString() + ' dump=' + keep.length + ' login=' + hasLogin);
      }
    } catch { /* 浏览器关了或忙，下轮再试 */ }
  };
  await tick();
  setInterval(tick, 25000);
} else if (mode === 'dump') {
  const { keep } = await dumpNow();
  const has = (n) => (keep.some((c) => c.name === n) ? 'Y' : 'n');
  console.log(JSON.stringify({
    saved: keep.length, file: FILE,
    sessionid: has('sessionid'), sid_tt: has('sid_tt'),
    uid_tt: has('uid_tt'), sid_guard: has('sid_guard'),
  }));
  ws.close();
  process.exit(0);
} else {
  if (!fs.existsSync(FILE)) throw new Error('没有 cookies.json，先 dump 一次');
  const { cookies } = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  const out = cookies.map((c) => {
    const o = { name: c.name, value: c.value, domain: c.domain, path: c.path || '/', httpOnly: !!c.httpOnly, secure: !!c.secure };
    if (c.expires && c.expires > 0) o.expires = c.expires;
    const ss = sameSite(c.sameSite);
    if (ss) o.sameSite = ss;
    return o;
  });
  const r = await send('Storage.setCookies', { cookies: out });
  if (r.error) console.log(JSON.stringify({ error: r.error, file: FILE }));
  else console.log(JSON.stringify({ restored: out.length, file: FILE }));
  ws.close();
  process.exit(r.error ? 1 : 0);
}
