// ─── 生命周期状态 → ticking 状态的映射（domain 纯逻辑） ────────────
// 本仓的 LifecycleState 有 7 个取值，比参考实现的 4 态细。映射必须单独成一层：
// 让 ticking 判定去读本仓状态枚举，会把「生命周期怎么演化」的知识带进纯判定模块，
// 两条规则就绑死在了一起。
//
// 对应规格：mockplayer3-ticking-entity「假人状态到 ticking 状态的映射唯一」。

import type { LifecycleState } from "./State";
import { TICKING_PLAYER_STATE } from "./Ticking";
import type { TickingPlayerState } from "./Ticking";

/**
 * 把本仓生命周期状态映射为 ticking 判定用的四态。
 *
 * | 本仓状态 | 映射 | 依据 |
 * | --- | --- | --- |
 * | `SPAWNING` | `ONLINE_MISSING_ENTITY` | 实体尚未生成；生成 ticking 会因「位置不可读」自然延后，不报错 |
 * | `RESTORING` | `ONLINE_ALIVE` | 实体已存在且可用，只是物品还在恢复；ticking 不碰物品，可以合体 |
 * | `ACTIVE` | `ONLINE_ALIVE` | — |
 * | `WORKING` | `ONLINE_ALIVE` | 工作中同样是存活；不合体会让作业区失去加载 |
 * | `DYING` | `ONLINE_DEAD` | 存在但必须解体、停在死亡点 |
 * | `OFFLINE` | `OFFLINE` | 无实体 |
 * | `REGISTERED` | `OFFLINE` | 已建档但从未上线：没有实体，也没有有效在线声明 |
 * | `DELETED` | `OFFLINE` | 已销毁：绝不允许有 ticking |
 *
 * **`RESTORING` 不能映射成 `ONLINE_MISSING_ENTITY`**：那会让恢复期被当成「实体缺失」，
 * 补建与合体被无谓延后，而上线期间恰恰是最需要加载已经就位的时刻。
 *
 * @param state 生命周期状态；`null`（无任何痕迹）同样按离线处理
 */
export function toTickingPlayerState(
  state: LifecycleState | null | undefined,
): TickingPlayerState {
  switch (state) {
    case "SPAWNING":
      return TICKING_PLAYER_STATE.ONLINE_MISSING_ENTITY;
    case "RESTORING":
    case "ACTIVE":
    case "WORKING":
      return TICKING_PLAYER_STATE.ONLINE_ALIVE;
    case "DYING":
      return TICKING_PLAYER_STATE.ONLINE_DEAD;
    case "OFFLINE":
    case "REGISTERED":
    case "DELETED":
    default:
      return TICKING_PLAYER_STATE.OFFLINE;
  }
}
