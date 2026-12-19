// ─── 启动对账与关闭清理的行为测试 ─────────────────────────────────
// 这两个动作原来写在 main.ts 里，只能靠读源码确认接线——复审正是这样漏掉了
// 「reconcileTickingAll 从未被调用」。抽成端口函数后，顺序与失败隔离可以在 Node 侧断言。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  runBootReconcile,
  runShutdownCleanup,
} from "../scripts/application/BootLifecycle";

test("启动对账：顺序固定为「记录 → ticking → 放行清理」", () => {
  const order: string[] = [];
  runBootReconcile({
    reconcileRecords: () => {
      order.push("records");
      return 3;
    },
    reconcileTicking: () => {
      order.push("ticking");
      return { removed: 2, spawned: 1, deferred: 0 };
    },
    markInitialized: () => order.push("mark"),
  });

  assert.deepEqual(
    order,
    ["records", "ticking", "mark"],
    "顺序反了会在注册表未就绪时判孤儿",
  );
});

test("启动对账：ticking 抛错仍要放行清理（否则孤儿永不清理）", () => {
  const order: string[] = [];
  const result = runBootReconcile({
    reconcileRecords: () => {
      order.push("records");
      return 1;
    },
    reconcileTicking: () => {
      throw new Error("引擎未就绪");
    },
    markInitialized: () => order.push("mark"),
  });

  assert.deepEqual(order, ["records", "mark"], "失败也不能挡住闸门");
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0]!, /ticking 对账失败/);
});

test("启动对账：记录阶段抛错不阻断 ticking 与放行", () => {
  const order: string[] = [];
  const result = runBootReconcile({
    reconcileRecords: () => {
      throw new Error("DP 读取失败");
    },
    reconcileTicking: () => {
      order.push("ticking");
      return { removed: 0, spawned: 0, deferred: 1 };
    },
    markInitialized: () => order.push("mark"),
  });

  assert.deepEqual(order, ["ticking", "mark"]);
  assert.equal(result.tickingDeferred, 1);
  assert.match(result.failures[0]!, /记录对账失败/);
});

test("启动对账：常加载对账是可选阶段，抛错只记失败", () => {
  const result = runBootReconcile({
    reconcileRecords: () => 0,
    reconcileTicking: () => ({ removed: 0, spawned: 0, deferred: 0 }),
    markInitialized: () => undefined,
    reconcileChunkLoad: () => {
      throw new Error("管理器不可用");
    },
  });

  assert.match(result.failures.join("\n"), /常加载对账失败/);
});

test("启动对账：汇总行写明三个计数", () => {
  const logs: string[] = [];
  runBootReconcile({
    reconcileRecords: () => 0,
    reconcileTicking: () => ({ removed: 4, spawned: 2, deferred: 1 }),
    markInitialized: () => undefined,
    log: (line) => logs.push(line),
  });

  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /清理孤儿 4/);
  assert.match(logs[0]!, /补建 2/);
  assert.match(logs[0]!, /延后 1/);
});

test("关闭清理：移除 ticking → 撤销队列 → 删区", () => {
  const order: string[] = [];
  const result = runShutdownCleanup({
    listTicking: () => [{ id: "a" }, { id: "b" }],
    removeTicking: () => {
      order.push("removeTicking");
      return { ok: true, reason: "" };
    },
    clearQueue: () => order.push("clearQueue"),
    listAreas: () => ["mp_tc_1", "mp_tc_2"],
    removeArea: () => {
      order.push("removeArea");
      return { ok: true, reason: "" };
    },
  });

  assert.deepEqual(result, {
    tickingAttempted: 2,
    tickingRemoved: 2,
    areasAttempted: 2,
    areasRemoved: 2,
    failures: [],
  });
  assert.deepEqual(
    [...new Set(order)],
    ["removeTicking", "clearQueue", "removeArea"],
    "三块顺序固定",
  );
});

test("关闭清理：枚举 ticking 抛错不拦住删区", () => {
  const removedAreas: string[] = [];
  const result = runShutdownCleanup({
    listTicking: () => {
      throw new Error("实体枚举受限");
    },
    removeTicking: () => ({ ok: true, reason: "" }),
    clearQueue: () => undefined,
    listAreas: () => ["mp_tc_9"],
    removeArea: (id) => {
      removedAreas.push(id);
      return { ok: true, reason: "" };
    },
  });

  assert.deepEqual(removedAreas, ["mp_tc_9"], "ticking 失败不得跳过去区清理");
  assert.match(result.failures.join("\n"), /枚举 ticking 失败/);
});

test("关闭清理：单只移除失败只记原因，且不谎报已清理", () => {
  const warns: string[] = [];
  const result = runShutdownCleanup({
    listTicking: () => [{ id: "a" }, { id: "b" }],
    removeTicking: (entity) =>
      (entity as { id: string }).id === "a"
        ? { ok: true, reason: "" }
        : { ok: false, reason: "引擎拒绝" },
    clearQueue: () => undefined,
    listAreas: () => [],
    removeArea: () => ({ ok: true, reason: "" }),
    warn: (line) => warns.push(line),
  });

  assert.equal(result.tickingRemoved, 1);
  assert.equal(result.failures.length, 1);
  assert.match(warns[0]!, /未完成/);
  assert.match(warns[0]!, /下次加载的孤儿清理/);
});

test("关闭清理：空世界零动作零失败", () => {
  const result = runShutdownCleanup({
    listTicking: () => [],
    removeTicking: () => ({ ok: true, reason: "" }),
    clearQueue: () => undefined,
    listAreas: () => [],
    removeArea: () => ({ ok: true, reason: "" }),
  });
  assert.deepEqual(result, {
    tickingAttempted: 0,
    tickingRemoved: 0,
    areasAttempted: 0,
    areasRemoved: 0,
    failures: [],
  });
});
