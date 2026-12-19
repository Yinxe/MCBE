// ─── 常加载服务测试（注入端口） ───────────────────────────────────
// 锁住四条只在事故里才会暴露的顺序：锚点取实体实际位置、释放是「停泊→清除」两步、
// none 档幂等释放、建立类动作在没有位置时延后而不是失败。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  RESEED_MERGE_TICKS,
  anchorAt,
  applyChunkLoadChange,
  kickChunkLoad,
  migrateChunkLoad,
  releaseChunkLoad,
  seedInherit,
  setChunkLoadServicePorts,
  switchAnchorForRespawn,
  waitForPoseReady,
} from "../scripts/application/ChunkLoadService";

const OVERWORLD = "minecraft:overworld";

/** kick 的延迟队列（参考语义：下一拍才真正建立） */
const deferred: Array<() => void> = [];
/** 定时器队列（重播种合并窗口） */
const timers: Array<{ ticks: number; fn: () => void }> = [];
let currentMode = "weak";
const POINT = { x: 10, y: 64, z: -20, dimensionId: OVERWORLD };

interface Calls {
  anchors: Array<{
    botId: number;
    point: { x: number; y: number; z: number; dimensionId: string };
  }>;
  parked: number[];
  cleared: number[];
  seeded: number[];
  enqueued: Array<{ botId: number; point: unknown }>;
  dequeued: number[];
  removedSeeds: number[];
  reconciled: number[];
  waits: number[];
  waitPoints: Array<{ x: number; y: number; z: number; dimensionId: string }>;
}

function install(
  opts: {
    hasPoint?: boolean;
    hasRecordPoint?: boolean;
    pointY?: number;
    anchorOk?: boolean;
    ready?: boolean;
    seedOk?: boolean;
    logOrder?: string[];
    defer?: (fn: () => void) => void;
  } = {},
) {
  const calls: Calls = {
    anchors: [],
    parked: [],
    cleared: [],
    seeded: [],
    enqueued: [],
    dequeued: [],
    removedSeeds: [],
    reconciled: [],
    waits: [],
    waitPoints: [],
  };

  setChunkLoadServicePorts({
    pointOf: () =>
      opts.hasPoint === false
        ? undefined
        : ({ ...POINT, y: opts.pointY ?? POINT.y } as never),
    recordPointOf: () =>
      opts.hasRecordPoint === false ? undefined : (POINT as never),
    setBaseline: () => {
      opts.logOrder?.push("baseline");
    },
    clearBaseline: () => {
      opts.logOrder?.push("clearBaseline");
    },
    // 测试替身与真实引擎同口径：这里做简单的 [-64,320] 夹取
    clampAnchorY: (_dimensionId, y) => Math.min(Math.max(y, -64), 320),
    setAnchor: (botId, point) => {
      opts.logOrder?.push("anchor");
      calls.anchors.push({ botId, point });
      return opts.anchorOk === false
        ? { ok: false, reason: "引擎拒绝" }
        : { ok: true, reason: "" };
    },
    parkAnchor: (botId) => {
      opts.logOrder?.push("park");
      calls.parked.push(botId);
      return { ok: true, reason: "" };
    },
    clearAnchor: (botId) => {
      opts.logOrder?.push("clearAnchor");
      calls.cleared.push(botId);
      return { ok: true, reason: "" };
    },
    waitForChunk: async (_botId, point) => {
      calls.waits.push(1);
      calls.waitPoints.push(point);
      return {
        ready: opts.ready !== false,
        waitedTicks: opts.ready === false ? 20 : 2,
      };
    },
    seedNow: async (botId) => {
      calls.seeded.push(botId);
      return {
        ok: opts.seedOk !== false,
        areaId: `mp_tc_${botId}`,
        reason: opts.seedOk === false ? "额度不足" : "",
        waitedTicks: 4,
        timedOut: false,
      };
    },
    removeSeed: (botId) => {
      opts.logOrder?.push("removeSeed");
      calls.removedSeeds.push(botId);
      return { ok: true, reason: "" };
    },
    enqueueSeed: (botId, point) => {
      opts.logOrder?.push("seed");
      calls.enqueued.push({ botId, point });
    },
    dequeueSeed: (botId) => {
      opts.logOrder?.push("dequeueSeed");
      calls.dequeued.push(botId);
    },
    reconcileTicking: (botId) => {
      calls.reconciled.push(botId);
    },
    modeOf: () => currentMode,
    defer: (fn) => {
      opts.logOrder?.push("defer");
      if (opts.defer) opts.defer(fn);
      else deferred.push(fn);
    },
    afterTicks: (ticks, fn) => {
      timers.push({ ticks, fn });
    },
  });

  return calls;
}

test("锚点：取实体实际位置，设中心后等待就绪", async () => {
  const calls = install();
  const result = await anchorAt(3, "weak");
  assert.equal(result.ok, true);
  assert.equal(result.ready, true);
  assert.equal(calls.anchors.length, 1);
  assert.deepEqual(
    calls.anchors[0]!.point,
    POINT,
    "必须用实体实际位置，不得用记录坐标",
  );
  assert.equal(calls.waits.length, 1);
});

test("锚点：none 档跳过；无实体时给可读原因；引擎拒绝时如实回报", async () => {
  const calls = install();
  assert.equal((await anchorAt(3, "none")).ok, true);
  assert.equal(calls.anchors.length, 0);

  // 实体与记录都没有位置才算失败；只有实体缺失时按记录位置兜底（参考 manager.js:1003）
  install({ hasPoint: false, hasRecordPoint: false });
  const noPoint = await anchorAt(4, "ticking-4");
  assert.equal(noPoint.ok, false);
  assert.match(noPoint.reason, /没有实体位置也没有记录位置/);

  install({ anchorOk: false });
  const rejected = await anchorAt(5, "weak");
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /引擎拒绝/);
});

test("锚点：区块未就绪不判失败（调用方继续写姿态）", async () => {
  install({ ready: false });
  const result = await anchorAt(6, "weak");
  assert.equal(result.ok, true, "就绪超时属于降级而不是失败");
  assert.equal(result.ready, false);
  assert.match(result.reason!, /未就绪/);
});

test("释放：撤销排队 → 删区 → 停泊 → 清除，四步齐全", () => {
  const calls = install();
  const result = releaseChunkLoad(7, "inherit57");
  assert.equal(result.ok, true);
  assert.deepEqual(calls.dequeued, [7]);
  assert.deepEqual(calls.removedSeeds, [7]);
  assert.deepEqual(calls.parked, [7]);
  assert.deepEqual(calls.cleared, [7]);
});

test("释放：停泊失败仍执行清除（两步互不阻断）", () => {
  const calls = install();
  setChunkLoadServicePorts({
    parkAnchor: () => ({ ok: false, reason: "停泊失败" }),
    pointOf: () => POINT as never,
    recordPointOf: () => POINT as never,
    setBaseline: () => undefined,
    clearBaseline: () => undefined,
    clampAnchorY: (_dimensionId, y) => y,
    setAnchor: () => ({ ok: true, reason: "" }),
    clearAnchor: (botId) => {
      calls.cleared.push(botId);
      return { ok: true, reason: "" };
    },
    waitForChunk: async () => ({ ready: true, waitedTicks: 0 }),
    seedNow: async () => ({
      ok: true,
      areaId: "",
      reason: "",
      waitedTicks: 0,
      timedOut: false,
    }),
    removeSeed: () => ({ ok: true, reason: "" }),
    enqueueSeed: () => undefined,
    dequeueSeed: () => undefined,
    reconcileTicking: () => undefined,
    modeOf: () => "weak",
    defer: (fn) => {
      deferred.push(fn);
    },
    afterTicks: (ticks, fn) => {
      timers.push({ ticks, fn });
    },
  });

  releaseChunkLoad(8, "weak");
  assert.deepEqual(calls.cleared, [8], "停泊失败也必须继续清除");
});

test("播种：入队即返回，不等待建区", () => {
  const calls = install();
  const result = seedInherit(9, "inherit57");
  assert.equal(result.ok, true);
  assert.equal(calls.enqueued.length, 1);
  assert.deepEqual(calls.enqueued[0]!.point, POINT);

  assert.equal(seedInherit(9, "weak").ok, true, "非继承档不入队");
  assert.equal(calls.enqueued.length, 1);
});

test("改档：none → none 幂等释放（修「显示不加载却仍在加载」）", async () => {
  const calls = install();
  const result = await applyChunkLoadChange({
    botId: 10,
    previousMode: "none",
    nextMode: "none",
    timing: "immediate",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.cleared, [10], "无变化也要确保加载中心已清");
});

test("改档：任意档 → none 立即释放（释放不需要实体）", async () => {
  const calls = install({ hasPoint: false });
  const result = await applyChunkLoadChange({
    botId: 11,
    previousMode: "inherit57",
    nextMode: "none",
    timing: "releaseOnly",
  });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.parked, [11]);
  assert.deepEqual(calls.cleared, [11]);
});

test("改档：inherit57 → ticking-4 同时删继承层与补实体层", async () => {
  const calls = install();
  const result = await applyChunkLoadChange({
    botId: 12,
    previousMode: "inherit57",
    nextMode: "ticking-4",
    timing: "immediate",
  });
  assert.equal(result.ok, true);
  assert.ok(calls.removedSeeds.includes(12), "必须删继承层");
  assert.equal(
    calls.reconciled.includes(12),
    false,
    "参考不在改档内对账 ticking：交给心跳下一轮（manager.js:1008-1023）",
  );
  assert.equal(calls.anchors.length, 1, "跨档要重设加载中心");
});

test("改档：离线/待重生只做拆，建立类动作延后", async () => {
  const calls = install({ hasPoint: false });
  const result = await applyChunkLoadChange({
    botId: 13,
    previousMode: "inherit57",
    nextMode: "ticking-4",
    timing: "deferred",
  });
  assert.equal(result.ok, true);
  assert.equal(result.deferred, true);
  assert.equal(calls.anchors.length, 0, "没有位置不得设中心");
  assert.equal(
    calls.removedSeeds.includes(13),
    false,
    "延后路径不预拆层：参考 manager.js:996-1000 只回提示",
  );
  assert.match(result.reason, /下次上线/);
});

test("改档：升档建中心失败要如实回报（调用方据此回滚记录）", async () => {
  install({ anchorOk: false });
  const result = await applyChunkLoadChange({
    botId: 14,
    previousMode: "weak",
    nextMode: "inherit57",
    timing: "immediate",
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /引擎拒绝/);
});

test("kick：none 档只释放、不排队（设锚点等于把 none 变成弱加载）", () => {
  const calls = install();
  deferred.length = 0;
  kickChunkLoad(15, "none");
  assert.equal(calls.anchors.length, 0);
  assert.deepEqual(calls.cleared, [15]);
  assert.equal(deferred.length, 0, "none 档不得进入延迟建立队列");
});

test("kick：非 none 档延迟一拍建立；继承档入队播种", async () => {
  const calls = install();
  deferred.length = 0;
  currentMode = "inherit57";
  kickChunkLoad(16, "inherit57");
  assert.equal(
    calls.anchors.length,
    0,
    "调用当刻不得建立（参考语义：推迟一拍）",
  );
  deferred.forEach((fn) => fn());
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls.anchors.length, 1);
  assert.equal(calls.enqueued.length, 1);

  install();
  const ticking = install();
  deferred.length = 0;
  currentMode = "ticking-5";
  kickChunkLoad(17, "ticking-5");
  deferred.forEach((fn) => fn());
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ticking.anchors.length, 1);
  assert.equal(ticking.enqueued.length, 0, "ticking 档不得进播种队列");
  void calls;
});

test("重生窗口：跨区块才切；同区块/none 档不切", () => {
  const calls = install();
  const death = { ...POINT };
  const far = { ...POINT, x: 500 };

  assert.equal(switchAnchorForRespawn(18, "weak", death, far), true);
  assert.equal(calls.anchors.length, 1);
  assert.deepEqual(calls.anchors[0]!.point, far, "必须切到记录重生点");

  assert.equal(
    switchAnchorForRespawn(19, "weak", death, { ...death, x: 2 }),
    false,
    "同区块不切",
  );
  assert.equal(
    switchAnchorForRespawn(20, "none", death, far),
    false,
    "none 档不切",
  );
});

test("切到 none：释放通道的同时必须移除 ticking（实体是另一条通道）", async () => {
  const calls = install();
  const result = await applyChunkLoadChange({
    botId: 30,
    previousMode: "ticking-4",
    nextMode: "none",
    timing: "immediate",
  });
  assert.equal(result.ok, true);
  assert.equal(
    calls.reconciled.includes(30),
    false,
    "参考释放只做释放；ticking 由心跳按档位清理（manager.js:987-990）",
  );
  assert.deepEqual(calls.cleared, [30], "通道仍要释放");
});

test("重播种合并窗口：20 刻内多次位移只排一次", async () => {
  const calls = install();
  currentMode = "inherit57";
  timers.length = 0;

  await migrateChunkLoad(40, "inherit57");
  await migrateChunkLoad(40, "inherit57");
  await migrateChunkLoad(40, "inherit57");

  assert.equal(timers.length, 1, "连续位移必须合并成一次播种");
  assert.equal(timers[0]!.ticks, RESEED_MERGE_TICKS);

  timers[0]!.fn();
  assert.equal(calls.enqueued.length, 1, "到期后只入队一次");
});

test("重播种开跑前复核档位：窗口内降到 weak 就不播种", async () => {
  const calls = install();
  currentMode = "inherit57";
  timers.length = 0;

  await migrateChunkLoad(41, "inherit57");
  currentMode = "weak";
  timers[0]!.fn();

  assert.equal(calls.enqueued.length, 0, "档位已不需要继承层时不得播种");
});

test("释放会取消合并窗口里的重播种（否则 20 刻后仍会为已释放身份播种）", async () => {
  const calls = install();
  currentMode = "inherit57";
  timers.length = 0;

  await migrateChunkLoad(42, "inherit57");
  assert.equal(timers.length, 1);

  releaseChunkLoad(42, "inherit57");
  timers[0]!.fn(); // 定时器仍会触发，但被取消后不得播种

  assert.equal(calls.enqueued.length, 0, "已释放的身份不得再播种");
});

test("kick 顺序：同步建基线 → 延迟 → 建锚 → 等就绪 → 播种", async () => {
  const order: string[] = [];
  const deferred: Array<() => void> = [];
  install({
    hasPoint: true,
    logOrder: order,
    defer: (fn) => deferred.push(fn),
  });

  kickChunkLoad(1, "inherit57");
  assert.equal(order[0], "baseline", "基线必须同步建立（在延迟回调之前）");
  assert.equal(order[1], "defer", "随后把建立动作推迟一拍");

  deferred.shift()!();
  await new Promise((r) => setImmediate(r));

  assert.ok(
    order.indexOf("anchor") > order.indexOf("defer"),
    "延迟回调里先建锚",
  );
  assert.ok(
    order.indexOf("seed") > order.indexOf("anchor"),
    "锚点之后才排播种",
  );
});

test("释放顺序：清基线 → 撤队列 → 删区 → 停泊 → 清锚", async () => {
  const order: string[] = [];
  install({ hasPoint: true, logOrder: order });
  releaseChunkLoad(1, "inherit57");
  // 顺序照参考 releaseChunkLoad：撤队列 → 清基线 → 删区 → 停泊 → 清锚
  assert.equal(order[0], "dequeueSeed", "先撤销排队播种");
  assert.equal(
    order[1],
    "clearBaseline",
    "再清位置基线（参考 observedPositions.delete）",
  );
  assert.equal(order[2], "removeSeed", "删继承层区");
  assert.equal(order[3], "park", "停泊加载中心");
  assert.equal(order[4], "clearAnchor", "最后清加载中心");
});

test("加载中心 Y：越界时 setAnchor 与 waitForChunk 都用夹取后的极值", async () => {
  const low = install({ pointY: -500 });
  await anchorAt(41, "inherit57");
  assert.equal(
    low.anchors[low.anchors.length - 1]!.point.y,
    -64,
    "低于世界高度必须夹到 min",
  );

  const high = install({ pointY: 999 });
  await anchorAt(42, "inherit57");
  assert.equal(
    high.anchors[high.anchors.length - 1]!.point.y,
    320,
    "高于世界高度必须夹到 max",
  );
});

test("写姿态前等区块：读实体位置、夹取 Y、走 waitForChunk", async () => {
  const low = install({ pointY: -500 });
  const waited = await waitForPoseReady(50);
  assert.deepEqual(waited, { ready: true, waitedTicks: 2 });
  assert.equal(low.waits.length, 1);
  assert.equal(
    low.waitPoints[0]!.y,
    -64,
    "等待用夹取后的 Y（isChunkLoaded 对越界 Y 恒 false）",
  );
  assert.equal(low.waitPoints[0]!.dimensionId, OVERWORLD);

  const high = install({ pointY: 999 });
  await waitForPoseReady(51);
  assert.equal(high.waitPoints[0]!.y, 320);

  const missing = install({ hasPoint: false });
  assert.deepEqual(await waitForPoseReady(52), {
    ready: false,
    waitedTicks: 0,
  });
  assert.equal(missing.waits.length, 0, "没有实体就不等待");
});

test("写姿态前等区块：超时如实带回 ready=false，不判失败", async () => {
  install({ ready: false });
  const waited = await waitForPoseReady(53);
  assert.equal(waited.ready, false);
  assert.equal(waited.waitedTicks, 20);
});
