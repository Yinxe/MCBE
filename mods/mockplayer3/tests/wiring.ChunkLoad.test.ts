// ─── 接线回归：定义存在 ≠ 被调用 ──────────────────────────────────
// 复审发现的 5 个 critical 里有 4 个是「函数写好了但没人调用」——单测全绿也照不出来，
// 因为测试直接调函数。本文件用源码文本断言把接线钉住：谁把调用删了，测试立刻红。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** 读源码（测试 cwd 是模组根目录） */
function source(relative: string): string {
  return readFileSync(join(process.cwd(), relative), "utf8");
}

test("启动顺序：记录对账 → 延后闸门（自动上线之后）→ 补建 → 常加载对账", () => {
  const main = source("scripts/main.ts");

  const recordsAt = main.indexOf("startupReconcile()");
  const gateAt = main.indexOf("system.runTimeout(() => {\n    markTickingInitialized();");
  const rebuildAt = main.indexOf("reconcileTickingAll()");
  const chunkAt = main.indexOf("chunkLoadReconcile()");

  assert.ok(recordsAt > -1, "必须有记录对账");
  assert.ok(gateAt > recordsAt, "闸门必须延后：记录刚归一为离线时清孤儿会误删在线假人的 ticking");
  assert.match(main, /}, 60\);/, "闸门延后 60 刻（自动上线已尘埃落定）");
  assert.ok(rebuildAt > -1, "补建必须存在");
  assert.ok(chunkAt > rebuildAt, "常加载对账（清残留区 + 重建通道）在补建之后");
});

test("世界关闭：main 必须订阅 shutdown 并尽力清理", () => {
  const main = source("scripts/main.ts");

  assert.match(
    main,
    /beforeEvents\.shutdown\.subscribe/,
    "关闭清理没有订阅：退出后 ticking 与残留区不会被主动清理",
  );
  assert.match(main, /listAllTicking\(\)/, "关闭清理必须枚举 ticking");
  assert.match(main, /listSeedAreas\(\)/, "关闭清理必须按前缀枚举常加载区");
  assert.match(main, /clearSeedQueue\(\)/, "关闭时必须撤销排队中的播种");
});

test("死亡转离线：必须移除 ticking 并释放加载通道", () => {
  const lifecycle = source("scripts/application/Lifecycle.ts");
  const start = lifecycle.indexOf("private finalizeDeathOffline");
  assert.ok(start > -1, "未找到 finalizeDeathOffline");
  const body = lifecycle.slice(start, lifecycle.indexOf("\n  }", start));

  assert.match(
    body,
    /removeTickingOf\(/,
    "自动重生关闭的死亡若不移除 ticking，它会永久加载死亡点",
  );
  assert.match(body, /releaseChunkLoad\(/, "转离线必须释放加载通道");
});

test("删除假人：必须释放加载通道（注释与实现不得两张皮）", () => {
  const lifecycle = source("scripts/application/Lifecycle.ts");
  const start = lifecycle.indexOf("private doDelete");
  assert.ok(start > -1, "未找到 doDelete");
  const body = lifecycle.slice(start, lifecycle.indexOf("\n  }", start));

  assert.match(body, /removeTickingOf\(/, "删除必须移除 ticking");
  assert.match(body, /releaseChunkLoad\(/, "删除必须释放加载通道");
});

test("下线：必须释放加载通道", () => {
  const lifecycle = source("scripts/application/Lifecycle.ts");
  const start = lifecycle.indexOf("private async doOffline");
  assert.ok(start > -1);
  const body = lifecycle.slice(start, lifecycle.indexOf("\n  }", start));

  assert.match(body, /removeTickingOf\(/);
  assert.match(body, /releaseChunkLoad\(/);
});

test("推迟传送：完成回执必须接进装配根", () => {
  const composition = source("scripts/Composition.ts");
  assert.match(
    composition,
    /onDeferredComplete/,
    "推迟路径缺少完成回执：座位被占时传送会静默丢位置事件",
  );
  assert.match(
    composition,
    /registerActiveMove/,
    "回执必须登记当前位置并派发事件",
  );
});

test("位置事件订阅者：只在跨越时迁移，跨维度才搬 ticking", () => {
  const composition = source("scripts/Composition.ts");
  const start = composition.indexOf('events.on("botPositionChanged"');
  assert.ok(start > -1, "位置事件订阅者缺失：加载不会跟随");
  const body = composition.slice(start, composition.indexOf("});", start));

  assert.match(body, /crossesChunk/, "必须用载荷的跨越判定，不得自行重算");
  assert.match(body, /migrateChunkLoad/, "跨越时必须迁移加载");
  assert.match(body, /relocateTickingAcrossDimension/, "跨维度必须搬 ticking");
  assert.match(
    body,
    /payload\.from\.dimensionId !== payload\.to\.dimensionId/,
    "跨维度判据必须取载荷而非记录",
  );
});
