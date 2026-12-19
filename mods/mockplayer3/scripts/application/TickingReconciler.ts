// ─── ticking 对账（application 编排） ─────────────────────────────
// 心跳、生命周期出口、传送封装三处都需要回答「这个假人现在该不该有 ticking、该不该合体、
// 在哪」。**判定只有一个来源**（domain/Ticking 的 `tickingPlanOf`），本层只负责把计划落成
// 引擎动作，并在两个「不得介入」的状态里整体让路。
//
// 两个必须整体跳过的状态（不是只约束「不合体」）：
// - **传送窗口内**：只约束不合体会放过生成分支，于是重建的 ticking 重新占座，传送再次失败；
// - **碰撞箱接触传送门**：一样会形成「解体 → 对账看到未合体 → 立即合回 → 下一轮再解体」的循环。
//
// 孤儿清理只在初始化完成之后执行：初始化会先读记录、再修正在线标记，在此之前注册表可能为空，
// 按「主人不在注册表」判定会把全部 ticking 删光——一次世界加载就能清空所有 ticking。
//
// 对应规格：mockplayer3-ticking-entity、mockplayer3-ticking-body。

import {
  convergeTicking,
  orphanCheckOf,
  radiusConsistencyOf,
  tickingPlanOf,
  TICKING_LOCATION,
} from "../domain/Ticking";
import type { Point } from "../domain/Location";
import { exitTeleportWindow } from "./TeleportWindow";
import type { TickingPlayerState } from "../domain/Ticking";

/** 一只 ticking 的观测快照 */
export interface TickingSnapshot {
  id: string;
  tags: readonly string[];
  mounted: boolean;
  dimensionId: string;
  /** 引擎实体（由端口原样带回，本层不解释） */
  raw: unknown;
}

/** 对账结果计数 */
export interface ReconcileSummary {
  spawned: number;
  removed: number;
  rebuilt: number;
  mounted: number;
  dismounted: number;
  deferred: boolean;
  /** 本次是否判定「碰撞箱接触传送门」（心跳可见性日志用） */
  touchingPortal: boolean;
}

/** 端口 */
export interface TickingReconcilerPorts {
  /** 假人状态（已在装配期把 LifecycleState 映射成 ticking 四态） */
  stateOf(botId: number): TickingPlayerState;
  /** 档位是否需要 ticking 层 */
  wantsTicking(botId: number): boolean;
  /** 档位要求的半径（非 ticking 档返回 undefined） */
  radiusOf(botId: number): number | undefined;
  /** 实体实际位置 */
  pointOf(botId: number): Point | undefined;
  /** 死亡点（从未死亡返回 undefined） */
  deathPointOf(botId: number): Point | undefined;
  /** 某假人名下的 ticking 快照 */
  listTicking(botId: number): TickingSnapshot[];
  /** 全世界 ticking 快照（跨维度） */
  listAll(): TickingSnapshot[];
  /** 按 id 取快照（实体加载钩子、搬运后重取用） */
  snapshotOf(entityId: string): TickingSnapshot | undefined;
  /** 生成（含未加载区块延后语义） */
  spawn(input: { botId: number; point: Point; radius: number }): {
    ok: boolean;
    raw?: unknown;
    deferred: boolean;
    reason: string;
  };
  remove(snapshot: TickingSnapshot): { ok: boolean; reason: string };
  mount(
    botId: number,
    snapshot: TickingSnapshot,
  ): { ok: boolean; reason: string };
  dismount(
    botId: number,
    snapshot: TickingSnapshot,
  ): { ok: boolean; reason: string };
  /** 是否处于传送窗口 */
  inTeleportWindow(botId: number): boolean;
  /** 开/关传送窗口（跨维度搬运期间心跳不得插手；参考自开自关） */
  enterTeleportWindow(botId: number): void;
  exitTeleportWindow(botId: number): void;
  /** 把一只 ticking 传送到目标位置（跨维度搬运用） */
  teleport(
    snapshot: TickingSnapshot,
    point: Point,
  ): { ok: boolean; reason: string };
  /** 碰撞箱是否正接触传送门 */
  touchingPortal(botId: number): boolean;
  /** 引擎侧真值：该 ticking 是否仍坐在假人身上（getRiders 包含它）。
   *  `mounted` 读的是 riding 组件，座位释放异步时会提前变 false——搬动必须以这里为准 */
  engineRiding(botId: number, tickingId: string): boolean;
  /** 某只 ticking 自身的碰撞箱是否碰到门方块（停靠前判断，避免重复搬） */
  tickingTouchingPortal(snapshot: TickingSnapshot): boolean;
  /** 门外安全点：在假人正上方找「碰撞体积不碰门方块」的落点 */
  safeSpotAbove(point: Point): Point | undefined;
  /** N 刻后执行（等座位释放） */
  afterTicks(ticks: number, fn: () => void): void;
  /** 主人记录是否标记在线（孤儿判据只认这个） */
  isOnlineByRecord(botId: number): boolean;
  /** 全部在线假人身份（补建通道用） */
  onlineBotIds(): number[];
}

let ports: TickingReconcilerPorts | undefined;
let initialized = false;

/** 装配期注入（Composition 唯一调用点；测试注入替身） */
export function setTickingReconcilerPorts(next: TickingReconcilerPorts): void {
  ports = next;
}

/**
 * 标记初始化完成（记录读入 + 在线标记修正之后调用）。
 *
 * **孤儿清理的唯一闸门**：在此之前任何清理都可能把「本来就该存在」的 ticking 删光。
 */
export function markTickingInitialized(): void {
  initialized = true;
}

/** 初始化是否已完成（诊断/测试用） */
export function isTickingInitialized(): boolean {
  return initialized;
}

/** 清空座位安定窗口与失败计数（测试/重载收尾用） */
export function resetTickingSettleState(): void {
  // 参考实现没有座位安定窗口与失败计数；保留空函数供测试收尾调用
}

/** 复位（测试收尾用） */
export function resetTickingInitialized(): void {
  initialized = false;
}

/**
 * 对账一个假人的 ticking。
 *
 * @returns 本轮动作计数；`deferred` 表示本轮让路或等区块
 */
export function reconcileTicking(
  botId: number,
  touchingPortal = false,
): ReconcileSummary {
  const summary: ReconcileSummary = {
    spawned: 0,
    removed: 0,
    rebuilt: 0,
    mounted: 0,
    dismounted: 0,
    deferred: false,
    touchingPortal,
  };

  if (!ports) return { ...summary, deferred: true };

  // **参考原文（manager.js:2156）**：传送窗口内、或碰撞箱接触传送门 →
  // 「完全不碰 ticking，把所有权交给传送流程」。解体由调用方在进入前完成。
  if (ports.inTeleportWindow(botId) || touchingPortal) {
    return { ...summary, deferred: true };
  }

  const wantsTicking = ports.wantsTicking(botId);
  const radius = ports.radiusOf(botId);
  const plan = tickingPlanOf({
    state: ports.stateOf(botId),
    wantsTicking,
    inTeleportWindow: ports.inTeleportWindow(botId),
  });

  let existing = ports.listTicking(botId);

  // --- 不该存在：全部移除 ---
  if (!plan.shouldExist) {
    for (const snapshot of existing) {
      if (ports.remove(snapshot).ok) summary.removed += 1;
    }
    return summary;
  }

  // --- 多余：收敛到一只 ---
  if (existing.length > 1) {
    const decision = convergeTicking(
      existing.map((snapshot) => ({
        id: snapshot.id,
        tags: snapshot.tags,
        mounted: snapshot.mounted,
      })),
      radius ?? 0,
    );
    for (const snapshot of existing) {
      if (decision.remove.includes(snapshot.id) && ports.remove(snapshot).ok)
        summary.removed += 1;
    }
    existing = existing.filter((snapshot) => snapshot.id === decision.keep);
  }

  // --- 半径不符 = 层的替换，不是同层的参数调整 ---
  let current: TickingSnapshot | undefined = existing[0];
  if (current && wantsTicking) {
    const consistency = radiusConsistencyOf(current.tags, radius ?? 0);
    if (!consistency.consistent) {
      if (ports.remove(current).ok) {
        summary.rebuilt += 1;
        current = undefined;
      }
    }
  }

  // --- 缺失或刚被重建：生成（同步，不插 await） ---
  if (!current && wantsTicking && plan.location !== TICKING_LOCATION.NONE) {
    const point =
      plan.location === TICKING_LOCATION.DEATH_POINT
        ? ports.deathPointOf(botId)
        : ports.pointOf(botId);
    if (!point) return { ...summary, deferred: true };

    const spawned = ports.spawn({ botId, point, radius: radius ?? 0 });
    if (spawned.ok) {
      summary.spawned += 1;
      current = ports.listTicking(botId)[0];
    } else if (spawned.deferred) {
      return { ...summary, deferred: true };
    } else {
      console.warn(
        `[mockplayer3] 生成 ticking 失败 bot=${botId} r=${radius ?? 0}: ${spawned.reason}`,
      );
      return summary;
    }
  }

  if (!current) return summary;

  // **不同维度不合体也不移除**（manager.js:2267）：交给位置改变事件的搬运路径
  const point = ports.pointOf(botId);
  if (point && current.dimensionId !== point.dimensionId) {
    summary.deferred = true;
    return summary;
  }

  // --- 合体状态对账（manager.js:2274） ---
  const mountedNow = current.mounted;
  if (plan.shouldMount && !mountedNow) {
    const mounted = ports.mount(botId, current);
    if (mounted.ok) summary.mounted += 1;
    else
      console.warn(
        `[mockplayer3] 合体 ticking 失败 bot=${botId}：${mounted.reason}`,
      );
  } else if (!plan.shouldMount && mountedNow) {
    if (ports.dismount(botId, current).ok) summary.dismounted += 1;
  }

  return summary;
}

/**
 * 解体某假人名下全部 ticking（参考的 `dismountTickingOf`：接触传送门前调用，
 * 由心跳在进入对账之前完成；对账本身在接触期间整轮让路）。
 */
export function dismountAllTicking(botId: number): number {
  if (!ports) return 0;
  let count = 0;
  for (const snapshot of ports.listTicking(botId)) {
    if (ports.dismount(botId, snapshot).ok) count += 1;
  }
  return count;
}

export function reconcileTickingAll(): {
  removed: number;
  spawned: number;
  deferred: number;
} {
  const removed = sweepOrphanTicking();
  let spawned = 0;
  let deferred = 0;

  if (ports) {
    for (const botId of ports.onlineBotIds()) {
      try {
        const summary = reconcileTicking(botId);
        spawned += summary.spawned + summary.rebuilt;
        if (summary.deferred) deferred += 1;
      } catch (error) {
        console.warn(
          `[mockplayer3] 补建 ticking 失败 bot=${botId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  return { removed, spawned, deferred };
}

/**
 * 扫全世界 ticking 并清理孤儿。
 *
 * **初始化完成前一律不判孤儿**（域层 `orphanCheckOf` 的同一条约束在这里被强制）。
 */
export function sweepOrphanTicking(): number {
  if (!ports || !initialized) return 0;

  let removed = 0;
  for (const snapshot of ports.listAll()) {
    const verdict = orphanCheckOf({
      tags: snapshot.tags,
      initialized: true,
      isOnline: (botId) => ports!.isOnlineByRecord(botId),
    });
    if (!verdict.orphan) continue;
    if (ports.remove(snapshot).ok) {
      removed += 1;
      console.info(
        `[mockplayer3] 清理孤儿 ticking：${verdict.botId || "无主"}（${verdict.reason}）`,
      );
    }
  }
  return removed;
}

/**
 * 实体加载钩子：单只 ticking 进入世界时判定一次孤儿。
 *
 * `entityLoad` 只在实体**进入世界的那一刻**触发，错过就没有第二次机会；而一只残留 ticking
 * 自带加载能力，一旦漏过就会永久加载一片无主区块。
 */
export function onTickingLoaded(entityId: string): boolean {
  if (!ports || !initialized) return false;

  const snapshot = ports.snapshotOf(entityId);
  if (!snapshot) return false;

  const verdict = orphanCheckOf({
    tags: snapshot.tags,
    initialized: true,
    isOnline: (botId) => ports!.isOnlineByRecord(botId),
  });
  if (!verdict.orphan) return false;

  const removed = ports.remove(snapshot).ok;
  if (removed)
    console.info(
      `[mockplayer3] 清理迟到孤儿 ticking：${verdict.botId || "无主"}（${verdict.reason}）`,
    );
  return removed;
}

/**
 * 把一个假人名下的 ticking 搬到它当前所在维度并合体。
 *
 * **只处理跨维度**：同维度跨区块移动不需要搬——合体状态下 ticking 由座位派生位置，引擎自己会跟；
 * 搬反而是多余动作，还可能因座位状态报错。
 *
 * **`addRider` 要求同维度**：跨维度的两只实体不能合体，因此顺序固定为「先搬 ticking、再合体」；
 * 反过来合体必然失败，且失败后 ticking 留在旧维度加载一片无主区块。
 *
 * **失败不升级为异常**：搬不动时（区块未加载等）留给下一轮心跳对账，心跳的维度守卫会阻止它
 * 在错误维度合体。
 */
export function relocateTickingAcrossDimension(
  botId: number,
  to: Point,
): { moved: number; mounted: number } {
  const result = { moved: 0, mounted: 0 };
  if (!ports) return result;

  // 参考 manager.js:1336-1346：**目标取实体实际位置**，不取载荷坐标——
  // 引擎传送后实体可能落在出口附近而非载荷里的精确点，用实体位置才能与座位一致
  const spot = ports.pointOf(botId) ?? to;
  if (!spot) return result;
  const dimensionId = spot.dimensionId;

  const tickings = ports.listTicking(botId);
  if (tickings.length === 0) return result;

  // 参考 manager.js:1348-1349：**自己开窗口、finally 关闭**；不是「遇到窗口就返回」
  ports.enterTeleportWindow(botId);
  try {
    for (const snapshot of tickings) {
      if (snapshot.dimensionId !== dimensionId) {
        const moved = ports.teleport(snapshot, spot);
        if (!moved.ok) {
          console.warn(
            `[mockplayer3] 跨维度搬运 ticking 失败 bot=${botId}: ${moved.reason}`,
          );
          continue;
        }
        result.moved += 1;
      }
      if (ports.mount(botId, snapshot).ok) result.mounted += 1;
    }
  } finally {
    ports.exitTeleportWindow(botId);
  }

  if (result.moved > 0 || result.mounted > 0) {
    console.info(
      `[mockplayer3] ticking 归位 bot=${botId} dim=${dimensionId} moved=${result.moved} mounted=${result.mounted}`,
    );
  }
  return result;
}

/** 移除某假人名下的全部 ticking（生命周期出口的统一清理入口） */
export function removeTickingOf(botId: number): number {
  if (!ports) return 0;
  let removed = 0;
  for (const snapshot of ports.listTicking(botId)) {
    if (ports.remove(snapshot).ok) removed += 1;
  }
  // **窗口一并清掉**（参考同款）：假人都不在了，残留的窗口标记会让后续心跳
  // 误判「正在传送」而整轮跳过——表现是重建后的同名身份永远不补 ticking
  exitTeleportWindow(botId);
  return removed;
}

/** 解体某假人的 ticking（不移动、不移除；死亡窗口用） */
export function dismountTickingOf(botId: number): number {
  if (!ports) return 0;
  let count = 0;
  for (const snapshot of ports.listTicking(botId)) {
    if (ports.dismount(botId, snapshot).ok) count += 1;
  }
  return count;
}

/** 读一只假人的碰撞箱是否接触传送门（心跳在解体前调用；对账内部也用它让路） */
export function touchingPortalOf(botId: number): boolean {
  return ports ? ports.touchingPortal(botId) : false;
}

/**
 * 把一只假人名下**已经不在座位上**的 ticking 挪到门外安全点。
 *
 * @returns 成功挪走的只数
 */
export function parkTickingAwayFromPortal(botId: number): number {
  if (!ports) return 0;
  const point = ports.pointOf(botId);
  if (!point) return 0;
  const spot = ports.safeSpotAbove(point);
  if (!spot) {
    console.warn(
      `[mockplayer3] 停靠：找不到安全点 bot=${botId} pos=${point.x.toFixed(1)},${point.y.toFixed(1)},${point.z.toFixed(1)}@${point.dimensionId}`,
    );
    return 0;
  }

  let parked = 0;
  for (const snapshot of ports.listTicking(botId)) {
    // **座位真值判定**：riding 组件会提前变 false，只有 getRiders 不再包含它才可搬
    if (snapshot.mounted || ports.engineRiding(botId, snapshot.id)) continue;
    // 已经在门外安全点的不要再搬：否则每个心跳都传送一次（日志刷屏）
    if (!ports.tickingTouchingPortal(snapshot)) continue;
    const moved = ports.teleport(snapshot, spot);
    // **传送返回 ok 不等于实体已经离开门**（引擎可能静默忽略仍在释放座位的实体）。
    // 必须以「复检不再碰门」作为停靠成功判据，否则会提前停止重试。
    if (moved.ok && !ports.tickingTouchingPortal(snapshot)) parked += 1;
    else if (!moved.ok)
      console.warn(
        `[mockplayer3] 停靠：传送失败 bot=${botId} ticking=${snapshot.id} spot=${spot.x.toFixed(1)},${spot.y.toFixed(1)},${spot.z.toFixed(1)}：${moved.reason}`,
      );
  }
  return parked;
}

/**
 * 碰门处理：**先解体，再把 ticking 挪到门外安全点**。
 *
 * 座位释放是异步的（引擎 0~5 刻），因此解体后隔 2 刻再搬；那时若仍有乘客，
 * 说明还没释放完，再等 2 刻，最多 4 次。MUST NOT 在仍骑乘时搬——会被挂回去。
 */
export function handlePortalContact(botId: number): void {
  if (!ports) return;

  // **无事可做就静默**：解体后 TK 已停在门外时，心跳每 20 刻都会走到这里；
  // 不判状态地重复解体/停靠会让日志每秒刷一行、还反复传送实体。
  const snapshots = ports.listTicking(botId);
  const anyMounted = snapshots.some(
    (snapshot) => snapshot.mounted || ports!.engineRiding(botId, snapshot.id),
  );
  const anyTouching = snapshots.some((snapshot) =>
    ports!.tickingTouchingPortal(snapshot),
  );
  if (!anyMounted && !anyTouching) return;

  // 常规碰门不刷日志：站门里时每次跨维度复位都会重新合体→再解体，
  // 每轮打一行会把日志淹掉；只有停靠失败才 warn。
  const dismounted = dismountAllTicking(botId);
  void dismounted;
  let attempts = 0;

  const step = (): void => {
    attempts += 1;
    const parked = parkTickingAwayFromPortal(botId);
    if (parked > 0) return;
    // **座位释放可能要十几秒**（引擎异步）：预算放宽到 10 次 × 2 刻
    if (attempts >= 10) {
      const left = ports!.listTicking(botId).length;
      if (left > 0)
        console.warn(
          `[mockplayer3] 停靠未完成 bot=${botId}：仍有 ${left} 只 ticking 未离开传送门`,
        );
      return;
    }
    ports?.afterTicks(5, step);
  };

  // 引擎释放座位要消耗刻：首搬至少等 5 刻（参考检查点也是 5 起）
  ports.afterTicks(5, step);
  if (dismounted === 0) return;
}
