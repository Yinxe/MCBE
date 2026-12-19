// ─── 记录结构迁移链（零游戏依赖，Node 可测） ──────────────────────
// 只写「相邻版本对」的迁移：从 v 到当前版本按 v→v+1 逐级串起来。
// 为每一对「旧版本 → 当前版本」单写一个函数的组合数按版本数平方增长，逐级串联只需在
// 新增版本时补一个函数。
//
// 迁移是纯函数：输入一条记录，输出一条新记录，**不改传入对象**——调用方在迁移失败时
// 仍需持有原文做「保留原键」的兜底。

import { normalizeStoredWorkMode } from "./Catalog";
import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
  detectVersion,
} from "./RecordVersion";
import { CHUNK_LOAD_MODE } from "./ChunkLoad";

/** 单级迁移函数：接收上一版记录，返回新版记录。 */
export type MigrationStep = (
  record: Record<string, unknown>,
) => Record<string, unknown>;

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
function normalizeEffects(
  raw: unknown,
): Array<{ id: string; durationTicks: number; amplifier: number }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ id: string; durationTicks: number; amplifier: number }> =
    [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    if (typeof item.id !== "string" || item.id.length === 0) continue;
    if (!isFiniteNumber(item.durationTicks) || !isFiniteNumber(item.amplifier))
      continue;
    out.push({
      id: item.id,
      durationTicks: item.durationTicks,
      amplifier: item.amplifier,
    });
  }
  return out;
}

/** 物品仓引用：区域 id 必须是字符串（v1 已要求该字段存在，这里只做防御性归一）。 */
function normalizeInventoryRef(raw: unknown): Record<string, unknown> {
  if (
    isPlainObject(raw) &&
    typeof raw.regionId === "string" &&
    raw.regionId.length > 0
  )
    return raw;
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
  if (typeof raw.dimensionId !== "string" || raw.dimensionId.length === 0)
    return null;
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
    Number.isInteger(record.raidVictories) &&
    (record.raidVictories as number) >= 0
      ? record.raidVictories
      : 0;
  next.declaredOnline = record.declaredOnline === true;
  next.resumeOnRestart = record.resumeOnRestart === true;
  next.deathMark = record.deathMark === true;

  next[RECORD_VERSION_FIELD] = 2;
  return next;
}

/** 把任意值归一成「自带维度的点」；坐标不全时返回 undefined */
function pointFrom(
  position: unknown,
  dimensionId: unknown,
): Record<string, unknown> | undefined {
  if (!isPlainObject(position)) return undefined;
  const { x, y, z } = position;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z))
    return undefined;
  if (typeof dimensionId !== "string" || dimensionId.length === 0)
    return undefined;
  return { x, y, z, dimensionId };
}

/**
 * v2 → v3 的第一半：坐标模型替换。
 *
 * 旧结构是「家点（位置 + 朝向）+ 记录级维度 + 带朝向的重生点」，新结构是三个彼此独立、
 * 各自带维度的点，朝向独立存放。逐条映射：
 *
 * - 当前坐标 ← 家点位置 + 记录级维度
 * - 重生点 ← 旧重生点的位置与它自己的维度；缺失时回落到当前坐标
 * - 死亡点 ← **留空**：旧结构里没有可信死亡位置，编造一个值会让玩家看到
 *   一个来历不明的死亡点
 * - 身体/头部朝向 ← 家点的 yaw/pitch（旧重生点自带的朝向无处安放，
 *   参考实现同样只保留记录级一对朝向）
 *
 * **纯函数，不改输入**：迁移失败时调用方仍需持有原文。
 *
 * @param record v2 记录
 */
export function migrateCoordinates(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};

  // 逐字段复制，不修改原对象；home 与 dimensionId 是被替换掉的旧字段，不再保留
  for (const [key, value] of Object.entries(record)) {
    if (key === "home" || key === "dimensionId") continue;
    next[key] = value;
  }

  const home = isPlainObject(record.home) ? record.home : {};
  const homePosition = pointFrom(home.position, record.dimensionId);

  // **缺家点必须判失败，不得编造坐标**：填一个 (0,0,0) 等于把假人搬到世界原点，而玩家
  // 看到的是「假人位置莫名其妙」——比「这条记录读不出来」更难排查。抛错会被迁移链捕获
  // 并转成「从版本 2 迁移时抛错：…」，原文保持不动（失败保留原文是既有纪律）
  if (!homePosition) {
    throw new Error("坐标缺失：家点损坏或缺失，无法构成当前坐标");
  }
  next.position = homePosition;

  const oldRespawn = isPlainObject(record.respawnPoint)
    ? record.respawnPoint
    : undefined;
  next.respawnPoint = (oldRespawn
    ? pointFrom(oldRespawn.position, oldRespawn.dimensionId)
    : undefined) ?? { ...(next.position as Record<string, unknown>) };

  // 死亡点留空：v2 从未记录过可信的死亡位置
  delete next.deathPoint;

  const yaw = isFiniteNumber(home.yaw) ? home.yaw : 0;
  const pitch = isFiniteNumber(home.pitch) ? home.pitch : 0;
  next.bodyRotation = { y: yaw };
  next.headRotation = { x: pitch, y: yaw };

  return next;
}

/**
 * v2 → v3 的第二半：补常加载档位。
 *
 * **补 `none` 而不是补 `weak`**：升级后没有人替玩家做过选择，不加载是唯一不需要事后
 * 解释的起点；补成会加载的档位等于替玩家决定了资源占用。
 *
 * @param record 已迁移坐标结构的记录
 */
export function addChunkLoad(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...record };
  next.chunkLoad = { mode: CHUNK_LOAD_MODE.NONE };
  return next;
}

/** v2 → v3：两半串联，版本号最后落 */
function v2ToV3(record: Record<string, unknown>): Record<string, unknown> {
  const next = addChunkLoad(migrateCoordinates(record));
  next[RECORD_VERSION_FIELD] = 3;
  return next;
}

/**
 * 相邻版本的迁移表。键为来源版本：`MIGRATION_STEPS[1]` 把 v1 变成 v2。
 *
 * 新增版本时只在这里补一行，不要改动已有项。
 */
export const MIGRATION_STEPS: Readonly<Record<number, MigrationStep>> = {
  1: v1ToV2,
  2: v2ToV3,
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
  targetVersion: number,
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
    return {
      ok: true,
      record: { ...(input as Record<string, unknown>) },
      from,
      to: from,
      reason: "",
    };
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

  let current: Record<string, unknown> = {
    ...(input as Record<string, unknown>),
  };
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
