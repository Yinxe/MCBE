// ─── 位置变化追踪（application 纯编排） ────────────────────────────
// 「假人在哪儿」如何变成一条可订阅、可核对的事实：什么算位置变了、由谁触发、记录如何与实体
// 保持一致。它不关心加载范围怎么迁移（那在 ChunkLoadService 里），只负责把位移观测变成事件，
// 使加载跟随、面板刷新、诊断共用同一条事实，而不是各自巡一遍实体。
//
// 三条硬约束（规格 mockplayer3-position-tracking）：
// 1. **基准在内存，不持久化**——记录坐标只在派发后写回，用它作基准会让一次已发生但尚未
//    回写的位移被判成「没变」，从而漏掉加载迁移；
// 2. **首个观测只建基线**——重载后基线为空，把「无基线」当「变了」会触发一次无意义的重设；
// 3. **未变零副作用**——不发事件、不迁移、不写盘，这才使心跳可以每轮无条件调用。
//
// 引擎访问全部经端口注入：`readPoint` 取实体实时位置，`writeBack` 经 SaveGate 落库，
// 两者都由装配期提供。判定逻辑因此可在 Node 侧穷举。

import {
  buildPositionChangePayload,
  type Point,
  type PositionChangePayload,
} from "../domain/Location";

/** 检查结果 */
export interface PositionCheckResult {
  changed: boolean;
  chunkChanged: boolean;
  reason: string;
}

/** 端口 */
export interface PositionTrackerPorts {
  /** 读实体此刻的位置（读不到返回 undefined） */
  readPoint(botId: number): Point | undefined;
  /** 该假人当前是否在线（离线不参与位置检查） */
  isOnline(botId: number): boolean;
  /** 记录位置（主动位移无基线时的起点来源，参考 pointOfRecord） */
  recordPointOf(botId: number): Point | undefined;
  /** 派发位置改变事件 */
  dispatch(payload: PositionChangePayload): void;
  /** 写回记录的当前坐标；失败返回 false */
  writeBack(botId: number, point: Point): boolean;
}

let ports: PositionTrackerPorts | undefined;

/** 装配期注入（Composition 唯一调用点；测试注入替身） */
export function setPositionTrackerPorts(next: PositionTrackerPorts): void {
  ports = next;
}

/** 内存基线：botId → 上次观测位置。**MUST NOT 持久化** */
const baseline = new Map<number, Point>();

/** 主动动作后同步把基线设到落点（参考 kickChunkLoad 的 `observedPositions.set`） */
export function setPositionBaseline(botId: number, point: Point): void {
  baseline.set(botId, point);
}

/** 忘掉某个假人的基线（删除/离线时清，避免身份复用后带着旧基线） */
export function forgetPositionBaseline(botId: number): void {
  baseline.delete(botId);
}

/** 清空全部基线（测试收尾/关闭时用） */
export function clearPositionBaselines(): void {
  baseline.clear();
}

/** 只读查询当前基线（诊断与测试用） */
export function positionBaselineOf(botId: number): Point | undefined {
  const point = baseline.get(botId);
  return point ? { ...point } : undefined;
}

/**
 * 统一的位置检查入口。
 *
 * 四类来源（心跳、受伤、维度切换、主动动作）都走这里，共用同一个比对基准，
 * 因此同一次位移不会被重复派发——第一个发现它的来源更新基线后，后续来源比对结果就是「无变化」。
 *
 * **顺序固定为「更新基线 → 派发 → 写回」**：
 * - 先更新基线，才能让后续来源读到「无变化」；
 * - 派发在前派发后写回，因为订阅者（加载迁移）要读载荷，而记录写回失败不该回滚已完成的迁移
 *   ——迁移是当前会话的即时状态，记录可以下次再试；反过来放弃迁移会让假人待在不被 tick 的区块里。
 *
 * @param botId 假人身份
 * @param source 来源标签（仅日志）
 */
export function checkPosition(
  botId: number,
  source = "heartbeat",
): PositionCheckResult {
  if (!ports)
    return { changed: false, chunkChanged: false, reason: "位置追踪未装配" };
  const current = ports.readPoint(botId);
  if (!current)
    return {
      changed: false,
      chunkChanged: false,
      reason: "没有实体，无从读位置",
    };

  const previous = baseline.get(botId);

  // 首次观测只建立基线，不派发事件
  if (!previous) {
    baseline.set(botId, current);
    return {
      changed: false,
      chunkChanged: false,
      reason: "首次观测，已建立基线",
    };
  }

  const payload = buildPositionChangePayload(botId, previous, current);
  if (!payload)
    return { changed: false, chunkChanged: false, reason: "载荷构造失败" };

  // 精确坐标与维度都没变：零副作用
  if (
    previous.x === current.x &&
    previous.y === current.y &&
    previous.z === current.z &&
    previous.dimensionId === current.dimensionId
  ) {
    return { changed: false, chunkChanged: false, reason: "位置未变" };
  }

  // 先更新基线：后续来源据此判定为「无变化」，实现「同一次位移只派发一次」
  baseline.set(botId, current);

  try {
    ports.dispatch(payload);
  } catch (error) {
    console.error(
      `[mockplayer3] 位置事件派发失败 bot=${botId} source=${source}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  // 记录写回失败不回滚迁移，只记日志
  try {
    if (!ports.writeBack(botId, current)) {
      console.warn(
        `[mockplayer3] 位置写回失败但加载已迁移 bot=${botId} source=${source}`,
      );
    }
  } catch (error) {
    console.warn(
      `[mockplayer3] 位置写回异常 bot=${botId} source=${source}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return { changed: true, chunkChanged: payload.crossesChunk, reason: "" };
}

/**
 * 主动动作来源：把「系统刚把它搬到某处」这件事直接登记为新基线并派发。
 *
 * 用于创建、上线、同步姿态、传送、重生落位这些**系统自己发起**的位置变更：动作完成后实体
 * 已在新位置，基线必须同步建立——如果留给下一次心跳去发现，那一拍还会再派发一次同一次位移，
 * 而订阅者会多做一遍迁移。
 *
 * @param botId 假人身份
 * @param point 动作完成后的实际位置
 */
export function registerActiveMove(
  botId: number,
  point: Point,
): PositionCheckResult {
  if (!ports)
    return { changed: false, chunkChanged: false, reason: "位置追踪未装配" };

  // **主动位移没有基线时，起点取记录位置**（参考 pointOfRecord），而不是直接返回。
  // 旧写法在「脚本刚重载、基线为空」时静默丢弃：传送 1 万格后重启，记录还在原点，
  // 重新上线就回原点。主动位移的语义是「我把它搬过去了」——必须派发并写回。
  const previous = baseline.get(botId) ?? ports.recordPointOf(botId);
  baseline.set(botId, point);

  if (!previous) {
    // 连记录位置也没有：至少把落点写回，避免继续用更旧的数据
    try {
      ports.writeBack(botId, point);
    } catch {
      /* 写回失败不回滚 */
    }
    return { changed: true, chunkChanged: false, reason: "无基线，已写回落点" };
  }

  const payload = buildPositionChangePayload(botId, previous, point);
  if (!payload)
    return { changed: false, chunkChanged: false, reason: "载荷构造失败" };

  // 主动位移即使坐标相同也派发并写回一次（幂等）：保证记录与实体一致
  try {
    ports.dispatch(payload);
  } catch (error) {
    console.error(
      `[mockplayer3] 主动位移派发失败 bot=${botId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  try {
    ports.writeBack(botId, point);
  } catch {
    // 写回失败不回滚
  }

  return {
    changed:
      previous.x !== point.x ||
      previous.y !== point.y ||
      previous.z !== point.z ||
      previous.dimensionId !== point.dimensionId,
    chunkChanged: payload.crossesChunk,
    reason: "",
  };
}
