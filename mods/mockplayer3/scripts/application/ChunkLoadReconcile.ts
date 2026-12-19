// ─── 启动/恢复期的常加载对账（参考 `reconcileChunkLoad` 的移植） ──────
// 两件事，缺一不可：
//
// 1. **清残留区**：引擎的常加载区**跨重启存活**。崩溃/强退时来不及删的 `mp_tc_*`
//    会永久占着那片区块，而记录可能已经不存在——表现为「假人都没了，那一片还在加载」。
//    只有本模组前缀的区才碰：其他包与探针的区不能用任何「看起来像」的规则去删。
// 2. **为在线假人重建通道**：引擎的重生点不持久（P1），重启后锚点必定是空的；
//    不重建就等于这个在线假人没有弱加载底座，ticking 也无处生成。
//
// 重建走与主动触发相同的链路（`kick`），且**不在这里等待**：启动阶段被 20 刻的
// 区块等待拖慢是不可接受的。
//
// 对应规格：mockplayer3-chunk-loading「启动时对账而非信任」「加载资源随实体移除而释放」。

import { CHUNK_LOAD_MODE, needsLoadAnchor } from "../domain/ChunkLoad";

/** 端口 */
export interface ChunkLoadReconcilePorts {
  /** 枚举本模组（及引擎里全部）常加载区标识 */
  listSeedAreas(): string[];
  /** 删除一个区；「不存在」由实现方按成功处理 */
  removeSeedArea(areaId: string): { ok: boolean; reason: string };
  /** 在线假人身份（有会话的那些） */
  onlineBotIds(): number[];
  /** 记录里的档位 */
  modeOf(botId: number): string;
  /** 实体是否存在（离线的没有实体，重建无意义） */
  hasEntity(botId: number): boolean;
  /** 重建加载通道（异步、不等待） */
  kick(botId: number, mode: string): void;
  /** 本模组的区名前缀（只有这个前缀的区才属于我们） */
  areaPrefix: string;
  log?(line: string): void;
  warn?(line: string): void;
}

/** 结果 */
export interface ChunkLoadReconcileResult {
  cleaned: number;
  rebuilt: number;
  errors: string[];
}

/**
 * 执行一次启动/恢复期对账。
 *
 * 失败 MUST 收集进 `errors` 并继续：某个区删不掉不该阻止其余区与其余假人的重建。
 */
export function runChunkLoadReconcile(
  ports: ChunkLoadReconcilePorts,
): ChunkLoadReconcileResult {
  const errors: string[] = [];
  let cleaned = 0;

  // ── 第一步：按前缀清孤儿区 ──
  let areas: string[] = [];
  try {
    areas = ports.listSeedAreas();
  } catch (error) {
    errors.push(`枚举常加载区失败：${describe(error)}`);
  }

  for (const areaId of areas) {
    if (!areaId.startsWith(ports.areaPrefix)) continue;
    const removed = ports.removeSeedArea(areaId);
    if (removed.ok) cleaned += 1;
    else errors.push(`清理孤儿区 ${areaId} 失败：${removed.reason}`);
  }

  // ── 第二步：为在线假人重建通道 ──
  let rebuilt = 0;
  for (const botId of ports.onlineBotIds()) {
    try {
      const mode = ports.modeOf(botId);
      // `none` 不建通道：给它设锚点等于把 none 变成弱加载（规格「各档位的加载动作范围固定」）
      if (!needsLoadAnchor(mode) && mode === CHUNK_LOAD_MODE.NONE) continue;
      if (!ports.hasEntity(botId)) continue;

      ports.kick(botId, mode);
      rebuilt += 1;
    } catch (error) {
      errors.push(`重建通道失败 bot=${botId}：${describe(error)}`);
    }
  }

  if (cleaned > 0 || rebuilt > 0) {
    ports.log?.(`常加载对账：清理残留区 ${cleaned} 个，重建通道 ${rebuilt} 个`);
  }
  for (const message of errors) ports.warn?.(message);

  return { cleaned, rebuilt, errors };
}

/** 单行化异常 */
function describe(error: unknown): string {
  const text =
    error instanceof Error ? `${error.name}:${error.message}` : String(error);
  return text.replace(/[\r\n|]+/g, " ");
}
