// ─── 查看加载范围（界面编排） ──────────────────────────────────────
// 这一层只做编排：取数、拼报告、发消息。所有判定与渲染在 domain/ChunkLoad.ts（纯函数、
// Node 可测），引擎调用（isChunkLoaded / heightRange）在 engine/ChunkLoad.ts。
//
// **不重开表单**：观测是一次性只读动作，结果直接发聊天栏。重开表单会让玩家以为「点了没生效」，
// 还要再点一次关闭。
//
// 对应规格：mockplayer3-chunk-load-view。

import type { Player } from "@minecraft/server";
import { trySendMessage } from "@mc-toolchain/mod-common";
import {
  buildViewReport,
  CHUNK_LOAD_LABEL,
  TICKED_CHUNKS,
  VIEW_RINGS,
  chunkLoadOf,
} from "../../domain/ChunkLoad";
import { clampScanY, scanLoadedGrid } from "../../engine/ChunkLoad";
import { entityGateway } from "../../engine/EntityGateway";
import { services } from "../../Composition";

/**
 * 扫描用的固定高度。
 *
 * **固定取 0 而不是实体实际 y**：固定值让同一假人在不同时刻、不同位置的读数可比。
 * 区块按列判定，y 在界内等价，但少一个变量就少一处可能出错。实际使用前 MUST 经
 * `clampScanY` 夹进维度高度范围（下界与末地的 min 正是 0，y=0 压在边界上）。
 */
export const VIEW_SCAN_Y = 0;

/** 观测结果 */
export interface ChunkViewResult {
  ok: boolean;
  reason: string;
  lines?: string[];
}

/** 单行化异常描述 */
function describeError(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return text.replace(/[\r\n|]+/g, " ");
}

/**
 * 在一个假人上执行一次加载范围观测并返回报告行。
 *
 * **失败 MUST 给可读原因且不出图**：`isChunkLoaded` 在维度不可用或 y 越界时返回 false 而不抛错，
 * 若不区分，玩家会得到一张看起来正常、实际全假的全 0 图——这是本功能最危险的失败模式。
 */
export function inspectChunkLoad(botId: number): ChunkViewResult {
  const record = services.runtime.record(botId);
  if (!record) return { ok: false, reason: "该假人记录已不存在" };

  // 中心取实体实际位置；无实体时退到记录位置，并在报告里标注来源
  const pose = services.ops.readPose(botId);
  const point = pose
    ? { ...pose.position, dimensionId: pose.dimensionId }
    : record.position;
  const centerFromRecord = pose === null || pose === undefined;

  if (!point || typeof point.x !== "number" || typeof point.z !== "number") {
    return { ok: false, reason: "记录缺少有效坐标" };
  }
  const dimensionId =
    typeof point.dimensionId === "string" ? point.dimensionId : "";
  if (dimensionId.length === 0) return { ok: false, reason: "记录缺少维度" };

  let y: number;
  try {
    y = clampScanY(dimensionId, VIEW_SCAN_Y);
  } catch (error) {
    return {
      ok: false,
      reason: `无法解析维度 ${dimensionId}：${describeError(error)}`,
    };
  }

  const chunkX = Math.floor(point.x / 16);
  const chunkZ = Math.floor(point.z / 16);

  // **单刻内同步完成**：扫描函数内部无 await，跨刻会拼出现实中不存在的形状
  let scan: { grid: boolean[][]; elapsedMs: number };
  try {
    scan = scanLoadedGrid(dimensionId, chunkX, chunkZ, y, VIEW_RINGS);
  } catch (error) {
    return { ok: false, reason: `扫描失败：${describeError(error)}` };
  }

  const mode = chunkLoadOf(record);
  const lines = buildViewReport({
    name: record.name,
    botId,
    dimensionId,
    position: { x: point.x, y: point.y, z: point.z },
    chunkX,
    chunkZ,
    grid: scan.grid,
    mode,
    modeLabel: CHUNK_LOAD_LABEL[mode] ?? mode,
    ticked: TICKED_CHUNKS[mode] ?? 0,
    centerFromRecord,
    playerChunks: entityGateway.realPlayerChunks(dimensionId),
  });

  if (services.runtime.config.debugLog) {
    console.info(
      `[mockplayer3] ${VIEW_RINGS} 环观测：bot=${botId} dim=${dimensionId} y=${y} ` +
        `chunk=${chunkX},${chunkZ} scanMs=${scan.elapsedMs} lines=${lines.length}`,
    );
  }

  return { ok: true, reason: "", lines };
}

/**
 * 菜单/命令回调：观测并输出报告，失败时给可读提示。
 *
 * **不重开表单**：观测是一次性只读动作，结果直接发聊天栏。
 */
let openedReports = 0;

/** 已输出过的报告份数（机内用例断言「2 刻后真的出图」） */
export function reportOpenCount(): number {
  return openedReports;
}

export function openChunkView(player: Player, botId: number): void {
  const result = inspectChunkLoad(botId);
  if (!result.ok) {
    trySendMessage(player, `§c无法查看加载范围：${result.reason}`);
    return;
  }
  openedReports += 1;
  trySendMessage(player, (result.lines ?? []).join("\n"));
}
