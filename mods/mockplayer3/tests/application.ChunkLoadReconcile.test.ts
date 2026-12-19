// ─── 启动常加载对账：清残留区 + 重建通道（参考 reconcileChunkLoad 的移植） ──
// 两条行为各自对应一种事故：
// 1. 不清残留区 → 崩溃后那些区永久加载（引擎的区跨重启存活）；
// 2. 不重建通道 → 引擎重生点不持久，在线假人重启后没有弱加载底座，ticking 无处生成。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import { runChunkLoadReconcile } from "../scripts/application/ChunkLoadReconcile";

function install(over: {
  areas?: string[];
  online?: number[];
  modes?: Record<number, string>;
  missing?: number[];
  removeFails?: string[];
} = {}) {
  const log: string[] = [];
  const removed: string[] = [];
  const kicked: Array<{ botId: number; mode: string }> = [];
  const warns: string[] = [];

  const result = runChunkLoadReconcile({
    listSeedAreas: () => over.areas ?? [],
    removeSeedArea: (id) => {
      if ((over.removeFails ?? []).includes(id)) return { ok: false, reason: "引擎拒绝" };
      removed.push(id);
      return { ok: true, reason: "" };
    },
    onlineBotIds: () => over.online ?? [],
    modeOf: (botId) => over.modes?.[botId] ?? "weak",
    hasEntity: (botId) => !(over.missing ?? []).includes(botId),
    kick: (botId, mode) => {
      kicked.push({ botId, mode });
    },
    areaPrefix: "mp_tc_",
    log: (line) => log.push(line),
    warn: (line) => warns.push(line),
  });

  return { result, removed, kicked, log, warns };
}

test("只清本模组前缀的区：别包与探针的区不许碰", () => {
  const w = install({ areas: ["mp_tc_1", "mp_tc_2", "fp_tc_9", "probe:area"] });
  assert.deepEqual(w.removed, ["mp_tc_1", "mp_tc_2"]);
  assert.equal(w.result.cleaned, 2);
});

test("为在线假人重建通道；none 档与无实体的跳过", () => {
  const w = install({
    online: [1, 2, 3],
    modes: { 1: "ticking-4", 2: "none", 3: "inherit57" },
    missing: [3],
  });

  assert.deepEqual(w.kicked, [{ botId: 1, mode: "ticking-4" }]);
  assert.equal(w.result.rebuilt, 1);
});

test("单个区删不掉：记错误但继续清其余区、继续重建", () => {
  const w = install({
    areas: ["mp_tc_bad", "mp_tc_ok"],
    removeFails: ["mp_tc_bad"],
    online: [1],
  });

  assert.deepEqual(w.removed, ["mp_tc_ok"], "失败不得中断后续清理");
  assert.equal(w.kicked.length, 1, "删除失败也不得阻止重建");
  assert.match(w.result.errors.join("\n"), /mp_tc_bad/);
  assert.match(w.warns.join("\n"), /mp_tc_bad/);
});

test("枚举区抛错：记错误但照常重建通道", () => {
  const kicked: number[] = [];
  const result = runChunkLoadReconcile({
    listSeedAreas: () => {
      throw new Error("管理器不可用");
    },
    removeSeedArea: () => ({ ok: true, reason: "" }),
    onlineBotIds: () => [7],
    modeOf: () => "weak",
    hasEntity: () => true,
    kick: (botId) => kicked.push(botId),
    areaPrefix: "mp_tc_",
  });

  assert.deepEqual(kicked, [7]);
  assert.match(result.errors.join("\n"), /枚举常加载区失败/);
});

test("空世界：零动作零错误", () => {
  const w = install();
  assert.deepEqual(w.result, { cleaned: 0, rebuilt: 0, errors: [] });
  assert.deepEqual(w.log, []);
});
