#!/usr/bin/env node
/**
 * bskdo.mjs — 把「sync 取上下文 + 执行动作」合成一条命令。
 *
 * 为什么需要它：bsk CLI 每次调用是独立进程，控制上下文不跨进程保留。
 * 动作前必须 `bsk cooperate sync` 拿顶层 context_id 与 observation.observation_id，
 * 动作时两个都传；只传一个会报 control_context_invalid / observation_required。
 * 手工三步（observe → sync → action）每次多花 25–40 秒，还容易漏。
 *
 * 用法（参数原样透传给 bsk）：
 *   node scripts/bskdo.mjs click "@e123"
 *   node scripts/bskdo.mjs fill "@e145" --value "标题"
 *   node scripts/bskdo.mjs upload --selector "div[class*=upload]" --mode drop --file "C:\\a.mp4"
 *   node scripts/bskdo.mjs observe            ← 只读命令不加 ctx，直接透传
 *   node scripts/bskdo.mjs do -- click "@e1"   ← 前面 --js 之类不会被误当参数时用
 *
 * 跳过 sync 的命令：observe / sync / status / browsers / cooperate / doctor / logs / view / screenshot。
 * 已自带 --context 时不覆盖。
 */
import { spawnSync } from 'node:child_process';

const argv = process.argv.slice(2);
if (!argv.length) { console.log('usage: bskdo.mjs <bsk subcommand> [args...]'); process.exit(2); }

const RAW = new Set(['observe', 'sync', 'status', 'browsers', 'cooperate', 'doctor', 'logs', 'view', 'screenshot', 'tab', 'session', 'daemon']);
const hasContext = argv.includes('--context');

// shell:false —— shell:true 会把参数拼成命令行（引号/中文/正则全可能被吃掉），还会触发 DEP0190。
const run = (args) => spawnSync('bsk', args, { encoding: 'utf8', shell: false, timeout: 180000 });

// ⚠ sync 必须带同一个 --session：不带时 bsk 同步的是「它自己认为的当前会话」，
//   拿回来的 observation_id 属于另一个 tab，动作一律报 observation_required（2026-12-08 实测）。
//   这是 bskdo 最初没把 observation 配上的真正原因，不是字段取错。
const sidIdx = argv.findIndex(a => a === '--session');
const sessionArgs = sidIdx >= 0 && argv[sidIdx + 1] ? ['--session', argv[sidIdx + 1]] : [];

let prefix = [];
if (!RAW.has(argv[0]) && !hasContext) {
  const s = run(['cooperate', 'sync', ...sessionArgs, '--json']);
  const text = (s.stdout || '') + (s.stderr || '');
  let ctx = null;
  let obs = null;
  try {
    const j = JSON.parse(text);
    ctx = j.context_id || null;
    // ⚠ 顺序不能反：动作要的是**顶层** observation_id；
    //    j.observation.observation_id 是快照内层 id，拿它去动作会报 observation_required（2026-12-08 实测）。
    obs = j.observation_id || (j.observation && j.observation.observation_id) || null;
  } catch (e) {
    const m1 = text.match(/"context_id"\s*:\s*"([^"]+)"/);
    const m2 = text.match(/"observation_id"\s*:\s*"([^"]+)"/);
    ctx = m1 && m1[1];
    obs = m2 && m2[1];
  }
  if (!ctx) {
    console.error('[bskdo] cooperate sync 没拿到 context_id，原样执行并让 bsk 自己报错');
    console.error(text.slice(0, 500));
  } else {
    prefix = ['--context', ctx];
    if (obs) prefix.push('--observation', obs);
  }
}

const r = run([...argv, ...prefix]);
process.stdout.write(r.stdout || '');
if (r.stderr) process.stderr.write(r.stderr);
process.exitCode = r.status == null ? 1 : r.status;