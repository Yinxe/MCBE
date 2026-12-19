// ─── 传送门接触判定（引擎侧） ──────────────────────────────────────
// 假人自行走进传送门时，引擎完成维度切换、位置事件事后派发。系统必须在假人接触门方块时
// 先解体 ticking，否则合体状态下永远过不去，并形成「解体 → 心跳合回 → 再解体」的循环。
//
// **判据 MUST 用真实碰撞箱**（`getAABB()` 的 center/extent），MUST NOT 用
// 「脚部坐标 + 固定格子偏移」的网格近似——实测两个方向都错判：
// - 网格外扩到周围 3 格 → 「站在传送门旁边」被判成「站在门里」，误解体
// - 只看 `dy ∈ {0,1}` 两层 → 玩家碰撞箱高 1.8、跨 2~3 个方块层，实际相交的层可能不在
//   前两层，于是「站在门里」漏判
//
// 相交方块的计算在 `domain/Ticking.ts` 的 `blocksInAabb`（纯逻辑、可单测），本文件只负责
// 取碰撞箱、读方块、比对 id。
//
// 对应规格：mockplayer3-ticking-body「接触传送门即解体」。

import { world } from "@minecraft/server";
import type { Dimension, Entity } from "@minecraft/server";
import { blocksInAabb, isPortalBlock, type AabbLike } from "../domain/Ticking";

/** 可判定接触的实体面 */
export interface PortalProbeEntity {
  isValid: boolean;
  dimension: { id: string };
  getAABB(): AabbLike;
}

/** 引擎侧窄接口（供 Node 单测注入替身） */
export interface PortalPorts {
  getDimension(id: string): {
    getBlock(location: {
      x: number;
      y: number;
      z: number;
    }): { typeId: string } | undefined;
  };
}

let ports: PortalPorts | undefined;

/** 装配期/测试注入替身（生产路径不调用） */
export function setPortalPorts(next: PortalPorts | undefined): void {
  ports = next;
}

/** 取方块读取面：有替身时用替身，否则用实体自己的维度对象 */
function blockReader(dimension: Dimension): {
  getBlock(location: {
    x: number;
    y: number;
    z: number;
  }): { typeId: string } | undefined;
} {
  if (ports) return ports.getDimension(dimension.id);
  return dimension as never;
}

/**
 * 判定假人的**碰撞箱**是否与传送门方块相交。
 *
 * @param entity 假人实体（需要 `getAABB` 与 `dimension`）
 * @returns 与任一传送门方块相交时为 true
 */
export function touchesPortal(
  entity: PortalProbeEntity | Entity | undefined,
): boolean {
  const probe = entity as PortalProbeEntity | undefined;
  if (!probe?.isValid) return false;

  let aabb: AabbLike;
  try {
    aabb = probe.getAABB();
  } catch {
    // 读不到碰撞箱（实体失效/维度不可用）当作未接触：一次读失败不该触发解体
    return false;
  }

  let dimension;
  try {
    dimension = probe.dimension;
  } catch {
    return false;
  }

  const reader = blockReader(dimension as Dimension);
  const blocks = blocksInAabb(aabb);
  for (const block of blocks) {
    let hit;
    try {
      hit = reader.getBlock(block);
    } catch {
      // 坐标越界或区块未加载：跳过这一格，不影响其余
      continue;
    }
    if (hit && isPortalBlock(hit.typeId)) return true;
  }

  return false;
}

/** 安全停靠点：假人正上方第一个可站立的空气位 */
export interface SafeSpot {
  x: number;
  y: number;
  z: number;
}

/**
 * 在假人当前 x/z 上，垂直向上找第一个「安全停靠点」。
 *
 * 规则（按参考行为）：从脚部所在层开始向上扫，返回第一个 **本格与上方一格都是空气**
 * 的 y。传送门方块不是空气，所以它天然被跳过——这正是「不要停在门里」的实现方式，
 * 不需要单独判断门 id。
 *
 * 取两格净空是必须的：ticking 与假人一样按 1.8 高处理，只留一格会让它卡在天花板里。
 *
 * 找不到（全是实体方块 / 达到上限 / 维度不可读）时返回 `undefined`：
 * 调用方 MUST 保持原地，MUST NOT 塞进未加载或实心的位置。
 */
export function safeSpotAbove(
  dimensionId: string,
  point: { x: number; y: number; z: number },
  maxRise = 16,
): SafeSpot | undefined {
  const x = Math.floor(point.x);
  const z = Math.floor(point.z);
  let baseY = Math.floor(point.y);

  let reader;
  try {
    reader = ports
      ? ports.getDimension(dimensionId)
      : (world.getDimension(dimensionId) as never);
  } catch {
    return undefined;
  }

  // **按 ticking 自己的碰撞体积检查**，而不是只看一个格：ticking 的碰撞箱是
  // 0.1×0.1，脚在 y 时它覆盖的格子由 AABB 决定。要求这些格子**全部是空气**——
  // 传送门方块不是空气，所以「碰撞体积不触碰门方块」与「不窒息」由同一条判据保证。
  const HALF = 0.05;
  for (let rise = 0; rise <= maxRise; rise += 1) {
    const feetY = baseY + rise;
    const cells = blocksInAabb({
      center: { x: x + 0.5, y: feetY + 0.5, z: z + 0.5 },
      extent: { x: HALF, y: HALF, z: HALF },
    });

    let allAir = cells.length > 0;
    for (const cell of cells) {
      let block;
      try {
        block = reader?.getBlock(cell);
      } catch {
        allAir = false;
        break;
      }
      if (!block || block.typeId !== "minecraft:air") {
        allAir = false;
        break;
      }
    }

    if (allAir) return { x, y: feetY, z };
  }

  return undefined;
}
