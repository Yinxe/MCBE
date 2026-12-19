// ─── application 层共享小类型 ───────────────────────────────────────
// 管线意图的统一回执形状，interface 层据此渲染用户提示；失败必带中文原因。

import type { ReclaimCounts } from "../engine/EntityOps";

/**
 * 管线意图回执。
 *
 * `notice` 承载「成功但需要额外告知玩家一句」的情形（例如档位已保存但留待下次上线生效）。
 * 它 MUST NOT 用在失败分支——失败一律用 `reason`，否则调用方渲染时会漏掉原因。
 */
export type ActionResult =
  | { ok: true; botId?: number; name?: string; notice?: string }
  | { ok: false; reason: string };

/** 回收意图回执：成功带计数，失败带原因 */
export type ReclaimOutcome =
  ({ ok: true } & ReclaimCounts) | { ok: false; reason: string };
