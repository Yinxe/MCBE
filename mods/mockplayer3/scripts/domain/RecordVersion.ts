// ─── 记录结构版本：版本号、按版本字段表、版本判定与校验（零游戏依赖，Node 可测） ──
// 版本号只描述「一条假人记录的结构」，与模组包版本（package.json / manifest header.version）
// 无关，也与其它数据域（绑定表 bindingVersion、配置 workModePolicyVersion）互不相干——
// 合并会让「改记录结构」变成「同时改另两套格式」的隐式承诺。
//
// **为什么按版本独立维护字段表，而不是写一个宽松校验器**：宽松校验器只能「允许新字段缺失」，
// 结果是每个版本的必填约束被永久放宽，「必填」在旧记录上永远不成立，新增字段的正确性无从
// 保证。按版本独立后，v1 记录必须满足 v1 的规则，v2 记录必须满足 v2 的规则。
//
// 已发布的版本项只准追加、不准改写：它们是历史事实，改了就失去校验意义。

import { isKnownMode } from "./Catalog";
import { checkChunkLoad } from "./ChunkLoad";
import { validateBotName } from "./Identity";

/** 当前记录结构版本。新增一版时 +1，并在 RecordMigrate 里补一条「上一版 → 新版」迁移。 */
export const CURRENT_RECORD_VERSION = 3;

/** 版本号字段名。 */
export const RECORD_VERSION_FIELD = "recordVersion";

/** 单字段校验：返回中文错误串，通过则返回空串。 */
type FieldCheck = (value: unknown) => string;

/** 一个版本的结构定义。 */
export interface RecordVersionSpec {
  /** 允许缺失的字段（旧记录确实可能没有）。 */
  readonly optional: ReadonlySet<string>;
  /** 该版本必须不存在的字段（已被合并/移除）。 */
  readonly forbidden: ReadonlySet<string>;
  /** 字段名 → 校验函数。 */
  readonly fields: Readonly<Record<string, FieldCheck>>;
}

// ─── 基础形状 ──

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 坏值的人读描述：只给类型与短值，避免把整条记录打进日志。 */
function describe(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "string")
    return value.length > 40
      ? `${JSON.stringify(value.slice(0, 40))}…`
      : JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (Array.isArray(value)) return `数组(${value.length})`;
  return "对象";
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function checkFiniteNumber(value: unknown, label: string): string {
  return isFiniteNumber(value)
    ? ""
    : `${label} 必须是有限数值，收到 ${describe(value)}`;
}

function checkNonEmptyString(value: unknown, label: string): string {
  return typeof value === "string" && value.length > 0
    ? ""
    : `${label} 必须是非空字符串，收到 ${describe(value)}`;
}

/** 家点形状：位置 + 身体朝向（HomePoint） */
function checkHomePoint(value: unknown, label: string): string {
  if (!isPlainObject(value))
    return `${label} 必须是对象，收到 ${describe(value)}`;
  const position = value.position;
  if (!isPlainObject(position))
    return `${label}.position 必须是对象，收到 ${describe(position)}`;
  for (const axis of ["x", "y", "z"] as const) {
    const error = checkFiniteNumber(
      position[axis],
      `${label}.position.${axis}`,
    );
    if (error) return error;
  }
  for (const angle of ["yaw", "pitch"] as const) {
    const error = checkFiniteNumber(value[angle], `${label}.${angle}`);
    if (error) return error;
  }
  return "";
}

/** 重生点形状：家点 + 维度（RespawnPoint） */
function checkRespawnPointShape(value: unknown, label: string): string {
  const homeError = checkHomePoint(value, label);
  if (homeError) return homeError;
  return checkNonEmptyString(
    (value as Record<string, unknown>).dimensionId,
    `${label}.dimensionId`,
  );
}

function checkNullValue(value: unknown): string {
  return value === null ? "" : `必须是 null，收到 ${describe(value)}`;
}

function checkBoolean(value: unknown, label: string): string {
  return typeof value === "boolean"
    ? ""
    : `${label} 必须是布尔值，收到 ${describe(value)}`;
}

function checkStringArray(value: unknown, label: string): string {
  if (!Array.isArray(value))
    return `${label} 必须是数组，收到 ${describe(value)}`;
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string")
      return `${label}[${index}] 必须是字符串，收到 ${describe(item)}`;
  }
  return "";
}

// ─── 字段校验器 ──

/**
 * 放行：字段由 `v1 → v2` 迁移负责归一，v1 表不判内容。
 *
 * v1 时代这些字段带着后来被 `sanitize()` 就地修补的脏值（`workMode: "harvest"`、
 * `raidVictories: -1`、`workChestId: ""`、坏 `effects` 条目…）。若这里把它们判非法，
 * 迁移就永远走不到最需要修的那批记录——历史表会把机制自己的修复对象挡在门外。
 */
function acceptRepairedBy(): string {
  return "";
}

function checkBotId(value: unknown): string {
  return Number.isInteger(value) && (value as number) >= 1
    ? ""
    : `botId 必须是正整数，收到 ${describe(value)}`;
}

function checkName(value: unknown): string {
  if (typeof value !== "string")
    return `name 必须是字符串，收到 ${describe(value)}`;
  return validateBotName(value) ?? "";
}

function checkOwnerKey(value: unknown): string {
  if (value === null) return "";
  if (typeof value === "string" && value.length > 0) return "";
  return `ownerKey 必须是非空字符串或 null，收到 ${describe(value)}`;
}

function checkDimensionId(value: unknown): string {
  return checkNonEmptyString(value, "dimensionId");
}

function checkHome(value: unknown): string {
  return checkHomePoint(value, "home");
}

function checkRespawnPoint(value: unknown): string {
  if (value === null) return "";
  return checkRespawnPointShape(value, "respawnPoint");
}

function checkWorkMode(value: unknown): string {
  return isKnownMode(value)
    ? ""
    : `workMode 必须是目录内模式 id，收到 ${describe(value)}`;
}

/** v2 的开关组：三个开关齐全（迁移动手补齐）。 */
function checkSwitchesV2(value: unknown): string {
  if (!isPlainObject(value))
    return `switches 必须是对象，收到 ${describe(value)}`;
  for (const key of ["sneaking", "autoRespawn", "ownerDownOffline"] as const) {
    const error = checkBoolean(value[key], `switches.${key}`);
    if (error) return error;
  }
  return "";
}

function checkTags(value: unknown): string {
  return checkStringArray(value, "tags");
}

function checkInventoryRef(value: unknown): string {
  if (!isPlainObject(value))
    return `inventoryRef 必须是对象，收到 ${describe(value)}`;
  return checkNonEmptyString(value.regionId, "inventoryRef.regionId");
}

function checkExperience(value: unknown): string {
  if (!isPlainObject(value))
    return `experience 必须是对象，收到 ${describe(value)}`;
  for (const key of ["level", "progress", "totalXp"] as const) {
    const error = checkFiniteNumber(value[key], `experience.${key}`);
    if (error) return error;
  }
  return "";
}

function checkEffects(value: unknown): string {
  if (!Array.isArray(value))
    return `effects 必须是数组，收到 ${describe(value)}`;
  for (const [index, item] of value.entries()) {
    if (!isPlainObject(item))
      return `effects[${index}] 必须是对象，收到 ${describe(item)}`;
    const idError = checkNonEmptyString(item.id, `effects[${index}].id`);
    if (idError) return idError;
    for (const key of ["durationTicks", "amplifier"] as const) {
      const error = checkFiniteNumber(item[key], `effects[${index}].${key}`);
      if (error) return error;
    }
  }
  return "";
}

function checkNullableString(value: unknown, label: string): string {
  if (value === null) return "";
  if (typeof value === "string" && value.length > 0) return "";
  return `${label} 必须是非空字符串或 null，收到 ${describe(value)}`;
}

function checkNullableObject(value: unknown, label: string): string {
  if (value === null) return "";
  return isPlainObject(value)
    ? ""
    : `${label} 必须是对象或 null，收到 ${describe(value)}`;
}

function checkNullableRespawnPoint(value: unknown): string {
  return checkRespawnPoint(value);
}

function checkLockFishingSpot(value: unknown): string {
  return checkBoolean(value, "lockFishingSpot");
}

function checkRaidVictories(value: unknown): string {
  return Number.isInteger(value) && (value as number) >= 0
    ? ""
    : `raidVictories 必须是非负整数，收到 ${describe(value)}`;
}

function checkDeclaredOnline(value: unknown): string {
  return checkBoolean(value, "declaredOnline");
}

function checkResumeOnRestart(value: unknown): string {
  return checkBoolean(value, "resumeOnRestart");
}

function checkDeathMark(value: unknown): string {
  return checkBoolean(value, "deathMark");
}

function checkCreatedAt(value: unknown): string {
  return checkFiniteNumber(value, "createdAt");
}

function checkUpdatedAt(value: unknown): string {
  return checkFiniteNumber(value, "updatedAt");
}

function checkRecordVersionV2(value: unknown): string {
  return value === 2
    ? ""
    : `${RECORD_VERSION_FIELD} 必须为 2，收到 ${describe(value)}`;
}

// ─── v3 新增校验器：三个坐标槽位与朝向 ──

/** 自带维度的点：三轴有限数 + 非空维度。小数必须合法（精确站位） */
function checkPoint(value: unknown, label: string): string {
  if (!isPlainObject(value))
    return `${label} 必须是对象，收到 ${describe(value)}`;
  for (const axis of ["x", "y", "z"] as const) {
    const error = checkFiniteNumber(value[axis], `${label}.${axis}`);
    if (error) return error;
  }
  return checkNonEmptyString(value.dimensionId, `${label}.dimensionId`);
}

/** 身体朝向 */
function checkBodyRotation(value: unknown): string {
  if (!isPlainObject(value))
    return `bodyRotation 必须是对象，收到 ${describe(value)}`;
  return checkFiniteNumber(value.y, "bodyRotation.y");
}

/** 头部朝向 */
function checkHeadRotation(value: unknown): string {
  if (!isPlainObject(value))
    return `headRotation 必须是对象，收到 ${describe(value)}`;
  for (const axis of ["x", "y"] as const) {
    const error = checkFiniteNumber(value[axis], `headRotation.${axis}`);
    if (error) return error;
  }
  return "";
}

function checkChunkLoadField(value: unknown): string {
  return checkChunkLoad(value);
}

function checkRecordVersionV3(value: unknown): string {
  return value === 3
    ? ""
    : `${RECORD_VERSION_FIELD} 必须为 3，收到 ${describe(value)}`;
}

// ─── 各版本的字段定义 ──

/**
 * 各版本的结构定义。新增版本时**追加一项**，不改动已有项。
 *
 * v1 = 引入版本号之前已发布的结构：没有 `recordVersion`；`switches` 可能缺 `ownerDownOffline`；
 * `experience` / `effects` / 若干后加字段可能整块缺失。它的字段表**只约束迁移不负责修复的
 * 结构字段**（身份、家点、标签、时间戳），迁移要归一的字段一律放行——否则「历史表」会挡住
 * 迁移自己的修复对象（见 `acceptRepairedBy`）。
 * v2 = 当前结构：版本号在案、字段齐全、`harvestKind` 已折进 `workMode` 且不得残留。
 */
export const RECORD_VERSION_FIELDS: Readonly<
  Record<number, RecordVersionSpec>
> = {
  1: {
    optional: new Set([
      "ownerKey",
      "respawnPoint",
      "switches",
      "experience",
      "effects",
      "followTarget",
      "workChestId",
      "fixedFishingSpot",
      "lockFishingSpot",
      "raidVictories",
      "declaredOnline",
      "resumeOnRestart",
      "deathMark",
      "harvestKind",
    ]),
    forbidden: new Set<string>(),
    fields: {
      // 迁移不负责修复的结构字段：v1 自己就必须是合法的
      botId: checkBotId,
      name: checkName,
      dimensionId: checkDimensionId,
      home: checkHome,
      tags: checkTags,
      inventoryRef: checkInventoryRef,
      createdAt: checkCreatedAt,
      updatedAt: checkUpdatedAt,
      // 迁移负责归一的字段：内容一律放行（见 acceptRepairedBy 的说明）
      ownerKey: acceptRepairedBy,
      respawnPoint: acceptRepairedBy,
      workMode: acceptRepairedBy,
      switches: acceptRepairedBy,
      experience: acceptRepairedBy,
      effects: acceptRepairedBy,
      followTarget: acceptRepairedBy,
      workChestId: acceptRepairedBy,
      fixedFishingSpot: acceptRepairedBy,
      lockFishingSpot: acceptRepairedBy,
      raidVictories: acceptRepairedBy,
      declaredOnline: acceptRepairedBy,
      resumeOnRestart: acceptRepairedBy,
      deathMark: acceptRepairedBy,
      harvestKind: acceptRepairedBy,
    },
  },

  2: {
    optional: new Set<string>(),
    forbidden: new Set(["harvestKind"]),
    fields: {
      [RECORD_VERSION_FIELD]: checkRecordVersionV2,
      botId: checkBotId,
      name: checkName,
      ownerKey: checkOwnerKey,
      dimensionId: checkDimensionId,
      home: checkHome,
      respawnPoint: checkNullableRespawnPoint,
      workMode: checkWorkMode,
      switches: checkSwitchesV2,
      tags: checkTags,
      inventoryRef: checkInventoryRef,
      experience: checkExperience,
      effects: checkEffects,
      followTarget: (value) => checkNullableString(value, "followTarget"),
      workChestId: (value) => checkNullableString(value, "workChestId"),
      fixedFishingSpot: (value) =>
        checkNullableObject(value, "fixedFishingSpot"),
      lockFishingSpot: checkLockFishingSpot,
      raidVictories: checkRaidVictories,
      declaredOnline: checkDeclaredOnline,
      resumeOnRestart: checkResumeOnRestart,
      deathMark: checkDeathMark,
      createdAt: checkCreatedAt,
      updatedAt: checkUpdatedAt,
    },
  },

  /**
   * v3 = v2 + 坐标模型替换 + 常加载档位。
   *
   * **v3 引入的两处改动**：
   * - 三个自带维度的点（`position` / `respawnPoint` / `deathPoint?`）取代家点与记录级维度；
   *   朝向从坐标槽位里剥离成 `bodyRotation` / `headRotation`。
   * - `chunkLoad` 为必填对象（`{ mode }`），半径由档位名承载，不得另立字段。
   *
   * **v3 必须没有 `home` 与记录级 `dimensionId`**：两者被禁止出现，否则「同一事实两个
   * 存放处」成立，读写方迟早读到不同的值。
   */
  3: {
    optional: new Set(["deathPoint"]),
    forbidden: new Set(["home", "dimensionId", "harvestKind"]),
    fields: {
      [RECORD_VERSION_FIELD]: checkRecordVersionV3,
      botId: checkBotId,
      name: checkName,
      ownerKey: checkOwnerKey,
      position: (value) => checkPoint(value, "position"),
      respawnPoint: (value) => checkPoint(value, "respawnPoint"),
      deathPoint: (value) => checkPoint(value, "deathPoint"),
      bodyRotation: checkBodyRotation,
      headRotation: checkHeadRotation,
      chunkLoad: checkChunkLoadField,
      workMode: checkWorkMode,
      switches: checkSwitchesV2,
      tags: checkTags,
      inventoryRef: checkInventoryRef,
      experience: checkExperience,
      effects: checkEffects,
      followTarget: (value) => checkNullableString(value, "followTarget"),
      workChestId: (value) => checkNullableString(value, "workChestId"),
      fixedFishingSpot: (value) =>
        checkNullableObject(value, "fixedFishingSpot"),
      lockFishingSpot: checkLockFishingSpot,
      raidVictories: checkRaidVictories,
      declaredOnline: checkDeclaredOnline,
      resumeOnRestart: checkResumeOnRestart,
      deathMark: checkDeathMark,
      createdAt: checkCreatedAt,
      updatedAt: checkUpdatedAt,
    },
  },
};

// ─── 版本判定 ──

/** 版本判定结果。`tooNew` 表示记录由更高版本的模组写入（降级场景）。 */
export interface VersionDetection {
  ok: boolean;
  version: number;
  tooNew: boolean;
  reason: string;
}

/**
 * 判定记录的结构版本。
 *
 * 缺 `recordVersion` = 引入版本号之前的历史记录 → v1。
 *
 * @param record 读盘解析后的原始值
 */
export function detectVersion(record: unknown): VersionDetection {
  if (!isPlainObject(record)) {
    return {
      ok: false,
      version: 0,
      tooNew: false,
      reason: `记录必须是对象，收到 ${describe(record)}`,
    };
  }

  const raw = record[RECORD_VERSION_FIELD];

  // 缺字段 = 引入版本号之前的历史记录
  if (raw === undefined) {
    return { ok: true, version: 1, tooNew: false, reason: "" };
  }

  if (!Number.isInteger(raw) || (raw as number) < 1) {
    return {
      ok: false,
      version: 0,
      tooNew: false,
      reason: `${RECORD_VERSION_FIELD} 必须是正整数，收到 ${describe(raw)}`,
    };
  }

  if ((raw as number) > CURRENT_RECORD_VERSION) {
    return {
      ok: false,
      version: raw as number,
      tooNew: true,
      reason: `记录版本 ${raw} 高于当前支持的 ${CURRENT_RECORD_VERSION}`,
    };
  }

  return { ok: true, version: raw as number, tooNew: false, reason: "" };
}

/** 是否需要迁移：历史版本（缺字段或低于当前）为真；等于当前、过新与非法为假。 */
export function needsMigration(record: unknown): boolean {
  const detected = detectVersion(record);
  return detected.ok && detected.version < CURRENT_RECORD_VERSION;
}

// ─── 按版本校验 ──

export interface VersionValidation {
  ok: boolean;
  errors: string[];
}

/**
 * 用指定版本**自己的**字段表精确校验，不放宽旧版约束。
 *
 * @param record 待校验值
 * @param version 版本号（由 `detectVersion` 得到，不要猜）
 */
export function validateByVersion(
  record: unknown,
  version: number,
): VersionValidation {
  const spec = RECORD_VERSION_FIELDS[version];
  if (!spec) return { ok: false, errors: [`未知记录版本：${version}`] };

  if (!isPlainObject(record)) {
    return { ok: false, errors: [`记录必须是对象，收到 ${describe(record)}`] };
  }

  const errors: string[] = [];

  for (const field of spec.forbidden) {
    if (record[field] !== undefined)
      errors.push(`${field} 不应存在于 v${version} 记录（已被合并或移除）`);
  }

  for (const [field, check] of Object.entries(spec.fields)) {
    const present = record[field] !== undefined;
    if (!present) {
      if (!spec.optional.has(field)) errors.push(`${field} 缺失`);
      continue;
    }
    const error = check(record[field]);
    if (error) errors.push(error);
  }

  return { ok: errors.length === 0, errors };
}
