// ─── 位移的唯一入口 ────────────────────────────────────────────────
// 为什么必须有唯一入口：**弱加载点（引擎重生点）不会自己跟着假人走**。它只在「被改到
// 新位置」时迁移（实测 CL1：改成 undefined 不迁移），所以任何绕过本模块的位移都会留下
// 一个停在旧位置的加载点——表现为「假人到了新地方不加载，旧地方一直加载」。
//
// 历史上这些点散在各个命令/面板里，改一处漏一处。现在：
//   三步传送（解体 → 搬 → 合体）→ 派发位置事件 → 缓存写回
// 三件事绑成一次调用，调用方 MUST NOT 在之后自行写坐标或自行设加载点。
//
// 位置事件的订阅者再负责消费它：设加载点、重播种继承层、跨维度搬 ticking。
//
// 对应规格：mockplayer3-chunk-loading「加载跟随由位置改变事件驱动」「所有档位的加载中心
// 都指向假人当前位置」、mockplayer3-position-tracking「位置变化的触发来源覆盖五类」。

import type { Point } from "../domain/Location";

/** 结果 */
export interface MoveResult {
  ok: boolean;
  reason: string;
  /** 座位未清空、已推迟到下一帧（完成回执会补派位置事件） */
  deferred?: boolean;
  /** 给玩家看的一句话（成功但需说明时使用） */
  notice?: string;
}

/** 端口 */
export interface MovementPorts {
  /** 实体实际位置（含维度）；无实体返回 undefined */
  poseOf(botId: number): Point | undefined;
  /** 三步传送（同区块自动退化为普通传送） */
  teleportWithTicking(
    botId: number,
    from: Point | undefined,
    to: Point,
  ): { ok: boolean; deferred: boolean; reason: string };
  /** 登记主动位移并派发位置事件（写回记录由订阅者之后的同一链路完成） */
  emitMove(botId: number, to: Point): void;
}

let ports: MovementPorts | undefined;

/** 装配期注入（Composition 唯一调用点；测试注入替身） */
export function setMovementPorts(next: MovementPorts): void {
  ports = next;
}

/**
 * 把假人搬到目标点——**这是唯一的位移入口**。
 *
 * **推迟路径不在这里派发事件**：三步传送在座位未清空时会自行推迟，完成回执由
 * `TeleportService.onDeferredComplete` 派发；此处再派发一次会让同一次位移被记两次、
 * 加载迁移跑两遍。
 */
export function moveBot(botId: number, to: Point): MoveResult {
  if (!ports) return { ok: false, reason: "位移服务未装配" };

  const from = ports.poseOf(botId);
  if (!from) return { ok: false, reason: "假人不在线，无法移动" };

  const moved = ports.teleportWithTicking(botId, from, to);
  if (!moved.ok) return { ok: false, reason: moved.reason };
  if (moved.deferred) {
    return {
      ok: true,
      reason: "",
      deferred: true,
      notice: "座位尚未清空，传送已推迟到下一刻完成",
    };
  }

  // 同一刻登记：订阅者据此设加载点、重播种继承层、跨维度搬 ticking
  ports.emitMove(botId, to);
  return { ok: true, reason: "" };
}

/**
 * 登记一次**已知位移**（不是本模块发起的移动）。
 *
 * 服务三类来源：下线前捕获姿态、死亡落点、推迟传送的完成回执。它们已经发生了位移，
 * 只是移动不是经由 {@link moveBot} 完成；仍然 MUST 走这里，否则位置事件与加载迁移漏一次。
 */
export function recordObservedMove(botId: number, point: Point): void {
  ports?.emitMove(botId, point);
}
