// ─── 常加载服务（application 编排） ────────────────────────────────
// 把「档位变化该做什么」翻译成引擎动作：设加载中心、播种继承层、释放。
// 判定全在 domain（档位/层/转换/窗口判据），碰引擎全在 engine（锚点/建区/等待），
// 本层只负责**顺序与失败处理**，因此可以用替身端口做完整单测。
//
// 三条容易写错的顺序，都在这里固定：
// 1. **加载中心永远取实体实际位置**，不取记录坐标——记录在位置事件后才写回，用它会让
//    加载区停在假人已经离开的地方；维度必须同源，否则跨维度后加载中心落在旧维度。
// 2. **释放 = 删区 → 迁原点 → 清除**，两步不可交换：实测只清加载中心不释放已加载区块。
// 3. **`none` 档不是「什么都不做」而是「只做释放」**：只做「不建立」会让一个显示
//    「不加载」的假人带着引擎上一次的加载中心继续加载。
//
// 对应规格：mockplayer3-chunk-loading。

import {
  CHUNK_LOAD_ACTION,
  CHUNK_LOAD_MODE,
  areaIdOf,
  chunkLoadDeferNotice,
  isSeedTimedOut,
  needsInheritLayer,
  needsLoadAnchor,
  needsWindowAnchor,
  transitionOf,
  transitionPlanOf,
} from "../domain/ChunkLoad";
import type { ApplyTiming, ChunkTransition } from "../domain/ChunkLoad";
import type { Point } from "../domain/Location";
import type { SeedResult } from "../engine/ChunkLoad";

/** 单次动作结果 */
export interface ChunkLoadOpResult {
  ok: boolean;
  reason: string;
  /** 建立动作已发出但就没绪（超时）：调用方继续写姿态，不判失败 */
  ready?: boolean;
  /** 本次调整未完全生效，留待上线或复活后补齐 */
  deferred?: boolean;
}

/** 端口：引擎动作与身份来源 */
export interface ChunkLoadServicePorts {
  /** 读实体实际位置（含维度）；无实体返回 undefined */
  pointOf(botId: number): Point | undefined;
  /** 读记录位置（含维度）；记录不存在返回 undefined。
   *  **锚点兜底用**：参考 `anchorAt` 取 `pointOfEntity ?? pointOfRecord`（manager.js:1003），
   *  实体暂时读不到时按记录位置建中心，而不是直接判失败 */
  recordPointOf(botId: number): Point | undefined;
  /** 设加载中心 */
  setAnchor(botId: number, point: Point): { ok: boolean; reason: string };
  /** 把 Y 夹进维度高度范围（写锚点与等就绪共用同一值） */
  clampAnchorY(dimensionId: string, y: number): number;
  /** 停泊到主世界原点 */
  parkAnchor(botId: number): { ok: boolean; reason: string };
  /** 清除加载中心 */
  clearAnchor(botId: number): { ok: boolean; reason: string };
  /** 等待区块就绪（超时不判失败） */
  waitForChunk(
    botId: number,
    point: Point,
  ): Promise<{ ready: boolean; waitedTicks: number }>;
  /** 立即播种一次继承层（建区→等→卸） */
  seedNow(botId: number, point: Point): Promise<SeedResult>;
  /** 删继承层区 */
  removeSeed(botId: number): { ok: boolean; reason: string };
  /** 入队播种（串行、可撤销） */
  enqueueSeed(botId: number, point: Point): void;
  /** 撤销排队中的播种 */
  dequeueSeed(botId: number): void;
  /** 记录当前档位（延迟建立时重读，避免用一帧前的档位） */
  modeOf(botId: number): string;
  /** 下一拍执行（引擎 `system.run`） */
  defer(fn: () => void): void;
  /** N 刻后执行（重播种合并窗口用；引擎 `system.runTimeout`） */
  afterTicks(ticks: number, fn: () => void): void;
  /** ticking 层交给对账器补齐/移除（档位变化后立即生效） */
  reconcileTicking(botId: number): void | Promise<void>;
  /** 主动动作后同步建立位置基线（参考 kickChunkLoad 的 observedPositions.set） */
  setBaseline(botId: number, point: Point): void;
  /** 释放加载资源时清掉基线（参考 releaseChunkLoad 的 observedPositions.delete） */
  clearBaseline(botId: number): void;
}

/** 重播种合并窗口（刻）：连续移动只在停稳后播种一次（参考实现同名常量） */
export const RESEED_MERGE_TICKS = 20;

/** 待执行的重播种：botId → 令牌（取消后旧定时器必须认不出自己的令牌） */
const pendingReseeds = new Map<number, number>();
let reseedToken = 0;

let ports: ChunkLoadServicePorts | undefined;

/** 装配期注入（Composition 唯一调用点；测试注入替身） */
export function setChunkLoadServicePorts(next: ChunkLoadServicePorts): void {
  ports = next;
}

function requirePorts(): ChunkLoadServicePorts {
  if (!ports) throw new Error("常加载服务未装配");
  return ports;
}

/**
 * 建立或刷新某假人的加载中心。
 *
 * **顺序是「先设中心、等区块就绪」**；就绪失败只把 `ready:false` 带回，调用方仍继续写姿态
 * ——姿态是外观属性，写不进去不该让「上线成功」变成「上线失败」。
 */
export async function anchorAt(
  botId: number,
  mode: string,
): Promise<ChunkLoadOpResult> {
  if (!needsLoadAnchor(mode))
    return { ok: true, ready: false, reason: "档位为不加载，跳过设置加载中心" };

  const p = requirePorts();
  // 顺序照参考：先实体、再记录
  const point = p.pointOf(botId) ?? p.recordPointOf(botId);
  if (!point)
    return {
      ok: false,
      ready: false,
      reason: "没有实体位置也没有记录位置，无法设置加载中心",
    };

  // **Y 夹进世界高度**：越界写锚点会被引擎拒绝，等待也就无从就绪
  const clamped: Point = {
    ...point,
    y: p.clampAnchorY(point.dimensionId, point.y),
  };

  const anchored = p.setAnchor(botId, clamped);
  if (!anchored.ok)
    return {
      ok: false,
      ready: false,
      reason: `设置加载中心失败：${anchored.reason}`,
    };

  const waited = await p.waitForChunk(botId, clamped);
  return {
    ok: true,
    ready: waited.ready,
    reason: waited.ready ? "" : `区块在 ${waited.waitedTicks} 刻内未就绪`,
  };
}

/**
 * 写姿态前的区块就绪闸门：等假人当前位置所在区块加载完成。
 *
 * **为什么必须等**：未加载区块内的姿态写入会被引擎静默归零——不抛错、不生效，
 * 让「同步姿态」表现为假成功。顺序 MUST 为「设置加载中心 → 等待区块就绪 → 写姿态」：
 * 走位移唯一入口时位置事件已经把加载中心设到新位置，调用方随后在这里等它就绪，
 * 等到了再写姿态。
 *
 * **超时不判失败**：把 `ready:false` 带回，调用方仍继续写姿态（姿态是外观属性）。
 */
export async function waitForPoseReady(
  botId: number,
): Promise<{ ready: boolean; waitedTicks: number }> {
  const p = requirePorts();
  const point = p.pointOf(botId);
  if (!point) return { ready: false, waitedTicks: 0 };
  // **Y 夹进世界高度**：isChunkLoaded 对 Y 越界恒返回 false，会白等到超时
  const clamped: Point = {
    ...point,
    y: p.clampAnchorY(point.dimensionId, point.y),
  };
  return p.waitForChunk(botId, clamped);
}

/** 把一次播种请求放进串行队列（入队即返回，不等待建区完成） */
export function seedInherit(botId: number, mode: string): ChunkLoadOpResult {
  if (!needsInheritLayer(mode)) return { ok: true, reason: "档位不需要继承层" };

  const p = requirePorts();
  // **参考 seedInheritLayerFor:767**：`pointOfEntity ?? pointOfRecord`。
  // 实体暂时读不到时用记录位置，而不是直接失败——否则一次读失败就永久漏播。
  const point = p.pointOf(botId) ?? p.recordPointOf(botId);
  if (!point)
    return { ok: false, reason: "没有实体位置也没有记录位置，无法播种继承层" };

  p.enqueueSeed(botId, point);
  return { ok: true, reason: "" };
}

/**
 * 真正执行一次播种（队列任务体）。
 *
 * 与 {@link seedInherit} 分开是职责不同：那个只负责「把请求放进队列」，本函数负责
 * 「把区建出来再删掉」。混在一起会让调用方以为播种是同步完成的。
 */
export async function seedInheritLayerFor(
  botId: number,
  mode: string,
): Promise<ChunkLoadOpResult> {
  if (!needsInheritLayer(mode)) return { ok: true, reason: "档位不需要继承层" };

  const p = requirePorts();
  const point = p.pointOf(botId);
  if (!point) return { ok: false, reason: "没有实体，无法播种继承层" };

  const seeded = await p.seedNow(botId, point);
  if (!seeded.ok) return { ok: false, reason: `播种失败：${seeded.reason}` };
  return { ok: true, reason: "" };
}

/**
 * 释放某假人的全部加载通道。
 *
 * **死亡不释放**：实测死亡后实体仍在、加载中心仍在、区块继续加载；只有下线、销毁、
 * 以及「自动重生关闭的死亡」才走这里（由调用方决定是否调用）。
 *
 * 顺序固定：撤销排队播种 → 删继承层区 → 停泊加载中心 → 清除加载中心。
 * **两个引擎动作互不阻断**：任一失败只记日志，不该让释放整体失败到阻止下线。
 */
export function releaseChunkLoad(
  botId: number,
  mode: string,
): ChunkLoadOpResult {
  const p = requirePorts();

  // 撤销排队中的播种：身份已释放，不该再为它建区。
  // **合并窗口里的定时器也要取消**：否则它在 20 刻后仍会为已释放的身份播种
  p.dequeueSeed(botId);
  cancelPendingReseed(botId);
  // 参考 releaseChunkLoad 会 `observedPositions.delete(id)`：身份释放后旧基线无意义
  p.clearBaseline(botId);

  // 删继承层辅助区（失败只记日志）
  const removed = p.removeSeed(botId);
  if (!removed.ok)
    console.warn(
      `[mockplayer3] 释放继承层失败 bot=${botId}：${removed.reason}`,
    );

  // 弱加载层：先停泊再清除。只清不释放，只停不清会留下常驻在原点
  const parked = p.parkAnchor(botId);
  if (!parked.ok)
    console.warn(
      `[mockplayer3] 停泊加载中心失败 bot=${botId}：${parked.reason}`,
    );

  const cleared = p.clearAnchor(botId);
  if (!cleared.ok)
    console.warn(
      `[mockplayer3] 清除加载中心失败 bot=${botId}：${cleared.reason}`,
    );

  void mode;
  return { ok: true, reason: "" };
}

/**
 * 重生窗口：把加载中心切到记录重生点。
 *
 * **必须在调用重生之前、同一刻内**：复活落点由引擎当前的加载中心决定，晚一刻就来不及。
 *
 * 判据交给 `needsWindowAnchor`（纯函数、已单测）：区块三元组不同才切；同区块不切；
 * `none` 档不切（设置加载中心本身就是弱加载原语）。
 *
 * **失败不阻断重生**：落点在死亡点仍是一次成功的重生，随后由显式传送搬回家。
 */
export function switchAnchorForRespawn(
  botId: number,
  mode: string,
  deathPoint: Point | undefined,
  respawnPoint: Point | undefined,
): boolean {
  if (!needsWindowAnchor(mode, deathPoint, respawnPoint)) return false;
  if (!respawnPoint) return false;

  const p = requirePorts();
  const switched = p.setAnchor(botId, respawnPoint);
  if (!switched.ok) {
    console.warn(
      `[mockplayer3] 重生窗口切换加载中心失败 bot=${botId}：${switched.reason}`,
    );
    return false;
  }
  return true;
}

/**
 * 应用一次档位变化（按层集合差执行动作）。
 *
 * `none` 的释放**必须幂等**：档位已经是 `none` 时仍要确保加载中心被清掉。诊断过的真实缺陷是
 * 「档位显示不加载，但周围 57 格一直加载」——成因是第一次设 `none` 时没有实体，释放被跳过，
 * 之后档位已是 `none`，再设一次就走到无变化分支直接返回。因此无变化且档位为 `none` 时也执行释放。
 *
 * 失败回滚由调用方负责（它持有记录）：本函数只返回可读原因。
 */
export async function applyChunkLoadChange(input: {
  botId: number;
  previousMode: string;
  nextMode: string;
  timing: ApplyTiming;
}): Promise<ChunkLoadOpResult> {
  const { botId, previousMode, nextMode, timing } = input;
  const plan = transitionPlanOf(previousMode, nextMode);
  const transition: ChunkTransition = transitionOf(previousMode, nextMode);

  // 无变化：`none` 仍做一次幂等释放，其余直接返回
  if (transition === "none") {
    if (nextMode === CHUNK_LOAD_MODE.NONE)
      return releaseChunkLoad(botId, nextMode);
    return { ok: true, reason: "" };
  }

  // 变为不加载：两层同时停止。释放不需要实体，因此三种时机都立即执行
  if (
    plan.actions.includes(CHUNK_LOAD_ACTION.RELEASE) &&
    !needsLoadAnchor(nextMode)
  ) {
    // 参考 `manager.js:987-990`：释放只做释放，ticking 由心跳在下一轮按档位清理
    return releaseChunkLoad(botId, nextMode);
  }

  // 建立类动作必须有可用位置：离线/待重生没有位置可设中心
  const p = requirePorts();
  const usable = timing === "immediate" && p.pointOf(botId) !== undefined;
  if (!usable) {
    // 参考 `manager.js:996-1000`：延后路径只回提示，不预先拆层——
    // 拆层要等上线/复活后的 kickChunkLoad 统一补齐
    return { ok: true, reason: chunkLoadDeferNotice(timing), deferred: true };
  }

  // 弱加载层：由 none 或跨档提升都要重设中心
  const anchored = await anchorAt(botId, nextMode);
  if (!anchored.ok)
    return { ok: false, reason: anchored.reason, deferred: false };

  if (plan.actions.includes(CHUNK_LOAD_ACTION.DROP_INHERIT))
    p.removeSeed(botId);
  if (plan.actions.includes(CHUNK_LOAD_ACTION.ADD_INHERIT)) {
    const seeded = seedInherit(botId, nextMode);
    if (!seeded.ok)
      return { ok: false, reason: seeded.reason, deferred: false };
  }

  return {
    ok: true,
    reason: anchored.ready ? "" : anchored.reason,
    ready: anchored.ready,
    deferred: false,
  };
}

/**
 * 位置事件驱动的加载迁移。
 *
 * **只由位置改变事件调用**，不自己维护巡检：位移的唯一事实源是那个事件，两处各发现一次
 * 迟早出现「事件说没跨、巡检说跨了」。
 *
 * **不阻塞事件派发**：迁移要等区块就绪，本函数是异步的；调用方 `void` 掉即可，
 * 事件回调立即返回。
 */
/**
 * 排一次重播种（合并窗口 `RESEED_MERGE_TICKS`）。
 *
 * **为什么不直接入队**：角色连续跨区块移动时，每次位移都播种会让建区/卸载
 * 一直打转（每次建区还要等就绪，最长 100 刻）。参考实现用 20 刻窗口把一串移动
 * 合并成一次：只有停稳之后才真正播种。
 *
 * 开跑前 MUST 复核档位：窗口期间档位可能已改成不需要继承层，那时播种是纯浪费。
 */
export function scheduleReseed(botId: number): void {
  if (pendingReseeds.has(botId)) return;

  const p = requirePorts();
  // **令牌而不是布尔**：取消之后旧的定时器仍会触发，没有令牌它照样会播种
  const token = ++reseedToken;
  pendingReseeds.set(botId, token);

  p.afterTicks(RESEED_MERGE_TICKS, () => {
    if (pendingReseeds.get(botId) !== token) return; // 已取消或被新一轮取代
    pendingReseeds.delete(botId);
    const mode = p.modeOf(botId);
    if (!needsInheritLayer(mode)) return;
    const seeded = seedInherit(botId, mode);
    const pt = requirePorts().pointOf(botId);
    console.info(
      `[mockplayer3] 重播种：bot=${botId} 中心=${pt ? `${Math.floor(pt.x)},${Math.floor(pt.z)}` : "无"}`,
    );
    if (!seeded.ok)
      console.warn(`[mockplayer3] 重播种失败 bot=${botId}：${seeded.reason}`);
  });
}

/** 取消某假人待执行的重播种（释放/下线时调用） */
export function cancelPendingReseed(botId: number): void {
  pendingReseeds.delete(botId);
}

/** 清空待执行的重播种（关闭/测试用） */
export function clearPendingReseeds(): void {
  pendingReseeds.clear();
}

export async function migrateChunkLoad(
  botId: number,
  mode: string,
): Promise<ChunkLoadOpResult> {
  if (mode === CHUNK_LOAD_MODE.NONE) return { ok: true, reason: "" };

  const anchored = await anchorAt(botId, mode);
  if (!anchored.ok) return anchored;

  // 继承层要跟着搬家：用 20 刻合并窗口，连续移动只播一次
  if (needsInheritLayer(mode)) {
    scheduleReseed(botId);
    const p2 = requirePorts();
    const pt = p2.pointOf(botId);
    console.info(
      `[mockplayer3] 加载迁移：bot=${botId} 锚点=${pt ? `${Math.floor(pt.x)},${Math.floor(pt.z)}` : "无"} 已排重播种`,
    );
  }

  return anchored;
}

/**
 * 主动触发一次加载建立/刷新（创建、上线、同步姿态、重生、位置命令的落点）。
 *
 * **`none` 档不是「什么都不做」而是「只做释放」**：它 MUST 只执行释放两步，MUST NOT 把加载
 * 中心设到假人自身位置、MUST NOT 建任何常加载区。这条路径也 MUST NOT 进播种队列。
 */
export function kickChunkLoad(botId: number, mode: string): void {
  const p = requirePorts();

  // `none` 档只做释放：设锚点等于把 none 变成弱加载
  if (mode === CHUNK_LOAD_MODE.NONE) {
    releaseChunkLoad(botId, mode);
    return;
  }

  // **基线必须同步建立**（参考 kickChunkLoad:1436-1444）：主动动作完成时实体已在
  // 新位置，基线就该是新位置；放进延迟回调会让「刚搬完」被心跳当成一次新位移。
  const baselinePoint = p.pointOf(botId);
  if (baselinePoint) p.setBaseline(botId, baselinePoint);

  // **推迟一拍再建立**（参考 kickChunkLoad 的语义）：
  // - 调用方（上线/改档/传送）不被最长 20 刻的区块等待拖住；
  // - 推迟后重读档位与实体，避免用「一帧前」的状态建错通道。
  p.defer(() => {
    const latestMode = p.modeOf(botId);
    if (latestMode === CHUNK_LOAD_MODE.NONE) {
      releaseChunkLoad(botId, latestMode);
      return;
    }
    if (!p.pointOf(botId)) return;

    void (async () => {
      try {
        const anchored = await anchorAt(botId, latestMode);
        if (!anchored.ok) {
          console.warn(
            `[mockplayer3] 建立加载失败 bot=${botId}：${anchored.reason}`,
          );
          return;
        }
        if (needsInheritLayer(latestMode)) {
          const seeded = seedInherit(botId, latestMode);
          if (!seeded.ok)
            console.warn(
              `[mockplayer3] 建立继承层失败 bot=${botId}：${seeded.reason}`,
            );
        }
      } catch (error) {
        console.warn(
          `[mockplayer3] 建立加载抛错 bot=${botId}：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();
  });
}

/** 供上层判断「这个档位需不需要播种」 */
export { needsInheritLayer, needsLoadAnchor, isSeedTimedOut, areaIdOf };
