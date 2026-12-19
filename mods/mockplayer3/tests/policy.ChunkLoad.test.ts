// ─── 退役与新增的接线测试 ─────────────────────────────────────────
// 本轮删掉了一批旧入口（GameTest 装置、命令建区、全局半径），新增了两条命令与两块面板入口。
// 「删干净了没有」「新入口真接上了没有」都只能在源码层面断言——这些不是行为，是存在性。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** 读模组内文件 */
function read(relative: string): string {
  return readFileSync(join(process.cwd(), relative), "utf8");
}

/** 递归列出 scripts 下的 .ts 文件（相对路径） */
function listSources(dir = "scripts"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(process.cwd(), dir), {
    withFileTypes: true,
  })) {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listSources(relative));
    else if (entry.name.endsWith(".ts")) out.push(relative);
  }
  return out;
}

test("GameTest 装置已整体退场：无 register、无测试结构探测、无规则写回", () => {
  const sources = listSources();
  const offenders: string[] = [];

  for (const file of sources) {
    const text = read(file);
    // `register` / `Test` 是 gametest 的测试注册面，出现即违规
    if (
      /\bimport\s*\{[^}]*\bregister\b[^}]*\}\s*from\s*"@minecraft\/server-gametest"/.test(
        text,
      )
    ) {
      offenders.push(`${file}：导入了 register`);
    }
    if (
      /\bnew Test\(|\bTest\.|\bregisterTestDimension\b|\binitTestField\b/.test(
        text,
      )
    ) {
      offenders.push(`${file}：残留测试装置符号`);
    }
  }

  assert.deepEqual(offenders, [], "测试注册面必须彻底消失");
});

test("gametest 只用于生成、类型与姿态时长", () => {
  const allowed = new Set([
    "SimulatedPlayer",
    "spawnSimulatedPlayer",
    "LookDuration",
  ]);
  const offenders: string[] = [];

  for (const file of listSources()) {
    const text = read(file);
    const matches = text.matchAll(
      /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"@minecraft\/server-gametest"/g,
    );
    for (const match of matches) {
      for (const raw of match[1]!.split(",")) {
        const name = raw
          .replace(/\btype\b/, "")
          .trim()
          .split(/\s+as\s+/)[0]!
          .trim();
        if (name.length > 0 && !allowed.has(name))
          offenders.push(`${file}：${name}`);
      }
    }
  }

  assert.deepEqual(offenders, [], `只允许 ${[...allowed].join(" / ")}`);
});

test("命令通道退场：不得出现 tickingarea 命令，也不得再注册已退役命令", () => {
  const offenders: string[] = [];

  for (const file of listSources()) {
    const text = read(file);
    if (
      /runCommand\(\s*[`"'][^`"']*tickingarea/i.test(text) ||
      /\btickingarea\s+(add|remove|list)\b/i.test(text)
    ) {
      offenders.push(`${file}：仍在使用 tickingarea 命令`);
    }
    for (const retired of ['name: "mp:fixrule"', 'name: "mp:chunkarea"']) {
      if (text.includes(retired)) offenders.push(`${file}：仍注册 ${retired}`);
    }
  }

  assert.deepEqual(offenders, []);
});

test("新命令已注册且带权限与用法", () => {
  const text = read("scripts/interface/Commands.ChunkLoad.ts");

  assert.match(text, /name: "mp:chunkload"/);
  assert.match(text, /name: "mp:position"/);
  assert.match(text, /permission: "admin"/, "mp:chunkload 是管理员运维命令");
  assert.match(text, /usage: "mp:chunkload <假人>"/);
  assert.match(text, /usage: "mp:position <假人> \[坐标\] \[维度\]"/);
  assert.match(
    text,
    /teleportEnabled\(\)/,
    "mp:position 的搬运必须与 /mp:tphere 共用传送开关",
  );

  // 必须在命令目录里被聚合，否则注册不上
  const index = read("scripts/interface/Commands.ts");
  assert.match(index, /CHUNK_LOAD_COMMANDS/);
});

test("面板入口已挂上：档位配置与加载范围", () => {
  const panel = read("scripts/interface/Panels/BotPanel.ts");
  assert.match(panel, /showChunkLoadForm/, "假人面板必须能改档位");
  assert.match(panel, /openChunkView/, "假人面板必须能看加载范围");

  const config = read("scripts/interface/Panels/Config.ts");
  assert.match(config, /CHUNK_LOAD_MODES/, "下拉必须覆盖全部档位");
  assert.match(
    config,
    /CHUNK_LOAD_ITEM_MAX_WIDTH|buildChunkLoadOptions/,
    "选项文案必须受宽度约束",
  );
});

test("全局常加载半径已退场：配置与旧档迁移都不再接受它", () => {
  const configSource = read("scripts/domain/Config.ts");
  assert.equal(
    configSource.includes("auxTickingRadius"),
    false,
    "全局半径不再是配置项",
  );
  assert.equal(configSource.includes("AUX_RADIUS_CHOICES"), false);
  assert.equal(configSource.includes("auxChunkCovered"), false);

  // 旧档里可能仍有该键：迁移必须报备丢弃，而不是静默吞掉
  const migrate = read("scripts/domain/Migrate.ts");
  assert.match(migrate, /auxTickingRadius/, "旧档的该项要报备丢弃");
  assert.match(migrate, /未迁移|退场/);
});

test("心跳：20 刻一轮，位置检查 + ticking 同步对账", () => {
  const scheduler = read("scripts/application/Scheduler.ts");

  assert.match(scheduler, /const HEARTBEAT_TICKS = 20/);
  assert.match(
    scheduler,
    /checkPosition\([^)]*"heartbeat"/,
    "心跳必须做位置检查",
  );
  // **参考流程**：心跳先判门户并解体，再把判定传给对账（manager.js:1966/1968）
  assert.match(scheduler, /touchingPortalOf\(session\.botId\)/);
  assert.match(
    scheduler,
    /handlePortalContact\(session\.botId\)/,
    "接触门户 MUST 走「先解体、再停到门外安全点」",
  );
  assert.match(
    scheduler,
    /reconcileTicking\(session\.botId, touching\)/,
    "判定结果必须传进对账",
  );
  // **参考只有两条孤儿通道**：启动清扫 + entityLoad；心跳不得轮询全量 ticking
  assert.equal(
    scheduler.includes("sweepOrphanTicking("),
    false,
    "心跳 MUST NOT 周期性扫全量 ticking（在线管线里会误删刚生成的 ticking）",
  );
});

test("接触门户：对账入口整轮让路，且不再二次查询（参考 manager.js:2156）", () => {
  const reconciler = read("scripts/application/TickingReconciler.ts");

  const entry = reconciler.slice(
    reconciler.indexOf("export function reconcileTicking"),
  );
  const gateAt = entry.indexOf("inTeleportWindow(botId) || touchingPortal");
  const wantsAt = entry.indexOf("const wantsTicking");
  assert.ok(
    gateAt > -1 && gateAt < wantsAt,
    "让路判定必须在函数入口、取状态之前",
  );

  // 对账函数体内不得再查；`touchingPortalOf` 是心跳专用的外部查询入口
  const body = entry.slice(
    0,
    entry.indexOf("export function reconcileTickingAll"),
  );
  assert.equal(
    (body.match(/ports\.touchingPortal\(/g) ?? []).length,
    0,
    "对账内部 MUST NOT 再查门户：判定由调用方给一次",
  );
});
