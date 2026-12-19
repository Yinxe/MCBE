// ─── 集成测试：传送 → 位置事件 → 加载迁移 → 重播种 ────────────────
// 用真实的 PositionTracker / ChunkLoadService / SeedQueue，只把引擎动作换成
// 记录型替身。这样验证的是「链路接线与顺序」，不是替身自己的逻辑：
// 传送后继承层是否在新位置重播、记录位置是否落盘，都能在 Node 侧看到。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  forgetPositionBaseline,
  registerActiveMove,
  setPositionTrackerPorts,
} from "../scripts/application/PositionTracker";
import {
  migrateChunkLoad,
  setChunkLoadServicePorts,
} from "../scripts/application/ChunkLoadService";
import {
  clearSeedQueue,
  enqueueSeed,
  setSeedQueuePorts,
} from "../scripts/engine/SeedQueue";
import type { PositionChangePayload } from "../scripts/domain/Location";

const OVERWORLD = "minecraft:overworld";
const A = { x: 100, y: 64, z: 100, dimensionId: OVERWORLD };
const B = { x: 2000, y: 64, z: 2000, dimensionId: OVERWORLD };

function makeWorld() {
  const w = {
    pose: { ...A },
    recordPos: { ...A },
    anchors: [] as Array<{ x: number; z: number; dimensionId: string }>,
    seeds: [] as Array<{ x: number; z: number; dimensionId: string }>,
    written: [] as Array<{ x: number; z: number }>,
    timers: [] as Array<{ ticks: number; fn: () => void }>,
    deferred: [] as Array<() => void>,
  };

  setPositionTrackerPorts({
    readPoint: () => ({ ...w.pose }),
    isOnline: () => true,
    recordPointOf: () => ({ ...w.recordPos }),
    dispatch: (payload: PositionChangePayload) => {
      // 与 Composition 的订阅者同构：跨区块才迁移加载
      if (payload.crossesChunk)
        void migrateChunkLoad(payload.botId, "inherit57");
    },
    writeBack: (_botId, point) => {
      w.recordPos = { ...point };
      w.written.push({ x: point.x, z: point.z });
      return true;
    },
  });

  setChunkLoadServicePorts({
    pointOf: () => ({ ...w.pose }),
    recordPointOf: () => ({ ...w.recordPos }),
    setBaseline: () => undefined,
    clearBaseline: () => undefined,
    clampAnchorY: (_dimensionId, y) => y,
    setAnchor: (_botId, point) => {
      w.anchors.push({
        x: point.x,
        z: point.z,
        dimensionId: point.dimensionId,
      });
      return { ok: true, reason: "" };
    },
    parkAnchor: () => ({ ok: true, reason: "" }),
    clearAnchor: () => ({ ok: true, reason: "" }),
    waitForChunk: async () => ({ ready: true, waitedTicks: 0 }),
    seedNow: async () => ({
      ok: true,
      areaId: "",
      reason: "",
      waitedTicks: 0,
      timedOut: false,
    }),
    removeSeed: () => ({ ok: true, reason: "" }),
    enqueueSeed: (botId, point) =>
      enqueueSeed({
        botId,
        name: `sim-${botId}`,
        dimensionId: point.dimensionId,
        center: point,
      }),
    dequeueSeed: () => undefined,
    modeOf: () => "inherit57",
    reconcileTicking: () => undefined,
    defer: (fn) => w.deferred.push(fn),
    afterTicks: (ticks, fn) => w.timers.push({ ticks, fn }),
  });

  setSeedQueuePorts({
    modeOf: () => "inherit57",
    // 出队时重读最新记录位置（参考语义）
    latestRequest: (botId) => ({
      botId,
      name: `sim-${botId}`,
      dimensionId: w.recordPos.dimensionId,
      center: { ...w.recordPos },
    }),
    execute: async (request) => {
      w.seeds.push({
        x: request.center.x,
        z: request.center.z,
        dimensionId: request.center.dimensionId,
      });
      return {
        ok: true,
        areaId: "",
        reason: "",
        waitedTicks: 0,
        timedOut: false,
      };
    },
  });

  return w;
}

test("传送后：位置事件驱动迁移 → 20 刻合并 → 在新位置重播种 → 位置落盘", async () => {
  clearSeedQueue();
  forgetPositionBaseline(1);
  const w = makeWorld();

  // 建立初始基线（首次主动位移）
  registerActiveMove(1, A);

  // 模拟脚本传送：实体已在新位置，再登记主动位移
  w.pose = { ...B };
  registerActiveMove(1, B);

  // 位置写回发生在本刻（落盘）
  assert.deepEqual(w.recordPos, B, "主动位移必须立刻写回记录");

  // 迁移是异步的（anchorAt 里有 await），让它跑完
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    { x: w.anchors.at(-1)!.x, z: w.anchors.at(-1)!.z },
    { x: B.x, z: B.z },
    "加载中心必须迁到新位置",
  );
  const merge = w.timers.find((t2) => t2.ticks === 20);
  assert.ok(merge, "跨区块迁移后必须排一次 20 刻合并的重播种");

  // 到点执行：中心必须取到期时的实体/记录位置，而不是入队时的旧坐标
  merge!.fn();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(
    { x: w.seeds.at(-1)!.x, z: w.seeds.at(-1)!.z },
    { x: B.x, z: B.z },
    "重播种中心必须是新位置",
  );
});

test("下线捕获：没有心跳基线时也必须把当前位置落盘（重启不丢位置）", () => {
  clearSeedQueue();
  forgetPositionBaseline(2);
  const w = makeWorld();
  w.recordPos = { ...A };

  // 脚本刚重载：基线为空；下线路径读到的实体位置是 B
  w.pose = { ...B };
  registerActiveMove(2, B);

  assert.deepEqual(w.recordPos, B, "重启后基线为空也必须写回当前坐标");
  assert.deepEqual(w.written.at(-1), { x: B.x, z: B.z });
});

test("跨维度传送：继承层也必须在新维度重建（crossesChunk 含维度）", async () => {
  clearSeedQueue();
  forgetPositionBaseline(3);
  const w = makeWorld();

  registerActiveMove(3, A);

  // 实体切到另一维度（引擎传送门/脚本跨维度），主动位移登记
  const target = { x: 800, y: 64, z: 800, dimensionId: "minecraft:nether" };
  w.pose = { ...target };
  registerActiveMove(3, target);
  assert.equal(
    w.recordPos.dimensionId,
    "minecraft:nether",
    "记录必须写回新维度",
  );

  await new Promise((resolve) => setImmediate(resolve));

  const anchor = w.anchors.at(-1)!;
  assert.equal(
    anchor.dimensionId,
    "minecraft:nether",
    "加载中心必须迁到新维度",
  );
  const merge = w.timers.find((t2) => t2.ticks === 20);
  assert.ok(merge, "跨维度同样走 20 刻合并重播种");

  merge!.fn();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));

  const seed = w.seeds.at(-1)!;
  assert.equal(seed.dimensionId, "minecraft:nether", "继承层必须在新维度播种");
  assert.deepEqual({ x: seed.x, z: seed.z }, { x: target.x, z: target.z });
});
