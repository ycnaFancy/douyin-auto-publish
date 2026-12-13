// gate.mjs — 原则六闸门（2026-12-09 加）
//
// 为什么要有这道门：原则六要求「开工第一条动作就是写一体化脚本」，文档里写了三遍，
// 2026-12-09 照样被切成 16 个一次性探针，吃掉 14 分钟 —— 而发布本身只用 17 秒。
// 文档拦不住，就在唯一的执行入口上拦：没声明「我在跑一体化脚本」时，单步命令超过
// FREE_STEPS 次直接拒绝执行。
//
//   node scripts/cdp.mjs init   ← 一体化脚本第一行调用，声明「我在脚本里」并清零计数
//   node scripts/cdp.mjs gate   ← 查看当前计数与脚本模式（只读）
//
// 环境类恢复命令不计数（status / targets / kill / revive）：浏览器掉了不算违规。
// 逃生口 CDP_GATE_OVERRIDE=1 放行一次，但会记进 state/gate.json 的 overrides。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FREE_STEPS = 3;
const IDLE_RESET_MS = 45 * 60 * 1000;
const EXEMPT = ["init", "gate", "status", "targets", "kill", "revive", "help"];
const GATE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "state", "gate.json");

function load() {
  try { return JSON.parse(fs.readFileSync(GATE_PATH, "utf8")) || {}; } catch { return {}; }
}
function save(o) {
  try {
    fs.mkdirSync(path.dirname(GATE_PATH), { recursive: true });
    fs.writeFileSync(GATE_PATH, JSON.stringify(o, null, 2));
  } catch {}
}

export const GATE_BANNER = [
  "",
  "REFUSED: 单步命令已用满 " + FREE_STEPS + " 次，原则六不允许再往下走了。",
  "",
  "  核心原则六（硬性，无例外）：每次发布都先写一体化脚本，不许交互式一步步来。",
  "  判据：开工第一条动作就是写 .tmp/publish.mjs，不是跑 cdp.mjs xxx 单命令。",
  "",
  "  实测：一体化脚本 42 秒 vs 手工交互 13 分钟（同机同链、抖音侧都是 21 秒）。",
  "  2026-12-09 又踩一次：16 个探针吃掉 14 分钟，发布本身只用 17 秒。",
  "",
  "  现在该做的：",
  "    1) 写一个 .tmp/publish.mjs，要探的控件在一个脚本里 while 循环探完；",
  "    2) 脚本第一行执行 node scripts/cdp.mjs init 解锁（清零计数）；",
  "    3) 探到的几何写回同一个文件继续跑，不换文件、不开新探针。",
  "",
  "  环境类恢复命令不计数：status / targets / kill / revive。",
  "  逃生口：CDP_GATE_OVERRIDE=1（会记进 state/gate.json 的 overrides）",
  "",
].join("\n");

export function gateTick(cmd, port) {
  const all = load();
  const key = String(port);
  const now = Date.now();
  let g = all[key] || { n: 0, scriptAt: 0, lastAt: 0, overrides: 0, blockedAt: 0 };
  if (now - (g.lastAt || 0) > IDLE_RESET_MS) {
    g = { n: 0, scriptAt: 0, lastAt: 0, overrides: g.overrides || 0, blockedAt: 0 };
  }
  g.lastAt = now;

  if (cmd === "init") {
    g.scriptAt = now; g.n = 0; g.blockedAt = 0;
    all[key] = g; save(all);
    return { block: false, msg: "gate: script mode ON, counter reset (port " + port + ")" };
  }
  if (cmd === "gate") {
    all[key] = g; save(all);
    return {
      block: false,
      msg: JSON.stringify({
        port,
        steps: g.n,
        freeSteps: FREE_STEPS,
        scriptMode: !!g.scriptAt && now - g.scriptAt < IDLE_RESET_MS,
        overrides: g.overrides || 0,
        blockedAt: g.blockedAt || 0,
      }, null, 2),
    };
  }
  if (!cmd || EXEMPT.indexOf(cmd) >= 0) { all[key] = g; save(all); return { block: false, msg: "" }; }
  if (process.env.CDP_GATE_OVERRIDE === "1") {
    g.overrides = (g.overrides || 0) + 1; all[key] = g; save(all);
    return { block: false, msg: "gate: OVERRIDE used (" + g.overrides + " times on port " + port + ")" };
  }
  if (g.scriptAt && now - g.scriptAt < IDLE_RESET_MS) {
    g.n += 1; all[key] = g; save(all);
    return { block: false, msg: "" };
  }
  if (g.n >= FREE_STEPS) {
    g.blockedAt = now; all[key] = g; save(all);
    return { block: true, msg: "" };
  }
  g.n += 1; all[key] = g; save(all);
  return { block: false, msg: "" };
}
