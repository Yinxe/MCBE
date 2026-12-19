// ─── as-any 登记表（引擎绕行唯一集中地，F-09） ────────────────────
// 规则：新增绕行必须先在此登记，注明 F 编号与原因；本文件之外出现 `as any` 即打回。

import { world } from "@minecraft/server";
import type { Player } from "@minecraft/server";
import type { SimulatedPlayer } from "@minecraft/server-gametest";
import { BOT_MARKER_TAG } from "../domain/Record";
import { TEST_DIMENSION_ID } from "../domain/Compat";
import type { DimensionFailureInfo } from "../domain/Compat";

/**
 * 按 BOT_MARKER_TAG 真值把 Player 下转型为 SimulatedPlayer，无标记者返回 undefined。
 * @param entity 待判别的实体，可为 undefined
 * @returns 解析出的假人，或 undefined
 * [F-19] 假人与真人同池返回且类型系统无运行时判别面，只能按标记判定。
 */
export function asSimulated(
  entity: Player | undefined,
): SimulatedPlayer | undefined {
  if (!entity) return undefined;
  let isBot = false;
  try {
    isBot = entity.hasTag(BOT_MARKER_TAG);
  } catch {
    return undefined; // 实体已被移除，按未解析处理
  }
  return isBot ? (entity as unknown as SimulatedPlayer) : undefined;
}

// ─── 自定义维度可用性探测 ──────────────────────────────────────────
// **维度由行为包 JSON 声明**（`behavior_packs/<包>/dimensions/*.json`），随包加载，
// 因此判据只有一条：`world.getDimension` 能否取到。脚本注册 API 自 1.26.20 起才有，
// 而本包 `min_engine_version` 是 1.21.130——用脚本注册等于给包加了一道高于自身最低
// 版本的门禁，且失败形态分裂成「字段 undefined / 注册抛错 / 当次未载入」三种。
//
// 保留一个「不可用」分支只因它仍可能出现：维度随包加载失败（包未启用、清单损坏）。

/**
 * 测试维度当前是否可用。
 *
 * 须在世界上下文（`system.run` / 事件回调）中调用。
 */
export function customDimensionAvailable(): boolean {
  return customDimensionFailure() === null;
}

/**
 * 维度当前是否可用；不可用时返回成因（可用返回 null）。
 *
 * 成因只有一种：当次取不到。引擎原文附在 `detail` 里，供提示与日志引用。
 */
export function customDimensionFailure(): DimensionFailureInfo | null {
  try {
    world.getDimension(TEST_DIMENSION_ID);
    return null;
  } catch (e: unknown) {
    return {
      kind: "not-loaded",
      detail: e instanceof Error ? e.message : String(e),
    };
  }
}
