// ─── 加载通道自愈（心跳与重连共用的唯一维护点） ────────────────────
// 引擎的重生点**不持久化**（P1 实测：实体重建后加载中心是全新的空连接），所以任何
// 「实体被引擎重建」的路径（重连、重载、自动上线）都会**丢掉弱加载点**。锚点一丢，
// 区块不再加载，而 ticking 实体必须在「已加载且在 tick」的区块里才能生成——结果是
// 档位显示 ticking，实际上永远没有 TK，且没有任何报错。
//
// 本模块是这条链路的唯一维护点：锚点缺失或指向的区块与实体当前位置不一致时，
// 重建加载通道，然后再补 ticking。心跳每个周期都会走一次，因此它是自愈的。
//
// 对应规格：mockplayer3-chunk-loading「所有档位的加载中心都指向假人当前位置」、
// mockplayer3-ticking-entity「心跳修复缺失」。

import type { Point } from "../domain/Location";
import { chunkOf } from "../domain/Location";

/** 结果 */
export interface ChannelGuardResult {
  /** 本次是否重建了加载通道 */
  rebuilt: boolean;
  /** 当前档位是否根本不需要加载 */
  skipped: boolean;
  reason: string;
}

/** 端口 */
export interface ChannelGuardPorts {
  /** 生效档位（非法值按 none 处理由调用方保证） */
  modeOf(botId: number): string;
  /** 实体实际位置；无实体返回 undefined */
  pointOf(botId: number): Point | undefined;
  /** 当前引擎加载中心；已清或读不到返回 undefined */
  anchorOf(botId: number): { x: number; y: number; z: number; dimensionId: string } | undefined;
  /** 重建加载通道（设锚点 + 按需播种），并等到区块就绪 */
  kick(botId: number, mode: string): { ok: boolean; ready?: boolean; reason: string } | void;
  /** 补建/收敛 ticking */
  reconcile(botId: number): void | Promise<void>;
}

let ports: ChannelGuardPorts | undefined;

/** 装配期注入 */
export function setChannelGuardPorts(next: ChannelGuardPorts): void {
  ports = next;
}

/**
 * 确保某假人的加载通道存在且指向它自己，然后补齐 ticking。
 *
 * 判定「锚点是否失效」用的是**区块坐标**而不是精确坐标：同一区块内的偏移共享同一片
 * 加载区，重建没有意义；而只比较精确坐标会让连续移动时每个周期都重建一次。
 *
 * `mode === none` 时只做释放语义（不重建）：给 none 档设锚点等于把它变成弱加载。
 */
export async function ensureChannel(botId: number): Promise<ChannelGuardResult> {
  if (!ports) return { rebuilt: false, skipped: true, reason: "通道守护未装配" };

  const mode = ports.modeOf(botId);
  if (mode === "none") {
    // **none 也要收敛一次**：档位切到 none 后 ticking 实体需要被移除；跳过整段会让残留
    // 实体永远加载下去（「档位说不加载却仍在加载」的又一种形态）
    await ports.reconcile(botId);
    return { rebuilt: false, skipped: true, reason: "档位为不加载，已收敛残留" };
  }

  const point = ports.pointOf(botId);
  if (!point) return { rebuilt: false, skipped: false, reason: "没有实体位置" };

  const anchor = ports.anchorOf(botId);
  const anchorChunk = chunkOf(anchor);
  const pointChunk = chunkOf(point);
  const sameChunk =
    anchor !== undefined &&
    anchor.dimensionId === point.dimensionId &&
    anchorChunk !== undefined &&
    pointChunk !== undefined &&
    anchorChunk.chunkX === pointChunk.chunkX &&
    anchorChunk.chunkZ === pointChunk.chunkZ;

  if (sameChunk) {
    // 锚点没问题：只补 ticking（可能因区块延迟而缺失）
    await ports.reconcile(botId);
    return { rebuilt: false, skipped: false, reason: "" };
  }

  // 锚点丢失或指向别处：重建（设锚点 + 播种），就绪后再补 ticking
  ports.kick(botId, mode);

  await ports.reconcile(botId);
  return {
    rebuilt: true,
    skipped: false,
    reason: anchor === undefined ? "锚点缺失，已重建" : "锚点与位置不同区块，已重建",
  };
}
