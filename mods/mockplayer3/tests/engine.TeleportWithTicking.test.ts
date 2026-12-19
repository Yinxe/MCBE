// ─── 三步传送测试 ─────────────────────────────────────────────────
// 锁住四件事：同区块不解体、跨区块顺序固定（解体→传送假人→搬 ticking→合体）、
// 座位未清空时整体推迟、超时把 ticking 合回并放弃传送（绝不停在解体态）。
import "./stubs/MinecraftRuntime"; // 必须首行：@minecraft/* 只发 d.ts

import test from "node:test";
import assert from "node:assert/strict";

import {
  PASSENGER_CLEAR_CHECKPOINTS,
  setTickingPorts,
  teleportWithTicking,
} from "../scripts/engine/TickingBody";
import { TICKING_ENTITY_ID } from "../scripts/domain/Ticking";

const OVERWORLD = "minecraft:overworld";
const NETHER = "minecraft:nether";

// 维度解析经端口：测试注入只带 id 的替身，使传送日志能读到目标维度
setTickingPorts({ getDimension: (id: string) => ({ id }) as never });

/** 记录事件顺序 */
function recorder() {
  const log: string[] = [];
  return { log, push: (entry: string) => log.push(entry) };
}

/**
 * 可编程的假人（座位组件）。
 *
 * **座位清空是异步的**（这正是三步传送要等的原因）：`ejectRiders()` 之后的前
 * `clearAfterRiders` 次 `getRiders()` 仍读到乘客，之后才真正清空。
 */
function makePlayer(opts: { clearAfterRiders?: number; log: string[] }) {
  const riders: Array<{ id: string }> = [];
  const clearAfter = opts.clearAfterRiders ?? 0;
  let pendingEject = false;
  let checks = 0;

  const player = {
    id: "p1",
    isValid: true,
    dimension: { id: OVERWORLD },
    getComponent: (type: string) =>
      type === "minecraft:rideable"
        ? {
            getRiders: () => {
              checks += 1;
              if (!pendingEject) return [...riders];
              if (checks >= clearAfter) {
                riders.length = 0;
                pendingEject = false;
                return [];
              }
              return [{ id: "stuck" }];
            },
            addRider: (rider: { id: string }) => {
              opts.log.push(`mount:${rider.id}`);
              if (!riders.some((r) => r.id === rider.id))
                riders.push({ id: rider.id });
              return true;
            },
            ejectRiders: () => {
              opts.log.push("eject");
              pendingEject = true;
            },
          }
        : undefined,
  };
  return { player, riders };
}

/** 可编程的 ticking 实体 */
function makeTicking(id: string, dimensionId: string, log: string[]) {
  return {
    id,
    typeId: TICKING_ENTITY_ID,
    isValid: true,
    dimension: { id: dimensionId },
    getTags: () => [],
    addTag: () => true,
    remove: () => undefined,
    teleport: (_loc: unknown, options?: { dimension?: { id?: string } }) => {
      log.push(`tpTicking:${id}:${options?.dimension?.id ?? "?"}`);
    },
  };
}

test("同区块：不解体、不搬 ticking，只写位置", () => {
  const rec = recorder();
  const { player } = makePlayer({ log: rec.log });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);

  const result = teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 1, y: 64, z: 1 },
    dimensionId: OVERWORLD,
    tickings: [ticking as never],
    crossesChunk: false,
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.dismounted, false);
  assert.equal(result.deferred, false);
  assert.deepEqual(rec.log, ["move"], "同区块不得解体、不得搬 ticking");
});

test("跨区块且座位已空：先传送假人，再搬 ticking，最后合体", () => {
  const rec = recorder();
  const { player } = makePlayer({ clearAfterRiders: 0, log: rec.log });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);

  const result = teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 100, y: 64, z: 100 },
    dimensionId: OVERWORLD,
    tickings: [ticking as never],
    crossesChunk: true,
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.dismounted, true);
  assert.equal(result.mounted, true);
  assert.deepEqual(
    rec.log,
    ["eject", "move", "tpTicking:t1:minecraft:overworld", "mount:t1"],
    "顺序固定：解体 → 传送假人 → 搬 ticking → 合体",
  );
});

test("跨区块且座位未清空：整体推迟，本次不写位置", () => {
  const rec = recorder();
  const { player } = makePlayer({ clearAfterRiders: 2, log: rec.log });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);
  const deferred: Array<() => void> = [];

  const result = teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 100, y: 64, z: 100 },
    dimensionId: OVERWORLD,
    tickings: [ticking as never],
    crossesChunk: true,
    defer: (fn) => deferred.push(fn),
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.deferred, true, "座位未清空必须推迟，不得同帧传送");
  assert.deepEqual(rec.log, ["eject"], "推迟路径下不得写位置");
  assert.equal(deferred.length, 1, "必须把后续动作交给 defer 回调");
});

test("推迟路径：座位清空后按顺序完成，且检查点阶梯执行", () => {
  const rec = recorder();
  // 进入等待前 + 第一个检查点都仍占座，第二个检查点才真正清空
  const { player } = makePlayer({ clearAfterRiders: 3, log: rec.log });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);
  const deferred: Array<() => void> = [];
  const waits: number[] = [];

  setTickingPorts({
    runAfterTicks: (ticks, fn) => {
      waits.push(ticks);
      fn();
    },
  });

  teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 100, y: 64, z: 100 },
    dimensionId: OVERWORLD,
    tickings: [ticking as never],
    crossesChunk: true,
    defer: (fn) => deferred.push(fn),
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  // 触发推迟回调：座位在第二个检查点才清空
  deferred[0]!();

  assert.deepEqual(rec.log.slice(-3), [
    "move",
    "tpTicking:t1:minecraft:overworld",
    "mount:t1",
  ]);
  assert.deepEqual(
    waits,
    [PASSENGER_CLEAR_CHECKPOINTS[0]],
    "第一个检查点仍占用，按阶梯等下一档",
  );
});

test("推迟路径：座位永不清空时到上限放弃，并把 ticking 合回去", () => {
  const rec = recorder();
  const { player } = makePlayer({
    clearAfterRiders: Number.POSITIVE_INFINITY,
    log: rec.log,
  });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);
  const deferred: Array<() => void> = [];
  const waits: number[] = [];

  setTickingPorts({
    runAfterTicks: (ticks, fn) => {
      waits.push(ticks);
      fn();
    },
  });

  teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 100, y: 64, z: 100 },
    dimensionId: OVERWORLD,
    tickings: [ticking as never],
    crossesChunk: true,
    defer: (fn) => deferred.push(fn),
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  deferred[0]!();

  assert.equal(rec.log.includes("move"), false, "放弃时绝不写位置");
  assert.match(
    rec.log.join(","),
    /mount:t1/,
    "必须把 ticking 合回去，不能停在解体态",
  );
  assert.deepEqual(
    waits,
    [...PASSENGER_CLEAR_CHECKPOINTS],
    "三个检查点跑满即放弃",
  );
});

test("无 defer 且座位未清空：直接判失败并给出可读原因", () => {
  const rec = recorder();
  const { player } = makePlayer({
    clearAfterRiders: Number.POSITIVE_INFINITY,
    log: rec.log,
  });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);

  const result = teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 100, y: 64, z: 100 },
    dimensionId: OVERWORLD,
    tickings: [ticking as never],
    crossesChunk: true,
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  assert.equal(result.ok, false);
  assert.match(result.reason, /乘客/);
  assert.equal(rec.log.includes("move"), false);
});

test("缺实体或缺位置：给可读原因，不抛错", () => {
  const missing = teleportWithTicking({
    fakePlayer: undefined,
    location: { x: 0, y: 0, z: 0 },
    dimensionId: OVERWORLD,
    tickings: [],
    move: () => ({ ok: true, reason: "" }),
  });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /缺少假人实体/);
});

test("跨维度：仍走三步（解体 → 传送 → 搬 ticking → 合体），不先移除", () => {
  const rec = recorder();
  const { player } = makePlayer({ clearAfterRiders: 0, log: rec.log });
  const ticking = makeTicking("t1", OVERWORLD, rec.log);

  const result = teleportWithTicking({
    fakePlayer: player as never,
    location: { x: 8, y: 64, z: 8 },
    dimensionId: NETHER,
    tickings: [ticking as never],
    crossesChunk: true,
    move: () => {
      rec.push("move");
      return { ok: true, reason: "" };
    },
  });

  assert.equal(result.ok, true);
  assert.deepEqual(
    rec.log,
    ["eject", "move", "tpTicking:t1:minecraft:nether", "mount:t1"],
    "跨维度同样三步",
  );
});
