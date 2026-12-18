// ─── 记录结构迁移链（零游戏依赖，Node 可测） ──────────────────────
// 只写「相邻版本对」的迁移：从 v 到当前版本按 v→v+1 逐级串起来。
// 为每一对「旧版本 → 当前版本」单写一个函数的组合数按版本数平方增长，逐级串联只需在
// 新增版本时补一个函数。
//
// 迁移是纯函数：输入一条记录，输出一条新记录，**不改传入对象**——调用方在迁移失败时
// 仍需持有原文做「保留原键」的兜底。

import { normalizeStoredWorkMode } from "./Catalog";
import { CURRENT_RECORD_VERSION, RECORD_VERSION_FIELD, detectVersion } from "./RecordVersion";

/** 单级迁移函数：接收上一版记录，返回新版记录。 */
export type MigrationStep = (record: Record<string, unknown>) => Record<string, unknown>;

/** 迁移结果。失败时 `record` 为空，`reason` 说明原因，原文由调用方保留。 */
export interface MigrationOutcome {
  ok: boolean;
  record: Record<string, unknown> | undefined;
  from: number;
  to: number;
  reason: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** 开关组补默认值：v1 可能整块缺失，或缺少后加的 ownerDownOffline。 */
function normalizeSwitches(raw: unknown): Record<string, boolean> {
  const source = isPlainObject(raw) ? raw : {};
  return {
    sneaking: source.sneaking === true,
    autoRespawn: source.autoRespawn === true,
    ownerDownOffline: source.ownerDownOffline === true,
  };
}

/** 经验快照补默认值：旧记录缺失或字段脏时归零。 */
function normalizeExperience(raw: unknown): Record<string, number> {
  if (!isPlainObject(raw)) return { level: 0, progress: 0, totalXp: 0 };
  return {
    level: isFiniteNumber(raw.level) ? raw.level : 0,
    progress: isFiniteNumber(raw.progress) ? raw.progress : 0,
    totalXp: isFiniteNumber(raw.totalXp) ? raw.totalXp : 0,
  };
}

/** 效果快照补默认值：整块非法按「无效果」处理，单条坏数据丢弃。 */
function normalizeEffects(raw: unknown): Array<{ id: string; durationTicks: number; amplifier: number }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ id: string; durationTicks: number; amplifier: number }> = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== "string" || item.id.length === 0) continue;
    if (!isFiniteNumber(item.durationTicks) || !isFiniteNumber(item.amplifier)) continue;
    out.push({ id: item.id, durationTicks: item.durationTicks, amplifier: item.amplifier });
  }
  return out;
}

/** 物品仓引用：区域 id 必须是字符串（v1 已要求该字段存在，这里只做防御性归一）。 */
function normalizeInventoryRef(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw) && typeof raw.regionId === "string" && raw.regionId.length > 0) return raw;
  return { regionId: "" };
}

/**
 * 重生点归一：形状不对一律置 `null`（= 用世界默认）。
 *
 * 旧代码对 `respawnPoint` 不做任何检查，坏值会一直带到 `setSpawnPoint` 才炸；
 * 迁移时丢掉它比让整条记录校验失败更划算——`home` 仍在，假人照常可用。
 */
function normalizeRespawnPoint(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObject(raw)) return null;
  const position = raw.position;
  if (!isPlainObject(position)) return null;
  for (const axis of ["x", "y", "z"] as const) {
    if (!isFiniteNumber(position[axis])) return null;
  }
  for (const angle of ["yaw", "pitch"] as const) {
    if (!isFiniteNumber(raw[angle])) return null;
  }
  if (typeof raw.dimensionId !== "string" || raw.dimensionId.length === 0) return null;
  return raw;
}

function nullableNonEmptyString(raw: unknown): string | null {
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function nullableObject(raw: unknown): Record<string, unknown> | null {
  return isPlainObject(raw) ? raw : null;
}

/**
 * v1 → v2：就地修补转正，并把版本号写进记录。
 *
 * v1 时代读盘靠 `RecordStore.sanitize()` 就地修补：把旧两级模式的 `harvestKind` 折进
 * `workMode`、目录外 `workMode` 归零、`raidVictories` 归零、`workChestId` 非字符串置空。
 * 那些修补只能「宽容」不能「拒绝」，也会在每次加载时重跑；本迁移把它们一次性做掉，
 * 并补齐 v1 允许缺失、v2 要求齐全的字段。
 *
 * @param record v1 记录（不修改）
 */
function v1ToV2(record: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = {};

  // 逐字段复制，不修改原对象；`harvestKind` 是旧两级模式的残留键，折进 workMode 后不再保留
  for (const [key, value] of Object.entries(record)) {
    if (key === "harvestKind") continue;
    next[key] = value;
  }

  next.workMode = normalizeStoredWorkMode(record.workMode, record.harvestKind);
  next.ownerKey = nullableNonEmptyString(record.ownerKey);
  next.respawnPoint = normalizeRespawnPoint(record.respawnPoint);
  next.switches = normalizeSwitches(record.switches);
  next.experience = normalizeExperience(record.experience);
  next.effects = normalizeEffects(record.effects);
  next.followTarget = nullableNonEmptyString(record.followTarget);
  next.workChestId = nullableNonEmptyString(record.workChestId);
  next.fixedFishingSpot = nullableObject(record.fixedFishingSpot);
  next.inventoryRef = normalizeInventoryRef(record.inventoryRef);
  next.lockFishingSpot = record.lockFishingSpot === true;
  next.raidVictories =
    Number.isInteger(record.raidVictories) && (record.raidVictories as number) >= 0 ? record.raidVictories : 0;
  next.declaredOnline = record.declaredOnline === true;
  next.resumeOnRestart = record.resumeOnRestart === true;
  next.deathMark = record.deathMark === true;

  next[RECORD_VERSION_FIELD] = 2;
  return next;
}

/**
 * 相邻版本的迁移表。键为来源版本：`MIGRATION_STEPS[1]` 把 v1 变成 v2。
 *
 * 新增版本时只在这里补一行，不要改动已有项。
 */
export const MIGRATION_STEPS: Readonly<Record<number, MigrationStep>> = {
  1: v1ToV2,
};

/**
 * 逐级迁移到指定版本（供单测构造「缺步骤」场景）。
 *
 * @param input 原始记录
 * @param steps 迁移表
 * @param targetVersion 目标版本
 */
export function migrateRecordWithSteps(
  input: unknown,
  steps: Readonly<Record<number, MigrationStep>>,
  targetVersion: number
): MigrationOutcome {
  const detected = detectVersion(input);
  if (!detected.ok) {
    return {
      ok: false,
      record: undefined,
      from: detected.version,
      to: targetVersion,
      reason: detected.reason,
    };
  }

  const from = detected.version;

  if (from === targetVersion) {
    return { ok: true, record: { ...(input as Record<string, unknown>) }, from, to: from, reason: "" };
  }

  if (from > targetVersion) {
    return {
      ok: false,
      record: undefined,
      from,
      to: targetVersion,
      reason: `记录版本 ${from} 高于迁移目标 ${targetVersion}`,
    };
  }

  let current: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  let version = from;

  while (version < targetVersion) {
    const step = steps[version];
    if (typeof step !== "function") {
      return {
        ok: false,
        record: undefined,
        from,
        to: targetVersion,
        reason: `缺少从版本 ${version} 到 ${version + 1} 的迁移函数`,
      };
    }

    try {
      current = step(current);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        record: undefined,
        from,
        to: targetVersion,
        reason: `从版本 ${version} 迁移时抛错：${message}`,
      };
    }

    version += 1;
  }

  return { ok: true, record: current, from, to: version, reason: "" };
}

/**
 * 把记录逐级迁移到当前版本。
 *
 * 只做纯计算：不写盘、不改入参、不碰运行时状态。调用方负责「迁移前备份原文」与
 * 「迁移失败保留原文」。
 *
 * @param input 原始记录
 */
export function migrateRecord(input: unknown): MigrationOutcome {
  return migrateRecordWithSteps(input, MIGRATION_STEPS, CURRENT_RECORD_VERSION);
}
