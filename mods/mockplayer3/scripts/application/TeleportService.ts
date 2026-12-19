// ─── 带 ticking 的传送（application 编排） ────────────────────────
// 合体状态下的 ticking MUST NOT 参与假人的传送：架在肩上的乘客会让跨维度传送被引擎拒绝。
// 三步固定为「解体 → 传送假人 → 搬 ticking 并合体」，本模块负责**窗口登记**与调用编排，
// 引擎动作仍全部在 engine/TickingBody。
//
// 窗口闭合有三条出口，缺一条就会留下永久窗口（该假人的 ticking 将永远不再被对账）：
// 1. 同帧路径：`teleportWithTicking` 立即返回，出口就在此处；
// 2. 推迟路径：座位未清空时由 `defer` 回调承载，出口在回调的 finally 里；
// 3. 直接失败：同样要出口。
//
// 对应规格：mockplayer3-ticking-body「传送必须经过解体与合体」。

import type { Point } from "../domain/Location";
import { crossesChunk } from "../domain/Location";
import { teleportWithTicking } from "../engine/TickingBody";
import type { RideableHolder } from "../engine/TickingBody";
import { enterTeleportWindow, exitTeleportWindow } from "./TeleportWindow";

/** 结果 */
export interface TeleportOpResult {
  ok: boolean;
  reason: string;
  /** 座位未清空，已推迟到下一帧 */
  deferred: boolean;
}

/** 端口 */
export interface TeleportServicePorts {
  /** 该假人名下现有的 ticking 实体（引擎对象原样带回） */
  listTickings(botId: number): unknown[];
  /** 假人实体作为可承载座位的实体 */
  holder(botId: number): RideableHolder | null;
  /** 推迟一帧执行 */
  defer(fn: () => void): void;
  /** 实际写位置（含维度与朝向，由调用方决定怎么写） */
  moveTo(botId: number, point: Point): { ok: boolean; reason: string };
  /**
   * 推迟路径完成后的回执。
   *
   * **缺了它，推迟传送就是一条静默丢事件的路径**：座位上还有乘客（例如玩家放上去的鹦鹉）时，
   * 三步传送整体推迟到下一帧，而位置事件只由 `mp:position` 的同步分支派发——假人已被搬走、
   * 记录坐标与加载范围却都停在旧位置，表现为「假人到了新地方却不加载」。
   */
  onDeferredComplete(botId: number, point: Point): void;
}

let ports: TeleportServicePorts | undefined;

/** 装配期注入 */
export function setTeleportServicePorts(next: TeleportServicePorts): void {
  ports = next;
}

/**
 * 把假人搬到目标点，必要时先解体 ticking、送达后再合体。
 *
 * **同区块不解体**：合体状态下 ticking 随座位自动移动，三步是多余动作。
 *
 * @param botId 假人身份
 * @param from 传送前的位置（用于判定是否跨区块）
 * @param to 目标点
 */
export function teleportWithOwnTicking(
  botId: number,
  from: Point | undefined,
  to: Point,
): TeleportOpResult {
  if (!ports) return { ok: false, reason: "传送服务未装配", deferred: false };

  const holder = ports.holder(botId);
  if (!holder) return { ok: false, reason: "实体不可达", deferred: false };

  const crosses = crossesChunk(from, to);
  const tickings = crosses ? ports.listTickings(botId) : [];
  const needsWindow = crosses && tickings.length > 0;

  if (needsWindow) enterTeleportWindow(botId);

  // 推迟路径的结果先缓冲，等窗口闭合后再派发——完成回执会触发加载迁移，
  // 而迁移期间窗口必须已经关闭
  let deferredOutcome: { ok: boolean; reason: string } | undefined;

  const result = teleportWithTicking({
    fakePlayer: holder,
    location: { x: to.x, y: to.y, z: to.z },
    dimensionId: to.dimensionId,
    tickings: tickings as never,
    crossesChunk: crosses,
    onDeferredDone: (outcome) => {
      deferredOutcome = outcome;
    },
    defer: needsWindow
      ? (fn) => {
          // 推迟路径：窗口在回调结束时闭合（finally 保证异常也闭合）
          ports!.defer(() => {
            try {
              fn();
            } finally {
              exitTeleportWindow(botId);
              // **只有真正送达才回执**：失败/超时放弃时登记位置会让记录与实体不一致，
              // 并触发一次不该发生的加载迁移
              if (deferredOutcome?.ok === true) {
                try {
                  ports!.onDeferredComplete(botId, to);
                } catch (error) {
                  console.warn(
                    `[mockplayer3] 推迟传送完成回执失败 bot=${botId}: ${error instanceof Error ? error.message : String(error)}`,
                  );
                }
              } else if (deferredOutcome) {
                console.warn(
                  `[mockplayer3] 推迟传送未完成 bot=${botId}: ${deferredOutcome.reason}`,
                );
              }
            }
          });
        }
      : undefined,
    move: () => ports!.moveTo(botId, to),
  });

  // 同帧路径（含失败）：此处立刻闭合；推迟路径已交给上面的 finally
  if (needsWindow && !result.deferred) exitTeleportWindow(botId);

  return { ok: result.ok, reason: result.reason, deferred: result.deferred };
}

/** 读某假人是否处于传送窗口（诊断/测试用） */
export { isInTeleportWindow } from "./TeleportWindow";
