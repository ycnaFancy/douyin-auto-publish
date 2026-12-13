#!/usr/bin/env node
/**
 * douyin-auto-publish · 环境体检（只读）
 *
 * 在真正跑上传之前先跑这个，一次性确认四项前置：
 *   1) bsk daemon 在跑
 *   2) 扩展已注册（bsk browsers 非空）
 *   3) Edge 带调试端口在跑
 *   4) 该 profile 已登录抖音
 *
 * 用法： node doctor.mjs [--port 9311]
 * 退出码： 0 全绿 / 1 有阻塞项
 */

import process from 'node:process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const argv = process.argv.slice(2);
const arg = (n, d) => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const PORT = Number(arg('port', '9311'));

// 运行时目录（profile / 扩展 / cookie / 截图）统一放在 skill 自己的 state 下，
// 从脚本位置推导（<skill>/scripts/ -> <skill>/state/）：skill 搬到哪，资产跟到哪。
const SKILL_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = arg('state', path.join(SKILL_ROOT, 'state'));
const PROFILE_DIR = path.join(STATE_DIR, 'edge-profile');
const EXT_DIR = path.join(STATE_DIR, 'bsk-ext', 'unpacked');

const HARD_TIMEOUT = setTimeout(() => {
  console.log('\n✗ 体检整体超时（30s），可能有 CDP 调用挂住。先确认 Edge 窗口是否响应。');
  process.exit(1);
}, 30000);

const results = [];
const add = (name, ok, detail, fix) => results.push({ name, ok, detail, fix });

// ── 1. bsk daemon ───────────────────────────────────────────────────
async function checkBsk() {
  try {
    const { stdout } = await exec('bsk', ['status', '--json'], { timeout: 15000, windowsHide: true });
    const st = JSON.parse(stdout);
    add('bsk daemon', true, `pid=${st.pid} ws_port=${st.ws_port} v${st.daemon_version}`, null);
    return st;
  } catch (e) {
    add('bsk daemon', false, String(e.message).slice(0, 120),
        'run_in_background 跑：bsk daemon start --foreground');
    return null;
  }
}

// ── 2. 扩展注册 ─────────────────────────────────────────────────────
async function checkBrowsers() {
  try {
    const { stdout } = await exec('bsk', ['browsers', '--json'], { timeout: 15000, windowsHide: true });
    const list = JSON.parse(stdout);
    if (!Array.isArray(list) || list.length === 0) {
      add('扩展注册', false, 'browsers 为空数组',
          '扩展没连上：跑 scripts/bootstrap-browser.mjs（CDP 运行时装载）；仍不行就换干净 profile');
      return null;
    }
    const b = list[0];
    add('扩展注册', true, `instance=${b.instance_id} ${b.browser_name} ${b.browser_version} ext=${b.extension_version} sessions=${b.session_count}`, null);
    return b;
  } catch (e) {
    add('扩展注册', false, String(e.message).slice(0, 120), '同 bsk daemon 的修法');
    return null;
  }
}

// ── 3. CDP 端口 ─────────────────────────────────────────────────────
async function checkCdp() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/json`, { signal: AbortSignal.timeout(5000) });
    const tabs = await res.json();
    // ⚠ 必须优先挑 creator.douyin.com 那个 page：Agent Window 里常有不止一个 page target，
    //   `find(t => t.type === 'page')` 会先命中 about:blank，后面所有页面级判据全部落空（实测踩过）。
    const page = tabs.find(t => t.type === 'page' && /creator\.douyin\.com/.test(t.url || ''))
              || tabs.find(t => t.type === 'page' && !/^about:/.test(t.url || ''))
              || tabs.find(t => t.type === 'page');
    const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`, { signal: AbortSignal.timeout(5000) })).json();
    add('CDP 端口', true, `${PORT} 开着，${tabs.length} 个 target` + (page ? `，页面 ${(page.url || '').replace('https://creator.douyin.com', '') || 'about:blank'}` : ''), null);
    return { tabs, page, browserWs: version.webSocketDebuggerUrl };
  } catch (e) {
    add('CDP 端口', false, String(e.message).slice(0, 120),
        `起浏览器：scripts/launch-edge.ps1 -ProfileDir <profile>（已封装好端口与 unsafe 开关）`);
    return null;
  }
}

// ── 4. 登录态 ───────────────────────────────────────────────────────
async function checkLogin(cdp) {
  if (!cdp) {
    add('抖音登录态', false, '无可用 CDP，跳过', '先解决 CDP');
    return;
  }
  // 浏览器级 socket（Storage.getCookies 才是浏览器级方法；Network.getAllCookies 要 target session）
  const ws = new WebSocket(cdp.browserWs);
  let id = 0; const pending = new Map();
  ws.addEventListener('message', ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  try {
    await new Promise((res, rej) => {
      ws.addEventListener('open', res);
      ws.addEventListener('error', rej);
      setTimeout(() => rej(new Error('ws timeout')), 8000);
    });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const i = ++id;
      const timer = setTimeout(() => { pending.delete(i); rej(new Error('cdp timeout: ' + method)); }, 8000);
      pending.set(i, (m) => { clearTimeout(timer); res(m); });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const r = await send('Storage.getCookies', {});
    const cookies = r.result?.cookies || [];
    const dy = cookies.filter(c => /douyin|creator/.test(c.domain));
    const names = new Set(dy.map(c => c.name));
    const need = ['sessionid', 'sessionid_ss', 'sid_tt', 'uid_tt', 'sid_guard'];
    // ⚠ 只看「有没有这个名字」是过去误判的唯一原因：过期票的 name 照样在，
    //    但带它去访问只会落扫码墙。所以必须同时校验有效期。
    const nowS = Date.now() / 1000;
    const liveKeys = dy.filter(c => need.includes(c.name) &&
      (typeof c.expires !== 'number' || c.expires < 0 || c.expires > nowS)).map(c => c.name);
    const present = need.filter(k => names.has(k));
    // 页面级二次验证：cookie 齐也可能落扫码墙（实测 2026-12-08：五张票都在、页面仍是扫码登录）。
    // 判据 = 页面正文出现「扫码登录 / 请输入手机号」且没有 accept 含 video 的 file input。
    let pageState = null;
    if (cdp.page && /creator\.douyin\.com/.test(cdp.page.url || '')) {
      try {
        const pws = new WebSocket(cdp.page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { pws.addEventListener('open', res); pws.addEventListener('error', rej); setTimeout(() => rej(new Error('page ws timeout')), 6000); });
        const pid = 9001;
        const got = await new Promise((res, rej) => {
          pws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id === pid) res(m); });
          pws.send(JSON.stringify({ id: pid, method: 'Runtime.evaluate', params: { returnByValue: true, expression:
            'JSON.stringify({wall:/扫码登录|请输入手机号|获取验证码/.test(document.body.innerText),file:!!document.querySelector(\'input[type=file][accept*="video"]\')})' } }));
          setTimeout(() => rej(new Error('eval timeout')), 6000);
        });
        pws.close();
        pageState = JSON.parse(got.result?.result?.value || 'null');
      } catch { /* 读不到页面就只按 cookie 判 */ }
    }

    if (liveKeys.length > 0 && pageState && pageState.wall && !pageState.file) {
      add('抖音登录态', false, `cookie 五张票都在，但页面是扫码墙`,
          '票已废（服务端注销或过期）：在弹出的 Edge 窗口扫一次码，再 node scripts/cookies.mjs dump 重存');
    } else if (liveKeys.length > 0) {
      add('抖音登录态', true, `已登录（${liveKeys.join(', ')}），共 ${names.size} 条抖音 cookie` + (pageState ? '，页面无扫码墙' : ''), null);
    } else if (present.length > 0) {
      add('抖音登录态', false, `${present.join('/')} 名字在但全部过期（共 ${names.size} 条）`,
          '这套 cookie 已废：在该 Edge 窗口里扫一次码，然后 node scripts/cookies.mjs dump 重存');
    } else {
      add('抖音登录态', false, `未登录：${need.join('/')} 全缺，仅 ${names.size} 条游客票`,
          '在该 Edge 窗口里扫一次码；或 node scripts/cookies.mjs load 注入已落盘的 cookie');
    }
  } catch (e) {
    add('抖音登录态', false, String(e.message).slice(0, 120), 'CDP WebSocket 连不上');
  } finally {
    try { ws.close(); } catch {}
  }
}

// ── 汇总 ────────────────────────────────────────────────────────────
const st = await checkBsk();
const b = await checkBrowsers();
const cdp = await checkCdp();
await checkLogin(cdp);

console.log('');
console.log('抖音自动发布 · 环境体检');
console.log('='.repeat(56));
for (const r of results) {
  console.log(`${r.ok ? '✓' : '✗'}  ${r.name.padEnd(12)} ${r.detail}`);
  if (!r.ok && r.fix) console.log(`   → ${r.fix}`);
}
console.log('='.repeat(56));
clearTimeout(HARD_TIMEOUT);
const blocked = results.filter(r => !r.ok);
if (blocked.length === 0) {
  console.log('全绿，可以跑上传。下一步：references/flow.md');
  process.exit(0);
} else {
  console.log(`${blocked.length} 项阻塞，按上面的 → 逐条修。`);
  process.exit(1);
}
