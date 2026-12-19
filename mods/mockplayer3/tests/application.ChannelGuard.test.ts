// ─── 加载通道自愈：锚点丢失必须被心跳重建 ──────────────────────────
// 这条保护的是「档位显示 ticking、实际永远没有 TK 且不报错」这个静默故障：
// 引擎重生点不持久（P1），重连/重载后锚点为空，区块不加载，ticking 无处生成。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import { ensureChannel, setChannelGuardPorts } from "../scripts/application/ChannelGuard";

const OVERWORLD = "minecraft:overworld";
const POINT = { x: 100, y: 64, z: 100, dimensionId: OVERWORLD };

function install(over: { mode?: string; anchor?: unknown; point?: unknown } = {}) {
  const log: string[] = [];
  setChannelGuardPorts({
    modeOf: () => over.mode ?? "ticking-4",
    pointOf: () => (over.point === null ? undefined : ((over.point as never) ?? (POINT as never))),
    anchorOf: () => over.anchor as never,
    kick: (_botId, mode) => {
      log.push(`kick:${mode}`);
    },
    reconcile: async () => {
      log.push("reconcile");
    },
  });
  return { log };
}

test("锚点缺失（重连/重载后的常态）：重建通道并补 ticking", async () => {
  const w = install({ anchor: undefined });
  const result = await ensureChannel(1);

  assert.equal(result.rebuilt, true);
  assert.match(result.reason, /锚点缺失/);
  assert.deepEqual(w.log, ["kick:ticking-4", "reconcile"], "必须先重建锚点再补 ticking");
});

test("锚点指向别的区块：同样重建（判据是区块坐标）", async () => {
  const w = install({ anchor: { ...POINT, x: 1000 } });
  const result = await ensureChannel(2);

  assert.equal(result.rebuilt, true);
  assert.match(result.reason, /不同区块/);
  assert.deepEqual(w.log, ["kick:ticking-4", "reconcile"]);
});

test("锚点在同区块：不重建，只补 ticking", async () => {
  const w = install({ anchor: { ...POINT, x: 104 }, point: { ...POINT, x: 104 } });
  const result = await ensureChannel(3);

  assert.equal(result.rebuilt, false);
  assert.deepEqual(w.log, ["reconcile"], "同区块偏移不该重建加载区");
});

test("none 档：绝不设锚点，但仍要收敛残留 ticking", async () => {
  const w = install({ mode: "none" });
  const result = await ensureChannel(4);

  assert.equal(result.skipped, true);
  assert.deepEqual(w.log, ["reconcile"], "不设锚点，但必须让对账器清掉残留实体");
});

test("无实体：跳过且不报错", async () => {
  install({ point: null });
  const result = await ensureChannel(5);
  assert.equal(result.rebuilt, false);
  assert.match(result.reason, /没有实体位置/);
});
