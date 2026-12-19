// ─── 带 ticking 的传送：窗口与推迟完成回执 ───────────────────────
// 这一组覆盖复审发现的 C5：座位被占时三步传送整体推迟，若推迟回调结束后不补派位置事件，
// 假人已被搬走而记录坐标与加载范围仍停在旧位置——表现为「到了新地方却不加载」。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  setTeleportServicePorts,
  teleportWithOwnTicking,
} from "../scripts/application/TeleportService";
import {
  clearTeleportWindows,
  isInTeleportWindow,
} from "../scripts/application/TeleportWindow";
import { setTickingPorts } from "../scripts/engine/TickingBody";
import type { Point } from "../scripts/domain/Location";

const OVERWORLD = "minecraft:overworld";
const NETHER = "minecraft:nether";

const FROM: Point = { x: 0, y: 64, z: 0, dimensionId: OVERWORLD };

/** 可编程的玩家（座位）与 ticking */
function install(opts: { seatsOccupied?: boolean; tickings?: number } = {}) {
  const log: string[] = [];
  const deferred: Array<() => void> = [];
  let occupied = opts.seatsOccupied === true;

  const rider = { id: "stuck" };
  // 座位清空是**异步**的（这正是三步传送要等的原因）：解体后首次复查仍读到乘客，
  // 第二次复查才真正清空
  let pendingEject = false;
  let riderChecks = 0;
  const player = {
    id: "p1",
    isValid: true,
    dimension: { id: OVERWORLD },
    getComponent: () =>
      ({
        getRiders: () => {
          riderChecks += 1;
          if (!pendingEject) return occupied ? [rider] : [];
          if (riderChecks >= 2) {
            occupied = false;
            pendingEject = false;
            return [];
          }
          return occupied ? [rider] : [];
        },
        addRider: () => {
          log.push("mount");
          return true;
        },
        ejectRiders: () => {
          log.push("eject");
          pendingEject = true;
        },
      }) as never,
  };

  const tickings = Array.from({ length: opts.tickings ?? 1 }, (_, index) => ({
    id: `t${index}`,
    typeId: "mockplayer3:ticking",
    isValid: true,
    dimension: { id: OVERWORLD },
    getTags: () => ["mockplayer3:ticking", "mockplayer3:ticking_1_r4"],
    addTag: () => true,
    remove: () => undefined,
    teleport: () => log.push("tpTicking"),
  }));

  setTickingPorts({
    getDimension: (id: string) => ({ id }) as never,
    runAfterTicks: (_ticks, fn) => {
      log.push("waitSeats");
      fn();
    },
  });

  const completed: Point[] = [];
  setTeleportServicePorts({
    listTickings: () => tickings as never,
    holder: () => (player as never) ?? null,
    defer: (fn) => deferred.push(fn),
    onDeferredComplete: (_botId, point) => completed.push(point),
    moveTo: () => {
      log.push("move");
      return { ok: true, reason: "" };
    },
  });

  return { log, deferred, completed, tickings };
}

const TO: Point = { x: 1000, y: 64, z: 1000, dimensionId: OVERWORLD };
/** 跨维度目标（用于移除路径） */
const TO_NETHER: Point = { x: 8, y: 64, z: 8, dimensionId: NETHER };

test("同区块：不解体、不搬 ticking，直接写位置", () => {
  clearTeleportWindows();
  const w = install();
  const result = teleportWithOwnTicking(1, FROM, { ...FROM, x: 4 });

  assert.equal(result.ok, true);
  assert.equal(result.deferred, false);
  assert.deepEqual(w.log, ["move"], "同区块不得解体、不得搬 ticking");
  assert.equal(isInTeleportWindow(1), false);
});

test("跨区块但名下无 ticking：退化为普通传送，不登记窗口", () => {
  clearTeleportWindows();
  const w = install({ tickings: 0 });
  const result = teleportWithOwnTicking(1, FROM, TO);

  assert.equal(result.ok, true);
  assert.deepEqual(w.log, ["move"]);
  assert.equal(isInTeleportWindow(1), false);
});

test("跨区块且座位已空：三步执行完，窗口立即闭合", () => {
  clearTeleportWindows();
  const w = install({ seatsOccupied: false });
  const result = teleportWithOwnTicking(1, FROM, TO);

  assert.equal(result.ok, true);
  assert.equal(result.deferred, false);
  assert.ok(w.log.includes("move"));
  assert.equal(isInTeleportWindow(1), false, "同帧路径必须闭合窗口");
});

test("跨区块且座位被占：推迟期间窗口保持，完成后闭合并派发完成回执", () => {
  clearTeleportWindows();
  const w = install({ seatsOccupied: true });

  const result = teleportWithOwnTicking(1, FROM, TO);
  assert.equal(result.deferred, true, "座位未清空必须推迟");
  assert.equal(
    isInTeleportWindow(1),
    true,
    "推迟期间窗口必须保持，心跳不得插手",
  );
  assert.equal(w.deferred.length, 1);
  assert.equal(w.completed.length, 0, "推迟期间不得提前回执");

  // 执行推迟回调：内部等待座位清空 → 传送 → 搬 ticking → 合体
  w.deferred[0]!();

  assert.equal(isInTeleportWindow(1), false, "回调结束必须闭合窗口");
  assert.deepEqual(w.completed, [TO], "必须补派完成回执（C5 的回归防线）");
  assert.ok(w.log.includes("move"));
  assert.ok(w.log.includes("tpTicking"));
});

test("推迟回调抛错也要闭合窗口且不回执", () => {
  clearTeleportWindows();
  const w = install({ seatsOccupied: true });
  setTeleportServicePorts({
    listTickings: () => w.tickings as never,
    holder: () =>
      ({
        id: "p1",
        isValid: true,
        dimension: { id: OVERWORLD },
        getComponent: () => ({
          getRiders: () => [{ id: "stuck" }],
          addRider: () => true,
          ejectRiders: () => undefined,
        }),
      }) as never,
    defer: (fn) => w.deferred.push(fn),
    onDeferredComplete: (_botId, point) => w.completed.push(point),
    moveTo: () => {
      throw new Error("引擎炸了");
    },
  });

  teleportWithOwnTicking(1, FROM, TO);
  assert.doesNotThrow(() => w.deferred[0]!());
  assert.equal(
    isInTeleportWindow(1),
    false,
    "异常也必须闭合窗口，否则该假人永不再被对账",
  );
  assert.equal(w.completed.length, 0, "传送失败不得回执");
});

test("实体不可达：给可读原因，不登记窗口", () => {
  clearTeleportWindows();
  install();
  setTeleportServicePorts({
    listTickings: () => [],
    holder: () => null,
    defer: () => undefined,
    onDeferredComplete: () => undefined,
    moveTo: () => ({ ok: true, reason: "" }),
  });

  const result = teleportWithOwnTicking(1, FROM, TO);
  assert.equal(result.ok, false);
  assert.match(result.reason, /实体不可达/);
  assert.equal(isInTeleportWindow(1), false);
});

test("跨维度：座位未清空同样推迟，完成后回执（参考三步）", () => {
  clearTeleportWindows();
  const w = install({ seatsOccupied: true });
  const result = teleportWithOwnTicking(1, FROM, TO_NETHER);

  assert.equal(result.ok, true);
  assert.equal(result.deferred, true, "跨维度同样要等座位清空");
  assert.equal(isInTeleportWindow(1), true, "推迟路径窗口保持");

  w.deferred.forEach((fn) => fn());
  assert.ok(w.log.includes("move"), "座位清空后才传送");
  assert.equal(isInTeleportWindow(1), false, "回调结束必须闭合窗口");
});
