// ─── 位移唯一入口：行为与「不漏事件」 ──────────────────────────────
// 覆盖的是结构约束而不是某个命令：任何位移都必须同时完成「三步传送」与「位置事件」。
// 漏一处的后果是加载点停在旧位置，而那在游戏里表现为「假人到了新地方却不加载」。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  moveBot,
  recordObservedMove,
  setMovementPorts,
} from "../scripts/application/Movement";

const OVERWORLD = "minecraft:overworld";
const FROM = { x: 0, y: 64, z: 0, dimensionId: OVERWORLD };

function install(over: { online?: boolean; teleportOk?: boolean; deferred?: boolean } = {}) {
  const events: Array<{ botId: number; point: unknown }> = [];
  const calls: string[] = [];

  setMovementPorts({
    poseOf: () => (over.online === false ? undefined : (FROM as never)),
    teleportWithTicking: (_botId, _from, to) => {
      calls.push(`teleport:${to.dimensionId}`);
      if (over.teleportOk === false) return { ok: false, deferred: false, reason: "引擎拒绝" };
      if (over.deferred === true) return { ok: true, deferred: true, reason: "" };
      return { ok: true, deferred: false, reason: "" };
    },
    emitMove: (botId, point) => events.push({ botId, point }),
  });

  return { events, calls };
}

test("成功位移：传送一次、位置事件一次", () => {
  const w = install();
  const result = moveBot(7, { x: 100, y: 64, z: 100, dimensionId: OVERWORLD });

  assert.equal(result.ok, true);
  assert.equal(result.deferred, undefined);
  assert.deepEqual(w.calls, [`teleport:${OVERWORLD}`]);
  assert.equal(w.events.length, 1, "位移必须派发事件，否则加载点不会刷新");
  assert.equal(w.events[0]!.botId, 7);
});

test("推迟路径：不在此处派发事件（完成回执负责）", () => {
  const w = install({ deferred: true });
  const result = moveBot(8, { x: 100, y: 64, z: 100, dimensionId: OVERWORLD });

  assert.equal(result.ok, true);
  assert.equal(result.deferred, true);
  assert.match(result.notice!, /推迟/);
  assert.equal(w.events.length, 0, "推迟路径若也派发，同一次位移会被记两次、迁移跑两遍");
});

test("传送失败：不派发事件（避免登记一个实体没到的位置）", () => {
  const w = install({ teleportOk: false });
  const result = moveBot(9, { x: 1, y: 64, z: 1, dimensionId: OVERWORLD });

  assert.equal(result.ok, false);
  assert.match(result.reason, /引擎拒绝/);
  assert.equal(w.events.length, 0);
});

test("离线：拒绝并给可读原因", () => {
  const w = install({ online: false });
  const result = moveBot(10, { x: 1, y: 64, z: 1, dimensionId: OVERWORLD });

  assert.equal(result.ok, false);
  assert.match(result.reason, /不在线/);
  assert.equal(w.calls.length, 0);
});

test("已知位移登记：下线捕获、死亡落点、推迟回执共用同一出口", () => {
  const w = install();
  recordObservedMove(11, { x: 5, y: 64, z: 5, dimensionId: OVERWORLD });
  assert.equal(w.events.length, 1);
  assert.equal(w.events[0]!.botId, 11);
});
