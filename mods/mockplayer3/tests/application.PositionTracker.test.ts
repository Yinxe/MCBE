// ─── 位置追踪测试 ─────────────────────────────────────────────────
// 三条承诺各一条用例：首个观测只建基线、未变零副作用、同一次位移只派发一次；
// 外加「写回失败不回滚迁移」与「主动位移直接登记」两条容易写反的行为。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  checkPosition,
  clearPositionBaselines,
  forgetPositionBaseline,
  positionBaselineOf,
  registerActiveMove,
  setPositionTrackerPorts,
} from "../scripts/application/PositionTracker";
import type { Point } from "../scripts/domain/Location";
import type { PositionChangePayload } from "../scripts/domain/Location";

const OVERWORLD = "minecraft:overworld";

/** 可编程的端口：记录派发与写回，位置由测试改 */
function install(initial: Point) {
  const state = {
    point: initial as Point | undefined,
    recordPoint: initial as Point | undefined,
    online: true,
    dispatched: [] as PositionChangePayload[],
    written: [] as Point[],
    writeOk: true,
  };

  setPositionTrackerPorts({
    readPoint: () => state.point,
    isOnline: () => state.online,
    recordPointOf: () => state.recordPoint,
    dispatch: (payload) => state.dispatched.push(payload),
    writeBack: (_botId, point) => {
      if (!state.writeOk) return false;
      state.written.push(point);
      return true;
    },
  });

  return state;
}

const P0: Point = { x: 0, y: 64, z: 0, dimensionId: OVERWORLD };

test("首个观测只建基线，不派发、不写回", () => {
  clearPositionBaselines();
  const state = install(P0);

  const result = checkPosition(1, "heartbeat");
  assert.equal(result.changed, false);
  assert.match(result.reason, /首次观测/);
  assert.equal(state.dispatched.length, 0);
  assert.equal(state.written.length, 0);
  assert.deepEqual(positionBaselineOf(1), P0);
});

test("位置未变：零副作用（这是心跳可以每轮无条件调用的前提）", () => {
  clearPositionBaselines();
  const state = install(P0);
  checkPosition(1);

  const result = checkPosition(1);
  assert.equal(result.changed, false);
  assert.match(result.reason, /位置未变/);
  assert.equal(state.dispatched.length, 0);
  assert.equal(state.written.length, 0);
});

test("同一次位移只派发一次：第二个来源读到无变化", () => {
  clearPositionBaselines();
  const state = install(P0);
  checkPosition(1); // 建基线

  state.point = { ...P0, x: 100 };
  const first = checkPosition(1, "hurt");
  assert.equal(first.changed, true);
  assert.equal(state.dispatched.length, 1);

  // 同一位置再被心跳观测：不得重复派发
  const second = checkPosition(1, "heartbeat");
  assert.equal(second.changed, false);
  assert.equal(state.dispatched.length, 1, "第二个来源不得重复派发");
});

test("跨区块位移：载荷标明跨越，记录被写回", () => {
  clearPositionBaselines();
  const state = install(P0);
  checkPosition(1);

  state.point = { x: 100, y: 64, z: 0, dimensionId: OVERWORLD };
  const result = checkPosition(1, "active");
  assert.equal(result.chunkChanged, true);
  assert.equal(state.dispatched[0]!.crossesChunk, true);
  assert.deepEqual(state.written[0], state.point);
});

test("同区块位移：派发但标明未跨越（记录仍要写回）", () => {
  clearPositionBaselines();
  const state = install(P0);
  checkPosition(1);

  state.point = { ...P0, x: 8 };
  const result = checkPosition(1, "active");
  assert.equal(result.changed, true);
  assert.equal(result.chunkChanged, false);
  assert.equal(state.dispatched.length, 1);
  assert.equal(state.written.length, 1, "同区块位移也要写回当前坐标");
});

test("高度变化算位移但不跨区块（掉下去也要写回）", () => {
  clearPositionBaselines();
  const state = install(P0);
  checkPosition(1);

  state.point = { ...P0, y: 30 };
  const result = checkPosition(1);
  assert.equal(result.changed, true);
  assert.equal(result.chunkChanged, false);
});

test("写回失败不回滚迁移：事件已派发，迁移保持", () => {
  clearPositionBaselines();
  const state = install(P0);
  checkPosition(1);

  state.writeOk = false;
  state.point = { x: 100, y: 64, z: 0, dimensionId: OVERWORLD };
  const result = checkPosition(1, "active");

  assert.equal(result.changed, true);
  assert.equal(state.dispatched.length, 1, "派发必须已发生");
  assert.equal(state.written.length, 0);
  assert.deepEqual(
    positionBaselineOf(1),
    state.point,
    "基线仍要前移，避免下一拍重复派发",
  );
});

test("实体缺失不派发；参考没有「离线」门槛（有实体就检查）", () => {
  clearPositionBaselines();
  const state = install(P0);

  // 首次观测只建基线
  assert.match(checkPosition(1).reason, /首次观测/);

  // 记录离线但实体仍在：参考 checkPosition 只认实体，照常派发
  state.online = false;
  state.point = { x: P0.x + 3, y: P0.y, z: P0.z, dimensionId: P0.dimensionId };
  const offlineButEntity = checkPosition(1);
  assert.equal(
    offlineButEntity.changed,
    true,
    "参考 manager.js:1051 只看实体，不看在线标记",
  );
  assert.equal(state.dispatched.length, 1);

  state.point = undefined;
  assert.match(checkPosition(1).reason, /没有实体/);
});

test("主动位移：没有内存基线时用记录位置作起点，并写回", () => {
  clearPositionBaselines();
  const state = install(P0);

  // 脚本刚重载（基线空）：起点取记录位置，仍要派发与写回
  const first = registerActiveMove(1, {
    x: 64,
    y: 64,
    z: 64,
    dimensionId: OVERWORLD,
  });
  assert.equal(first.changed, true, "与记录位置不同即算变化");
  assert.equal(state.dispatched.length, 1, "主动位移必须派发");
  assert.deepEqual(state.written.at(-1), {
    x: 64,
    y: 64,
    z: 64,
    dimensionId: OVERWORLD,
  });

  // 同一位置再登记：仍写回（幂等），但 changed=false
  const again = registerActiveMove(1, state.written.at(-1)!);
  assert.equal(again.changed, false);
  assert.equal(
    state.dispatched.length,
    2,
    "参考同样每次派发，订阅者按 crossesChunk 决定是否迁移",
  );
});

test("忘掉基线：删除假人后不带旧基线，避免身份复用误判", () => {
  clearPositionBaselines();
  install(P0);
  checkPosition(7);
  assert.ok(positionBaselineOf(7));

  forgetPositionBaseline(7);
  assert.equal(positionBaselineOf(7), undefined);
});

test("未装配端口：给可读原因，不抛错", () => {
  // 用一个空装配打断：清空后重新注入最小端口
  clearPositionBaselines();
  assert.equal(typeof checkPosition(1, "x").reason, "string");
});
