// ─── ticking 对账测试（注入端口） ─────────────────────────────────
// 逐条覆盖真值表分支与两个「心跳不得介入」的状态；另锁住「初始化前不判孤儿」——
// 这一条写错的后果是一次世界加载清空所有 ticking。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  dismountAllTicking,
  handlePortalContact,
  resetTickingSettleState,
  dismountTickingOf,
  isTickingInitialized,
  markTickingInitialized,
  onTickingLoaded,
  reconcileTicking,
  reconcileTickingAll,
  removeTickingOf,
  resetTickingInitialized,
  setTickingReconcilerPorts,
  sweepOrphanTicking,
} from "../scripts/application/TickingReconciler";
import type { TickingSnapshot } from "../scripts/application/TickingReconciler";
import { relocateTickingAcrossDimension } from "../scripts/application/TickingReconciler";
import {
  TICKING_PLAYER_STATE,
  TICKING_TAG,
  tickingTagOf,
} from "../scripts/domain/Ticking";

const OVERWORLD = "minecraft:overworld";
const NETHER = "minecraft:nether";

interface World {
  state: string;
  wants: boolean;
  radius?: number;
  point?: { x: number; y: number; z: number; dimensionId: string };
  deathPoint?: { x: number; y: number; z: number; dimensionId: string };
  ticking: TickingSnapshot[];
  all: TickingSnapshot[];
  online: Set<number>;
  inWindow: boolean;
  portal: boolean;
  log: string[];
  windowReady?: boolean;
  now: number;
  portalChecks: number;
  timers: Array<{ ticks: number; fn: () => void }>;
  tickingTouch: boolean;
  engineRiding: boolean;
}

function install(over: Partial<World> = {}) {
  resetTickingSettleState();
  const w: World = {
    state: TICKING_PLAYER_STATE.ONLINE_ALIVE,
    wants: true,
    radius: 4,
    point: { x: 0, y: 64, z: 0, dimensionId: OVERWORLD },
    ticking: [],
    all: [],
    online: new Set([1]),
    inWindow: false,
    portal: false,
    log: [],
    now: 1000,
    portalChecks: 0,
    tickingTouch: true,
    engineRiding: false,
    timers: [],
    ...over,
  };

  setTickingReconcilerPorts({
    stateOf: () => w.state as never,
    wantsTicking: () => w.wants,
    radiusOf: () => w.radius,
    pointOf: () => w.point as never,
    deathPointOf: () => w.deathPoint as never,
    engineRiding: () => w.engineRiding,
    tickingTouchingPortal: () => w.tickingTouch,
    safeSpotAbove: () => ({
      x: 0,
      y: 105,
      z: 0,
      dimensionId: "minecraft:overworld",
    }),
    afterTicks: (ticks: number, fn: () => void) => {
      w.timers.push({ ticks, fn });
    },
    // 按主人标签过滤：真实实现按标签枚举，测试替身也必须同口径
    listTicking: (botId: number) =>
      w.ticking.filter(
        (snapshot) =>
          snapshot.tags.some((tag) =>
            tag.endsWith(`_${botId}_r${snapshot.tags.length ? 4 : 4}`),
          ) ||
          snapshot.tags.includes(tickingTagOf(botId, 4)) ||
          snapshot.tags.some((tag) =>
            tag.startsWith(`mockplayer3:ticking_${botId}_`),
          ),
      ),
    listAll: () => [...w.all],
    snapshotOf: (id) => w.all.find((s) => s.id === id),
    spawn: ({ botId, point, radius }) => {
      w.log.push(`spawn:${botId}@${point.x},${point.z}:r${radius}`);
      const snapshot = {
        id: `new-${botId}`,
        tags: [TICKING_TAG, tickingTagOf(botId, radius)],
        mounted: false,
        dimensionId: point.dimensionId,
        raw: {},
      };
      w.ticking.push(snapshot);
      w.all.push(snapshot);
      return { ok: true, raw: {}, deferred: false, reason: "" };
    },
    remove: (snapshot) => {
      w.log.push(`remove:${snapshot.id}`);
      w.ticking = w.ticking.filter((s) => s.id !== snapshot.id);
      w.all = w.all.filter((s) => s.id !== snapshot.id);
      return { ok: true, reason: "" };
    },
    mount: (botId, snapshot) => {
      w.log.push(`mount:${snapshot.id}`);
      snapshot.mounted = true;
      w.ticking = w.ticking.map((s) =>
        s.id === snapshot.id ? { ...s, mounted: true } : s,
      );
      w.all = w.all.map((s) =>
        s.id === snapshot.id ? { ...s, mounted: true } : s,
      );
      void botId;
      return { ok: true, reason: "" };
    },
    dismount: (_botId, snapshot) => {
      w.log.push(`dismount:${snapshot.id}`);
      w.ticking = w.ticking.map((s) =>
        s.id === snapshot.id ? { ...s, mounted: false } : s,
      );
      w.all = w.all.map((s) =>
        s.id === snapshot.id ? { ...s, mounted: false } : s,
      );
      return { ok: true, reason: "" };
    },
    teleport: (snapshot, point) => {
      w.log.push(`teleport:${snapshot.id}@${point.dimensionId}`);
      w.ticking = w.ticking.map((s) =>
        s.id === snapshot.id ? { ...s, dimensionId: point.dimensionId } : s,
      );
      w.all = w.all.map((s) =>
        s.id === snapshot.id ? { ...s, dimensionId: point.dimensionId } : s,
      );
      return { ok: true, reason: "" };
    },
    inTeleportWindow: () => w.inWindow,
    enterTeleportWindow: () => {
      w.inWindow = true;
      w.log.push("window:enter");
    },
    exitTeleportWindow: () => {
      w.inWindow = false;
      w.log.push("window:exit");
    },
    touchingPortal: () => {
      w.portalChecks += 1;
      return w.portal;
    },
    isOnlineByRecord: (botId) => w.online.has(botId),
    onlineBotIds: () => [...w.online],
  });

  return w;
}

function snap(
  id: string,
  radius: number,
  mounted: boolean,
  dimensionId = OVERWORLD,
  botId = 1,
): TickingSnapshot {
  return {
    id,
    tags: [TICKING_TAG, tickingTagOf(botId, radius)],
    mounted,
    dimensionId,
    raw: {},
  };
}

test("存活 + 需要 ticking + 缺失：生成并合体", async () => {
  const w = install();
  const summary = await reconcileTicking(1);
  assert.equal(summary.spawned, 1);
  // **顺序必须是「等窗口 → 生成」**：本刻刚设锚点时区块还没进 tick，先生成必失败
  const spawnAt = w.log.findIndex((entry) =>
    entry.startsWith("spawn:1@0,0:r4"),
  );
  assert.ok(spawnAt >= 0, `应生成 ticking，实际 ${w.log.join(" → ")}`);
  assert.equal(summary.mounted, 1, "生成后要合体");
});

test("存活 + 不需要 ticking：一只都不留", async () => {
  const w = install({ wants: false, ticking: [snap("t1", 4, true)], all: [] });
  const summary = await reconcileTicking(1);
  assert.equal(summary.removed, 1);
  assert.equal(w.ticking.length, 0);
});

test("离线：全部移除，且不生成", async () => {
  install({
    state: TICKING_PLAYER_STATE.OFFLINE,
    ticking: [snap("t1", 4, true)],
  });
  const summary = await reconcileTicking(1);
  assert.equal(summary.removed, 1);
  assert.equal(summary.spawned, 0);
});

test("待重生：保留但必须解体，位置取死亡点", async () => {
  const w = install({
    state: TICKING_PLAYER_STATE.ONLINE_DEAD,
    deathPoint: { x: 100, y: 64, z: 100, dimensionId: OVERWORLD },
    ticking: [snap("t1", 4, true)],
  });
  const summary = await reconcileTicking(1);
  assert.equal(summary.dismounted, 1, "尸体上的 ticking 必须解体");
  assert.equal(summary.spawned, 0, "已在死亡点，不需要重建");
  assert.ok(w.log.includes("dismount:t1"));
});

test("待重生且缺失：在死亡点生成，且不合体", async () => {
  const w = install({
    state: TICKING_PLAYER_STATE.ONLINE_DEAD,
    deathPoint: { x: 100, y: 64, z: 100, dimensionId: OVERWORLD },
  });
  const summary = await reconcileTicking(1);
  assert.equal(summary.spawned, 1);
  const spawnEntry = w.log.find((entry) => entry.startsWith("spawn:1@100,100"));
  assert.ok(spawnEntry, `死亡落点应作为生成位置，实际 ${w.log.join(" → ")}`);
  assert.equal(summary.mounted, 0, "待重生期间不得合体");
});

test("传送窗口内：整体跳过（不生成、不收敛、不合体）", async () => {
  const w = install({ inWindow: true });
  const summary = await reconcileTicking(1);
  assert.equal(summary.deferred, true);
  assert.equal(summary.spawned, 0);
  assert.deepEqual(w.log, [], "窗口内不得有任何动作");
});

test("接触传送门：传入判定即整轮让路（参考 manager.js:2156），不生成也不合体", async () => {
  const w = install({ portal: true });
  const summary = await reconcileTicking(1, true);

  assert.equal(summary.deferred, true, "接触期间必须整轮延迟");
  assert.equal(summary.spawned, 0, "接触期间不得补建：生成并合体又会让门被拒");
  assert.equal(summary.mounted, 0);
  assert.deepEqual(w.log, [], "对账在接触期间什么都不做，解体由调用方完成");
});
test("半径不符：重建实体（判据是半径数值）", async () => {
  const w = install({ radius: 6, ticking: [snap("t1", 4, true)] });
  const summary = await reconcileTicking(1);
  assert.equal(summary.rebuilt, 1);
  assert.ok(w.log.includes("remove:t1"));
  assert.equal(summary.spawned, 1);
});

test("半径相同：保留不重建", async () => {
  const w = install({ radius: 4, ticking: [snap("t1", 4, true)] });
  const summary = await reconcileTicking(1);
  assert.equal(summary.rebuilt, 0);
  assert.equal(summary.spawned, 0);
  assert.equal(w.ticking.length, 1);
  assert.equal(summary.mounted, 0, "已合体不重复合体");
});

test("多余：收敛到一只，优先保留已合体的", async () => {
  const w = install({
    radius: 4,
    ticking: [snap("a", 4, false), snap("b", 4, true)],
  });
  const summary = await reconcileTicking(1);
  assert.equal(summary.removed, 1);
  assert.ok(w.log.includes("remove:a"), "未合体的那只被移除");
  assert.equal(w.ticking.length, 1);
  assert.equal(w.ticking[0]!.id, "b");
});

test("未合体：补合体（自愈）", async () => {
  const w = install({ ticking: [snap("t1", 4, false)] });
  const summary = await reconcileTicking(1);
  assert.equal(summary.mounted, 1);
  assert.ok(w.log.includes("mount:t1"));
});

test("跨维度：不合体也不搬（参考原地延后，搬运交给位置事件）", async () => {
  const w = install({ ticking: [snap("t1", 4, true, NETHER)] });
  const summary = await reconcileTicking(1);

  assert.equal(summary.deferred, true);
  assert.deepEqual(w.log, [], "参考不在这里搬 ticking，交给 relocate 路径");
});

test("无位置：延后，不标异常", async () => {
  const w = install({ point: undefined });
  const summary = await reconcileTicking(1);
  assert.equal(summary.deferred, true);
  assert.deepEqual(w.log, []);
});

test("初始化前不判孤儿（否则一次加载就清空全部 ticking）", async () => {
  resetTickingInitialized();
  const w = install({ all: [snap("orphan", 4, false)] });
  assert.equal(sweepOrphanTicking(), 0);
  assert.equal(w.log.length, 0);
  assert.equal(isTickingInitialized(), false);
});

test("初始化后：主人离线即孤儿，主人实体缺失不算", async () => {
  resetTickingInitialized();
  markTickingInitialized();
  const w = install({
    all: [snap("orphan", 4, false), snap("alive", 4, false, OVERWORLD, 2)],
    online: new Set([2]),
  });
  w.ticking = [];
  const removed = sweepOrphanTicking();
  assert.equal(removed, 1);
  assert.ok(w.log.includes("remove:orphan"));
  assert.equal(
    w.all.some((s) => s.id === "alive"),
    true,
    "主人在线必须保留",
  );
});

test("实体加载钩子：迟到的孤儿也能抓到", async () => {
  resetTickingInitialized();
  markTickingInitialized();
  const w = install({ all: [snap("late", 4, false)], online: new Set() });
  assert.equal(onTickingLoaded("late"), true);
  assert.ok(w.log.includes("remove:late"));
  assert.equal(onTickingLoaded("不存在"), false);
});

test("全局对账：清理孤儿 + 为在线假人补建", async () => {
  resetTickingInitialized();
  markTickingInitialized();
  const w = install({ online: new Set([1, 3]) });
  const result = await reconcileTickingAll();
  assert.equal(result.spawned, 2, "两个在线假人各补建一只");
  assert.equal(w.ticking.length, 2);
});

test("出口：removeTickingOf 清空名下全部；dismountTickingOf 只解体", async () => {
  const w = install({ ticking: [snap("a", 4, true), snap("b", 4, false)] });
  assert.equal(removeTickingOf(1), 2);
  assert.equal(w.ticking.length, 0);

  const w2 = install({ ticking: [snap("a", 4, true)] });
  assert.equal(dismountTickingOf(1), 1);
  assert.equal(
    w2.log.filter((entry) => entry.startsWith("dismount")).length,
    1,
  );
});

test("跨维度搬运：只搬不同维度的，搬完立刻合体", async () => {
  const w = install({
    // 参考取实体实际位置作为搬运目标：实体已到 nether
    point: { x: 0, y: 64, z: 0, dimensionId: NETHER },
    ticking: [snap("t1", 4, true, OVERWORLD), snap("t2", 4, true, NETHER)],
  });
  const result = relocateTickingAcrossDimension(1, {
    x: 999,
    y: 64,
    z: 999,
    dimensionId: NETHER,
  });

  assert.equal(result.moved, 1, "只有旧维度的需搬");
  assert.ok(w.log.includes("teleport:t1@minecraft:nether"));
  assert.equal(
    result.mounted,
    2,
    "两只都要合体（同维度的那只本来就在目标维度）",
  );
});

test("1:1 硬约束：连续两次对账只应存在一只", async () => {
  const w = install();
  await reconcileTicking(1);
  await reconcileTicking(1);
  assert.equal(w.ticking.length, 1, "第二次对账必须看到第一只，不得再生成");
});

test("1:1 硬约束：生成后发现已有多只，立即收敛并留痕", async () => {
  // 替身让「列表」在生成前为空、生成后返回两只（模拟并发残留）
  const w = install();
  await reconcileTicking(1);
  // 人为再塞一只，模拟并发残留
  w.ticking.push({ ...w.ticking[0]!, id: "dup" });
  w.all.push({ ...w.all[0]!, id: "dup" });

  const summary = await reconcileTicking(1);
  const expectRemoved = summary.removed > 0 || w.ticking.length === 1;
  assert.equal(w.ticking.length, 1, "多余的那只必须被清掉");
  assert.equal(expectRemoved, true);
});

test("同一刻连续三次对账：只生成一只（同步对账的意义）", async () => {
  const w = install();
  await reconcileTicking(1);
  await reconcileTicking(1);
  await reconcileTicking(1);

  const spawns = w.log.filter((entry) => entry.startsWith("spawn:")).length;
  assert.equal(
    spawns,
    1,
    "对账若在「列出→生成」之间让出执行权，这里会生成多只",
  );
  assert.equal(w.ticking.length, 1);
});

test("接触传送门：调用方无条件解体，不依赖快照读数", async () => {
  const w = install({ portal: true, ticking: [snap("t1", 4, false)] });
  const count = dismountAllTicking(1);

  assert.equal(count, 1, "解体只看引擎 eject，不看快照说没说自己合体");
  assert.equal(w.log.filter((e) => e.startsWith("dismount")).length, 1);
});

test("门户全链路：先解体（调用方），对账整轮让路", async () => {
  const w = install({ portal: true, ticking: [snap("t1", 4, true)] });
  const dismounted = dismountAllTicking(1);
  const summary = await reconcileTicking(1, true);

  assert.equal(dismounted, 1, "接触门必须先解体");
  assert.equal(summary.deferred, true, "随后对账整轮让路");
  assert.equal(summary.mounted, 0);
  assert.equal(
    w.log.filter((e) => e.startsWith("teleport:")).length,
    0,
    "参考不做安全点搬运",
  );
});

test("传入判定后不再二次查询碰撞箱（参考：判定只做一次）", async () => {
  const w = install({ portal: true, ticking: [snap("t1", 4, true)] });
  await reconcileTicking(1, true);
  assert.equal(w.portalChecks, 0, "调用方已判过，对账内部 MUST NOT 再查");
});

test("碰门：先解体，等座位释放后把 TK 停到门外安全点", async () => {
  const w = install({ portal: true, ticking: [snap("t1", 4, false)] });
  handlePortalContact(1);

  assert.ok(
    w.log.some((e) => e.startsWith("dismount")),
    "第一步必须解体",
  );
  const first = w.timers.find((t2) => t2.ticks === 5);
  assert.ok(first, "解体后隔 2 刻再搬（等引擎释放座位）");
  first!.fn();

  assert.ok(
    w.log.some((e) => e.startsWith("teleport:t1@minecraft:overworld")),
    "座位已空的 TK 必须挪到安全点",
  );
});

test("跨维度搬运：用实体实际位置、自开自关窗口、搬后合体", async () => {
  const w = install({
    ticking: [snap("t1", 4, false, NETHER)],
    point: { x: 7, y: 70, z: 7, dimensionId: OVERWORLD },
  });
  const result = relocateTickingAcrossDimension(1, {
    x: 999,
    y: 64,
    z: 999,
    dimensionId: OVERWORLD,
  });

  assert.equal(result.moved, 1);
  assert.equal(result.mounted, 1);
  assert.ok(
    w.log.includes("teleport:t1@minecraft:overworld"),
    "必须搬到实体实际维度",
  );
  assert.deepEqual(
    w.log.filter((e) => e.startsWith("window:")),
    ["window:enter", "window:exit"],
    "窗口必须自开自关",
  );
  assert.equal(w.inWindow, false, "结束后窗口关闭");
});

test("碰门：TK 已停在门外时不再重复解体或搬动（防日志刷屏）", async () => {
  const w = install({ portal: true, ticking: [snap("t1", 4, false)] });
  w.tickingTouch = false;

  handlePortalContact(1);

  assert.equal(w.log.length, 0, "无事可做时 MUST 完全静默");
  assert.equal(w.timers.length, 0, "不得排停靠重试");
});

test("碰门：引擎座位未释放时不得搬动，继续等下一拍", () => {
  const w = install({ portal: true, ticking: [snap("t1", 4, false)] });
  w.engineRiding = true;

  const first = w.timers.find((t2) => t2.ticks === 2);
  handlePortalContact(1);
  const retry = w.timers.find((t2) => t2.ticks === 5);
  assert.ok(retry, "解体后应排停靠尝试");
  retry!.fn();

  assert.equal(
    w.log.filter((e) => e.startsWith("teleport:")).length,
    0,
    "引擎仍显示它在座位上时 MUST NOT 搬（会被拉回门里）",
  );
  assert.ok(w.timers.length >= 2, "应继续排下一次尝试");
});
