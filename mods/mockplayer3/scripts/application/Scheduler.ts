// ─── 调度器（主循环唯一驱动者） ────────────────────────────────────
// 订阅 Clock 单例，每 tick：租约过期清理 → WORKING 能力按 nextWakeAt 唤起 →
// 经验周期回写 → debounce 增量冲刷（SaveGate 通道）。
// tick 回调同步、短、无 await、无自旋（F-18）；逐会话异常隔离，
// 任一假人报错不牵连同 tick 其余假人，能力 tick 抛穿只停该能力并落空闲。

import type { BotRecord } from "../domain/Record";
import type { Session } from "../domain/Session";
import { clock } from "../engine/Clock";
import { gaze } from "../engine/Gaze";
import type { EntityOps } from "../engine/EntityOps";
import type { SaveGate } from "../engine/SaveGate";
import type { Modes } from "./Modes";
import type { Runtime } from "./Runtime";
import type { WorkTransfer } from "./WorkTransfer";
import { checkPosition } from "./PositionTracker";
import {
  dismountAllTicking,
  handlePortalContact,
  reconcileTicking,
  touchingPortalOf,
} from "./TickingReconciler";

/**
 * 心跳周期（刻）。
 *
 * **心跳同时承担位置检查与 ticking 对账**：一次遍历里对同一假人只读一次位置，两件事共用。
 * 取 20 刻的依据：走出弱加载那条 48×16 的 ticked 带约需 40 刻，20 刻留一倍余量；
 * 这个余量对击退无效——击退是瞬时的，所以还需要「受伤/扣血」两个零延迟来源。
 */
const HEARTBEAT_TICKS = 20;

/**
 * 全局孤儿扫描周期（刻）：与心跳同周期，但放在循环外只扫一次。
 *
 * 为什么不只在世界加载时扫：`entityLoad` 钩子只在实体进入世界那一刻生效，错过就没有
 * 第二次机会；而一只残留 ticking 自带加载能力，会永久加载一片无主区块。
 */
const ORPHAN_SWEEP_TICKS = 20;

/** 经验回写周期：挖掘经验挂在实体上，不回写则面板显示上线前快照 */
const XP_SYNC_TICKS = 100;
/** 滞留物品补写重试周期：仓区块未加载时导出压内存，定期探块落仓 */
const PENDING_EXPORT_RETRY_TICKS = 20;

export class Scheduler {
  private unsubscribe: (() => void) | null = null;

  constructor(
    private readonly runtime: Runtime,
    private readonly saveGate: SaveGate,
    private readonly modes: Modes,
    private readonly ops: EntityOps,
    private readonly transfer: WorkTransfer,
  ) {}

  /** 启动主循环（幂等；main.ts 装配末尾 clock.start() 之后调用） */
  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = clock.onTick((now) => this.tick(now));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  /** 心跳轮次与门户命中计数（仅用于可见性日志） */
  private heartbeatRounds = 0;
  private heartbeatSessions = 0;
  private heartbeatTouching = 0;
  /** 上次已播报的状态（会话数/门户数），用于只在变化时打日志 */
  private heartbeatLastSignature = "";

  private tick(now: number): void {
    // 心跳：位置检查 + ticking 对账（逐会话隔离，见 runSession）
    const heartbeat = now % HEARTBEAT_TICKS === 0;
    if (heartbeat) {
      this.heartbeatSessions = 0;
      this.heartbeatTouching = 0;
    }
    // 滞留导出补写：仅在有滞留时探一次区块，正常态零世界读写（F-18）
    if (
      now % PENDING_EXPORT_RETRY_TICKS === 0 &&
      this.ops.pendingExportCount() > 0
    ) {
      try {
        this.ops.drainPendingExports();
      } catch (e: any) {
        console.error(`[mockplayer3] 滞留物品补写异常: ${e?.message ?? e}`);
      }
    }
    for (const session of [...this.runtime.sessions.values()]) {
      // 逐会话隔离：任一步抛穿只停本会话当轮，其余会话照常调度
      try {
        this.runSession(session, now, heartbeat);
      } catch (e: any) {
        console.error(
          `[mockplayer3] 会话调度异常 bot=${session.botId}: ${e?.message ?? e}`,
        );
      }
    }

    // **心跳可见性必须在会话循环之后**：放在循环前会让「会话/门户」恒为 0，
    // 看起来像心跳没跑——这正是实机误判的来源
    if (heartbeat) {
      this.heartbeatRounds += 1;
      // **只在状态变化时报一行**：每 20 刻刷一行会把日志淹掉，反而看不出异常。
      // 数量变化（有人上下线 / 有人进出传送门）才值得说，其余安静
      const signature = `${this.heartbeatSessions}/${this.heartbeatTouching}`;
      if (signature !== this.heartbeatLastSignature) {
        this.heartbeatLastSignature = signature;
        if (this.heartbeatSessions > 0)
          console.info(
            `[mockplayer3] 心跳：在线假人 ${this.heartbeatSessions} 个，其中站在传送门里 ${this.heartbeatTouching} 个`,
          );
      }
    }
  }

  private runSession(session: Session, now: number, heartbeat: boolean): void {
    const record = this.runtime.record(session.botId);
    if (!record) return;

    // 心跳两件新事：位置检查（零副作用，未变不派发）与 ticking 对账（按真值表收敛）
    if (heartbeat) {
      try {
        checkPosition(session.botId, "heartbeat");
      } catch (e: any) {
        console.error(
          `[mockplayer3] 心跳位置检查异常 bot=${session.botId}: ${e?.message ?? e}`,
        );
      }
      try {
        // **碰撞箱接触传送门时先解体，本轮不介入**（规格「解体先于对账」）：
        // 只跳过不解体的话，合体状态永远不会被拆开，假人在门口站得住却过不去。
        // 判定只做一次，结果同时用于解体与跳过
        // 门户判断在合体那一处做（`reconcileTicking` 内）：接触则跳过本次合体，
        // 存在性/收敛照常——不整轮跳过，否则卡在无效门里就永远不补 TK
        // **参考流程（manager.js:1966/1968）**：先判碰撞箱，接触则先解体，
        // 再把判定结果交给对账——对账在接触期间整轮让路，不再自己解体。
        const touching = touchingPortalOf(session.botId);
        if (touching) handlePortalContact(session.botId);
        reconcileTicking(session.botId, touching);
        this.heartbeatSessions += 1;
        if (touching) this.heartbeatTouching += 1;
      } catch (e: any) {
        console.error(
          `[mockplayer3] 心跳 ticking 对账异常 bot=${session.botId}: ${e?.message ?? e}`,
        );
      }
    }

    // 租约 TTL 过期撤销；gaze HOLD 过期兑现中性化，忘续租不会把视角焊死（F-06）
    const expired = session.leases.expire(now);
    if (expired.some((l) => l.kind === "gaze" && l.mode === "HOLD"))
      gaze.stopHold(session.botId);
    const ctx = session.capability;
    if (session.state === "WORKING" && ctx && now >= ctx.phase.nextWakeAt) {
      const cap = this.modes.capabilityOf(ctx.mode);
      if (cap) {
        try {
          cap.tick(session, now);
        } catch (e: any) {
          console.error(
            `[mockplayer3] 能力 tick 异常 bot=${session.botId} mode=${ctx.mode}: ${e?.message ?? e}`,
          );
          // 落空闲走 Modes 统一口径：卸能力、状态迁移、workMode 写穿并广播，不留 WORKING
          this.modes.forceIdle(session, now);
        }
      }
    }
    if (session.state === "ACTIVE" || session.state === "WORKING") {
      // 经验周期回写：RESTORING 冻结窗由 SaveGate mark/epoch 双挡，不会用新生成体的 0 级覆盖存档值；
      // 仅变化时报脏
      if (now % XP_SYNC_TICKS === 0) this.syncExperience(session, record);
      this.transfer.tick(session, record, now);
      this.saveGate.flushDue(session, record);
    }
  }

  private syncExperience(session: Session, record: BotRecord): void {
    const exp = this.ops.captureExperience(session.botId);
    if (
      exp &&
      (exp.level !== record.experience.level ||
        exp.totalXp !== record.experience.totalXp)
    ) {
      record.experience = exp;
      this.saveGate.mark(session, ["experience"]);
    }
  }
}
