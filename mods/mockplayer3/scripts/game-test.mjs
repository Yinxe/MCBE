#!/usr/bin/env node
// ─── 实机闭环：构建 → 同步 BP/RP 到开发包目录 → /reload → 触发脚本事件 → 读实时日志 ──
//
// 为什么要这个脚本：`scriptevent` 触发的用例结果写在内容日志里，而游戏原生日志
// 退出才落盘；bedrock-devtool 的实时日志钩子（`RealtimeGameLog-*.txt`）是唯一能在
// 运行期读到的通道。这里把「同步—重载—触发—抓取」四步串成一条命令。
//
// 用法：
//   node scripts/game-test.mjs                 # 全量用例
//   node scripts/game-test.mjs --case migrate:v1-upgrade
//   node scripts/game-test.mjs --no-build      # 复用上次构建（改的只是 JS 时更快）
//   node scripts/game-test.mjs --check         # 只看环境（游戏在跑、目录在、日志在）
//
// 依赖：游戏正在运行且玩家已进入存档；bedrock-devtool 监听 127.0.0.1:19133。

import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MOD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK_NAME = "mockplayer3";
const EVENT_ID = "mp:recordtest";
const LOG_PREFIX = "MP3_TEST";

/** 默认游戏数据目录（Android + LeviLauncher）。可用环境变量覆盖。 */
const DEFAULT_GAME_DIR =
  "/sdcard/Android/media/org.levimc.launcher/minecraft/_shared/external/games/com.mojang";

// ─── 参数 ──

function parseArgs(argv) {
  const options = {
    case: "all",
    build: true,
    check: false,
    syncOnly: false,
    url: process.env.BEDROCK_DEVTOOL_URL ?? "http://127.0.0.1:19133",
    waitMs: 3000,
    reloadWaitMs: 2500,
    lines: 200,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--case") options.case = argv[++i] ?? "all";
    else if (arg === "--no-build") options.build = false;
    else if (arg === "--check") options.check = true;
    else if (arg === "--sync-only") options.syncOnly = true;
    else if (arg === "--url") options.url = argv[++i] ?? options.url;
    else if (arg === "--wait") options.waitMs = Number(argv[++i] ?? options.waitMs);
    else if (arg === "--lines") options.lines = Number(argv[++i] ?? options.lines);
    else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "用法：node scripts/game-test.mjs [--case <用例id|all|list>] [--no-build] [--check] [--sync-only]",
          "      [--url http://127.0.0.1:19133] [--wait 3000] [--lines 200]",
        ].join("\n")
      );
      process.exit(0);
    } else {
      console.error(`未知参数：${arg}`);
      process.exit(2);
    }
  }
  return options;
}

// ─── 路径 ──

function resolvePaths() {
  const gameDir = process.env.MCBE_GAME_DIR ?? DEFAULT_GAME_DIR;
  return {
    gameDir,
    devBehavior: process.env.MCBE_DEV_BEHAVIOR_PACKS ?? path.join(gameDir, "development_behavior_packs"),
    devResource: process.env.MCBE_DEV_RESOURCE_PACKS ?? path.join(gameDir, "development_resource_packs"),
    logDir: process.env.MCBE_LOG_DIR ?? path.join(gameDir, "logs"),
  };
}

/** 最新的实时日志文件（没有则 undefined）。 */
function newestRealtimeLog(logDir) {
  if (!existsSync(logDir)) return undefined;
  const files = readdirSync(logDir)
    .filter((name) => name.startsWith("RealtimeGameLog-") && name.endsWith(".txt"))
    .map((name) => {
      const full = path.join(logDir, name);
      return { full, mtime: statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.full;
}

// ─── HTTP ──

async function getJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function runCommand(baseUrl, command, timeoutMs = 15000) {
  const res = await fetch(`${baseUrl}/command`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await res.json();
  return body;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ─── 步骤 ──

function build() {
  console.log("① 构建");
  execSync("npm run build", { cwd: MOD_DIR, stdio: "inherit" });
}

async function sync(paths) {
  console.log("② 同步到开发包目录");
  const bpSrc = path.join(MOD_DIR, "behavior_packs", PACK_NAME);
  const rpSrc = path.join(MOD_DIR, "resource_packs", PACK_NAME);
  const mainJs = path.join(MOD_DIR, "dist", "scripts", "main.js");

  if (!existsSync(mainJs)) throw new Error("dist/scripts/main.js 不存在——先跑 `npm run build`");

  const bpDst = path.join(paths.devBehavior, PACK_NAME);
  const rpDst = path.join(paths.devResource, PACK_NAME);

  for (const dst of [bpDst, rpDst]) rmSync(dst, { recursive: true, force: true });
  await mkdir(path.join(bpDst, "scripts"), { recursive: true });
  await cp(bpSrc, bpDst, { recursive: true });
  await cp(rpSrc, rpDst, { recursive: true });
  await cp(mainJs, path.join(bpDst, "scripts", "main.js"));

  console.log(`   BP → ${bpDst}`);
  console.log(`   RP → ${rpDst}`);
}

function checkDirs(paths) {
  const problems = [];
  if (!existsSync(paths.devBehavior)) problems.push(`行为包开发目录不存在：${paths.devBehavior}`);
  if (!existsSync(paths.devResource)) problems.push(`资源包开发目录不存在：${paths.devResource}`);
  if (!existsSync(paths.logDir)) problems.push(`日志目录不存在：${paths.logDir}`);
  return problems;
}

async function checkService(baseUrl) {
  try {
    return { health: await getJson(`${baseUrl}/health`), problems: [] };
  } catch (error) {
    return {
      health: undefined,
      problems: [
        `连不上 bedrock-devtool（${baseUrl}）：${error.message}\n` +
          "   → 先启动游戏并进入一个存档，确认原生模组已启用（/health 的 playerReady）",
      ],
    };
  }
}

/** 读日志里某字节偏移之后的内容（按字节切，日志含中文）。 */
function readLogSince(logFile, sinceBytes) {
  const whole = readFileSync(logFile);
  return (sinceBytes > 0 && sinceBytes <= whole.length ? whole.subarray(sinceBytes) : whole).toString("utf8");
}

/** 重载成功的判据：脚本重新求值后入口会打这条日志。 */
const RELOAD_MARKER = "实机测试入口就绪";

async function reload(baseUrl, logFile, sinceBytes, reloadWaitMs) {
  console.log("④ 重载行为包（/reload）");
  const result = await runCommand(baseUrl, "reload");
  console.log(`   ${result.ok ? "已下发" : "未确认"}：${result.feedback ?? result.verdict ?? ""}`.trim());

  // 不靠 `/reload` 的回执判断成败：它常无文本反馈（verdict=unconfirmed）。
  // 以「脚本重新求值后打出的入口日志」为准，避免拿着旧代码跑出假阳性。
  const deadline = Date.now() + Math.max(reloadWaitMs, 3000) + 5000;
  while (Date.now() < deadline) {
    if (readLogSince(logFile, sinceBytes).includes(RELOAD_MARKER)) {
      console.log(`   ✔ 脚本已重新加载（日志出现「${RELOAD_MARKER}」）`);
      return;
    }
    await sleep(400);
  }
  console.error(`   ✘ 重载后日志里没有「${RELOAD_MARKER}」——脚本可能没加载，继续跑会测到旧代码`);
  process.exit(2);
}

async function trigger(baseUrl, testCase) {
  console.log(`⑤ 触发 /scriptevent ${EVENT_ID} ${testCase}`);
  const result = await runCommand(baseUrl, `scriptevent ${EVENT_ID} ${testCase}`);
  if (!result.ok) {
    console.error(`   触发失败：${result.error ?? result.feedback ?? result.verdict ?? "未知原因"}`);
  }
  return result;
}

function collectLog(logFile, sinceBytes, lines, caseFilter) {
  // 只读本轮触发之后新增的内容：日志是追加写的，按字节偏移切一刀，
  // 避免把上一次运行的 `ok=1` 当成本次结果（假阳性比没有结果更糟）
  // 按**字节**切：日志里有中文，按字符下标切会错位
  const whole = readFileSync(logFile);
  const text = (sinceBytes > 0 && sinceBytes <= whole.length ? whole.subarray(sinceBytes) : whole).toString("utf8");
  const rows = text
    .split(/\r?\n/)
    .filter((line) => line.includes(LOG_PREFIX))
    // 只取「内容日志前缀之后」的部分：行首可能带时间戳与区域标记
    .map((line) => line.slice(line.indexOf(LOG_PREFIX)))
    .filter((line) => line.startsWith(LOG_PREFIX));

  const recent = rows.slice(-lines);
  if (!caseFilter || caseFilter === "all") return recent;
  // `list` 不是用例，别按 id 过滤
  if (caseFilter === "list") return recent;
  return recent.filter((line) => line.includes(`case=${caseFilter}|`) || line.includes("|summary|"));
}

function report(rows) {
  if (rows.length === 0) {
    console.error("⑥ 实时日志里没有 MP3_TEST 行——可能：脚本未加载、用例未执行、日志钩子未开");
    return 1;
  }

  const caseRows = rows.filter((line) => line.includes("|case="));
  const summaryRow = [...rows].reverse().find((line) => line.includes("|summary|"));
  let fail = 0;

  console.log("⑥ 结果");
  for (const line of caseRows) {
    const ok = /ok=1/.test(line);
    if (!ok) fail += 1;
    const id = /case=([^|]+)/.exec(line)?.[1] ?? "?";
    const err = /err=(.*)$/.exec(line)?.[1];
    console.log(`   ${ok ? "✔" : "✘"} ${id}${err ? `  — ${err}` : ""}`);
  }

  if (summaryRow) console.log(`   ${summaryRow}`);
  else if (caseRows.length > 0) console.log("   （未看到 summary 行：批次可能被截断或仍在跑）");
  else {
    // 只触发了 list：打印原始行
    for (const line of rows) console.log(`   ${line}`);
  }

  return fail === 0 ? 0 : 1;
}

// ─── 主流程 ──

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const paths = resolvePaths();

  const dirProblems = checkDirs(paths);
  if (dirProblems.length > 0) {
    for (const problem of dirProblems) console.error(`   ✘ ${problem}`);
    process.exit(2);
  }

  if (options.check) {
    const { health, problems } = await checkService(options.url);
    console.log(health ? `   服务正常：playerReady=${health.playerReady} build=${health.build ?? "?"}` : "   服务不可用");
    for (const problem of problems) console.error(`   ✘ ${problem}`);
    process.exit(problems.length === 0 && health.playerReady ? 0 : 2);
  }

  if (options.build) build();
  await sync(paths);

  if (options.syncOnly) {
    console.log("   已同步（--sync-only，未重载、未触发）");
    process.exit(0);
  }

  const { health, problems } = await checkService(options.url);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`   ✘ ${problem}`);
    process.exit(2);
  }
  if (!health.playerReady) {
    console.error("   ✘ 游戏未就绪（playerReady=false）：先进入一个存档");
    process.exit(3);
  }

  const logFile = newestRealtimeLog(paths.logDir);
  if (!logFile) {
    console.error(`   ✘ 没找到实时日志：${paths.logDir}/RealtimeGameLog-*.txt（devtool 的 realtimeGameLog 是否开启？）`);
    process.exit(2);
  }
  console.log(`   实时日志：${logFile}`);

  // 先记下当前文件长度：重载与触发产生的新行才是本轮结果
  const sinceBytes = statSync(logFile).size;

  await reload(options.url, logFile, sinceBytes, options.reloadWaitMs);
  await trigger(options.url, options.case);
  await sleep(options.waitMs);

  const rows = collectLog(logFile, sinceBytes, options.lines, options.case);
  const code = report(rows);
  process.exit(code);
}

main().catch((error) => {
  console.error(`实机测试失败：${error?.message ?? error}`);
  process.exit(2);
});
