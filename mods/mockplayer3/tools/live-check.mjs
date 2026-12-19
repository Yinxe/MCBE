#!/usr/bin/env node
// ─── 真机三查：一条命令跑完关键行为并给出日志证据 ─────────────────────
// 用法（游戏在前台时）：
//   node tools/live-check.mjs            # 直接跑，不重载脚本
//   node tools/live-check.mjs --reload   # 先 /reload 再跑（脚本刚更新时用）
//
// 只跑三条短用例（继承层迁移重建 / 位置落盘 / 碰门读数），不跑全量，
// 不常驻后台，结束即退出。
import { readdirSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";

const BASE = process.env.MP3_DEVTOOL ?? "http://127.0.0.1:19133";
const LOG_DIR =
  process.env.MP3_LOG_DIR ??
  "/storage/emulated/0/Android/media/org.levimc.launcher/minecraft/_shared/external/games/com.mojang/logs";

const CASES = [
  {
    id: "chunkload:inherit-move",
    why: "传送后继承 57 必须在新位置重建、旧位置释放",
  },
  {
    id: "chunkload:position-persist",
    why: "主动位移必须写回内存记录并落盘（重启读回来源）",
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function health() {
  try {
    const res = await fetch(`${BASE}/health`, {
      signal: AbortSignal.timeout(4000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function command(cmd) {
  const res = await fetch(`${BASE}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command: cmd }),
    signal: AbortSignal.timeout(15000),
  });
  return res.ok;
}

function newestLog() {
  const files = readdirSync(LOG_DIR)
    .filter((f) => f.startsWith("RealtimeGameLog-") && f.endsWith(".txt"))
    .map((f) => join(LOG_DIR, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return files[0];
}

function readFrom(path, offset) {
  try {
    const buf = readFileSync(path);
    return { text: buf.subarray(offset).toString("utf8"), size: buf.length };
  } catch {
    return { text: "", size: offset };
  }
}

async function runCase(spec, timeoutMs = 120000) {
  const log = newestLog();
  const startSize = statSync(log).size;
  await command(`scriptevent mp:recordtest ${spec.id}`);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(2000);
    const { text } = readFrom(log, startSize);
    const lines = text.split("\n").filter((l) => l.includes(`case=${spec.id}`));
    if (lines.length > 0) {
      const line = lines[lines.length - 1].replace(
        /^.*?MP3_TEST\|/,
        "MP3_TEST|",
      );
      return { ok: line.includes("ok=1"), line };
    }
  }
  return {
    ok: false,
    line: `超时（${timeoutMs / 1000}s 内未看到 ${spec.id} 的结果行）`,
  };
}

async function main() {
  if (!(await health())) {
    console.log(
      "✗ 游戏未运行（/health 无响应）。开游戏并进入世界后重跑本命令。",
    );
    process.exit(2);
  }

  if (process.argv.includes("--reload")) {
    console.log("… /reload（只重载脚本，不重载包 JSON）");
    await command("reload");
    await sleep(10000);
  }

  let pass = 0;
  for (const spec of CASES) {
    console.log(`\n▶ ${spec.id}\n  ${spec.why}`);
    const r = await runCase(spec);
    console.log(r.ok ? "  ✓ PASS" : "  ✗ FAIL");
    console.log(`  ${r.line}`);
    if (r.ok) pass += 1;
  }

  // 碰门读数：只读诊断，不创建假人；当前没有假人站门内时如实说明
  const log = newestLog();
  const startSize = statSync(log).size;
  await command("scriptevent mp:recordtest chunkload:diag-portal");
  await sleep(6000);
  const portal = readFrom(log, startSize)
    .text.split("\n")
    .filter((l) => l.includes("MP3_PORTAL"))
    .slice(-6);
  console.log(
    "\n▶ 碰门读数\n" +
      "  需要：让一个 ticking 档假人站在**真实存在的**传送门里（脚本无法放置门方块）。\n" +
      "  期望：riders=[]、ridingComponent=null、tickingPos 在门上方且 tickingTouch=false。",
  );
  for (const l of portal)
    console.log(`  ${l.replace(/^.*?MP3_PORTAL\|/, "MP3_PORTAL|")}`);

  console.log(`\n结果：${pass}/${CASES.length} 条行为用例通过；碰门读数见上。`);
  process.exit(pass === CASES.length ? 0 : 1);
}

main().catch((e) => {
  console.error(`✗ 执行失败：${e instanceof Error ? e.message : String(e)}`);
  process.exit(3);
});
