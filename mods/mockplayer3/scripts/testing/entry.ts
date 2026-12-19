// ─── 实机测试入口：/scriptevent mp:recordtest [用例|all|list] ────────
// 为什么用脚本事件而不是自定义命令：命令注册只能在 startup 阶段完成，改一次入口就得
// 重进世界；脚本事件订阅在模块求值时建立，`/reload` 后即可用，适合 devtool 的
// 「改代码 → 同步 → reload → 触发 → 读实时日志」闭环。
//
// 结果同时写两处：内容日志（`MP3_TEST|...` 行，供 devtool grep）与聊天栏（人看）。

import { system, world } from "@minecraft/server";
import {
  LOG_PREFIX,
  MAX_LISTED_FAILURES,
  formatSummaryLine,
  makeRunId,
  runCases,
  singleLine,
} from "./kit";
import type { RunSummary, TestCase } from "./kit";
import { RECORD_MIGRATION_CASES } from "./cases/RecordMigrationCases";
import { CHUNK_LOAD_CASES } from "./cases/ChunkLoadCases";

/** 脚本事件标识。 */
export const TEST_EVENT_ID = "mp:recordtest";

/** 全部实机用例。 */
export const ALL_CASES: readonly TestCase[] = [
  ...RECORD_MIGRATION_CASES,
  ...CHUNK_LOAD_CASES,
];

/** 同一时刻只允许一批在跑（重复触发会互相污染 DP 夹具）。 */
let running = false;

function say(lines: readonly string[]): void {
  if (lines.length === 0) return;
  world.sendMessage(lines.join("\n"));
}

function listLine(): string {
  const ids = ALL_CASES.map((testCase) => testCase.id).join(" ");
  return `[MP3 测试] 共 ${ALL_CASES.length} 条：${ids}`;
}

/**
 * 分发一次测试请求。
 * @param payload 脚本事件的消息体（用例 id / `all` / `list`）
 */
async function dispatch(payload: string): Promise<void> {
  const text = (payload ?? "").trim();

  if (text === "list") {
    // 同时出日志行：闭环脚本按 `MP3_TEST|` 抓取，只发聊天栏的话取不到结果
    console.info(
      `${LOG_PREFIX}|run=${makeRunId()}|list|cases=${ALL_CASES.map((testCase) => testCase.id).join(",")}`,
    );
    say([listLine()]);
    return;
  }

  // `all` 全跑；`<前缀>:all` 跑该前缀下全部（如 chunkload:all）——按前缀分组跑，
  // 避免「改一块就全量重跑」把不相关用例一起卷进来
  const prefixMatch = /^(.+):all$/u.exec(text);
  const prefix = prefixMatch?.[1];
  const selected =
    text === "" || text === "all"
      ? [...ALL_CASES]
      : prefix !== undefined
        ? ALL_CASES.filter((c) => c.id.startsWith(`${prefix}:`))
        : ALL_CASES.filter((c) => c.id === text);

  if (selected.length === 0) {
    console.info(
      `${LOG_PREFIX}|run=${makeRunId()}|unknown|input=${singleLine(text)}`,
    );
    say([`[MP3 测试] 未知用例「${text}」，用 list 查看（支持 <前缀>:all）`]);
    return;
  }

  if (running) {
    say(["[MP3 测试] 上一批还在跑，先等它结束"]);
    return;
  }

  running = true;
  const runId = makeRunId();
  const lines: string[] = [];
  let summary: RunSummary | undefined;

  try {
    summary = await runCases(selected, runId, (line) => {
      lines.push(line);
      // 内容日志是 devtool 的抓取面，一行一条，字段用竖线分隔
      console.info(line);
    });
    lines.push(formatSummaryLine(summary));
    console.info(formatSummaryLine(summary));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`MP3_TEST|run=${runId}|fatal|msg=${message}`);
    say([`[MP3 测试] 运行异常：${message}`]);
    return;
  } finally {
    running = false;
  }

  // 聊天栏只报结论与失败明细，避免逐条刷屏
  const failed = lines.filter((line) => line.includes("|ok=0|"));
  const head = `[MP3 测试] ${summary.pass}/${summary.total} 通过（${summary.ms}ms，run=${runId}）`;
  const detail = failed
    .slice(0, MAX_LISTED_FAILURES)
    .map((line) => `· ${line.split("|").join(" ")}`);
  if (failed.length > MAX_LISTED_FAILURES)
    detail.push(
      `· 另有 ${failed.length - MAX_LISTED_FAILURES} 条失败见实时日志`,
    );
  say([head, ...detail]);
}

/** 订阅脚本事件入口（模块求值时调用一次）。 */
export function installTestingEntry(): void {
  system.afterEvents.scriptEventReceive.subscribe((event) => {
    if (event.id !== TEST_EVENT_ID) return;
    void dispatch(event.message);
  });
  console.info(
    `[mockplayer3] 实机测试入口就绪：/scriptevent ${TEST_EVENT_ID} [all|list|<用例>]`,
  );
}
