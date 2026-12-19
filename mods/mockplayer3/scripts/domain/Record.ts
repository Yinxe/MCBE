// ─── BotRecord：假人档案（domain 纯逻辑） ────────────────
// 记录跨下线/重启持久存在；运行时状态在 Session（Session.ts）。
// 存储寻址一律 botId，name 只是显示属性与 mp:name:<n> 反查索引。
// 注视是租约不持久化；坐标三槽位各自带维度，朝向独立存放（bodyRotation / headRotation）。

import type { Vec3 } from "./Coords";
import type { Point } from "./Location";
import { CHUNK_LOAD_MODE } from "./ChunkLoad";
import type { ChunkLoadConfig } from "./ChunkLoad";
import type { AimResult } from "./FishingSpot";
import type { HarvestKindId } from "./HarvestRules";
import { normalizeBotName, validateBotName } from "./Identity";
import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
  validateByVersion,
} from "./RecordVersion";

// ─── 工作模式与开关 ──

/** 采集模式族：对象即模式——每种采集对象一个独立 WorkMode */
export type HarvestMode = `harvest_${HarvestKindId}`;

/** WorkMode 枚举唯一真源（目录元数据见 Catalog.ts） */
export type WorkMode =
  | "none"
  | "wander"
  | "mine"
  | "place"
  | "attack"
  | "fishing"
  | "raid"
  | "follow"
  | "vault"
  | "script"
  | HarvestMode;

/** 与 workMode 正交的独立开关 */
export interface BotSwitches {
  /** 潜行（持久化跨上下线） */
  sneaking: boolean;
  /** 死亡原地自动重生 */
  autoRespawn: boolean;
  /** 主人下线联动下线（记录级覆盖全局默认） */
  ownerDownOffline: boolean;
}

// ─── 点位与经验 ──

/**
 * 身体朝向（yaw）。
 *
 * **朝向 MUST NOT 混进坐标槽位**：坐标回答「在哪」，朝向回答「朝哪」，混在一起会让
 * 「搬一个假人」顺带改朝向、「转一个假人」顺带改坐标。参考实现把两者分开之后，
 * 出生/重生只需一次 teleport 就能同时写位置与朝向。
 */
export interface BodyRotation {
  /** 水平朝向（度，MC 角语义） */
  y: number;
}

/** 头部朝向（pitch 为主，y 与身体一致时等于身体朝向） */
export interface HeadRotation {
  /** 俯仰（度） */
  x: number;
  /** 水平朝向（度） */
  y: number;
}

/**
 * 重生点、死亡点与当前坐标共用同一个点形状 `Point`（`{x,y,z,dimensionId}`）。
 *
 * 三者 MUST 是三份独立数据，各自带维度——记录级单一维度字段无法表达
 * 「主世界挂机、重生点在下界」这种正常场景。
 */
export type RespawnPoint = Point;

/** 经验记录（等级 + 级内进度 + 累计总值；换算见 XpMath.ts） */
export interface ExperienceRecord {
  level: number;
  progress: number;
  totalXp: number;
}

/** 序列化效果（离线暂停、上线按剩余时长重施；流程性效果不入——raid 自管） */
export interface SerializedEffect {
  /** 含命名空间的效果 ID，如 "minecraft:speed" */
  id: string;
  /** 剩余时长（tick） */
  durationTicks: number;
  /** 等级（0 = I 级） */
  amplifier: number;
}

// ─── 物品仓引用 ──

/** 装备槽名（主手不进仓——持久化六槽：五甲+副手） */
export const EQUIP_SLOT_NAMES = [
  "head",
  "chest",
  "legs",
  "feet",
  "offhand",
] as const;
export type EquipSlotName = (typeof EQUIP_SLOT_NAMES)[number];

/** 主背包格数（快捷栏 9 + 主背包 27） */
export const INVENTORY_SIZE = 36;

/** 假人实体标识标签（记录 tags 真源之外的引擎级身份副本，F-07 重放/实体解析判据） */
export const BOT_MARKER_TAG = "mockplayer3:bot";

/**
 * 记录内的物品仓引用：只存区域指针。
 * 槽位绑定表独立于记录（`mp:store:bind:<botId>`），与记录覆写解耦，
 * 防记录整体覆写丢失绑定导致物品失联。
 */
export interface InventoryRef {
  /** 存储区域 ID（"维度:X:Z"）；换锚点数据按此寻址 */
  regionId: string;
}

/**
 * 物品仓绑定表（DP 键 mp:store:bind:<botId>）：格/槽 → NBT 木桶 slotId。
 * 槽位一经绑定永不漂移（空槽写 structure_void 占位保持绑定）；无 key = 未绑定。
 */
export interface StorageBinding {
  /**
   * 绑定表结构版本；旧表没有该字段，按 v1 兼容读取。
   *
   * 刻意与记录的 `recordVersion` 分开：绑定表由 ItemVault 写穿、记录经 SaveGate，
   * 两条覆写路径节奏不同，共用一个版本号会把「升级记录结构」变成「同时改绑定表格式」
   * 的隐式承诺。
   */
  bindingVersion?: number;
  /** 存储区域 ID（与 record.inventoryRef.regionId 一致，冗余存档防记录覆写期失联） */
  regionId: string;
  /** 背包格号 → slotId */
  inv: Record<string, number>;
  /** 装备槽名 → slotId */
  equip: Record<string, number>;
}

/** 当前绑定表结构版本（缺失该字段的旧表按 1 处理）。 */
export const CURRENT_BINDING_VERSION = 1;

/** 绑定表形状守卫（DP 读回 unknown 判定；损坏绑定进缓存会导致写读错槽） */
export function isBindingShape(value: unknown): value is StorageBinding {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<StorageBinding>;
  // 版本字段宽容：旧表没有它，或写着当前版本都算合法；不参与记录迁移链
  if (
    v.bindingVersion !== undefined &&
    v.bindingVersion !== CURRENT_BINDING_VERSION
  )
    return false;
  if (typeof v.regionId !== "string" || v.regionId.length === 0) return false;
  return (
    isSlotMapShape(
      v.inv,
      (k) => Number(k) >= 0 && Number(k) < INVENTORY_SIZE,
    ) &&
    isSlotMapShape(v.equip, (k) =>
      (EQUIP_SLOT_NAMES as readonly string[]).includes(k),
    )
  );
}

function isSlotMapShape(
  value: unknown,
  keyOk: (key: string) => boolean,
): value is Record<string, number> {
  if (typeof value !== "object" || value === null) return false;
  for (const [k, sid] of Object.entries(value)) {
    if (
      !keyOk(k) ||
      typeof sid !== "number" ||
      !Number.isInteger(sid) ||
      sid < 0
    )
      return false;
  }
  return true;
}

// ─── 记录本体 ──

/** 固定钓点锚（合并自 mock-player 3.1.7）：存下完整钓点数据，重上线可直接复用 */
export interface FixedFishingSpot {
  /** 所在维度 id（换维度后固定点失效，退回自动选点） */
  dimensionId: string;
  /** 钓点池键（fishingSpotKey(dimId, stand)） */
  key: string;
  /** 站位（假人落脚点） */
  stand: Vec3;
  /** 水域瞄准结果（星级 + 命中点，钓鱼原样复用） */
  aim: AimResult;
  /** 成功率（%）：沿用固定时的数值，之后的钓获回升/失败降档照常作用 */
  rate: number;
}

/**
 * 假人持久档案（DP 键 mp:bot:<botId>）。
 *
 * 结构版本见 `recordVersion`（`RecordVersion.ts` 的 `CURRENT_RECORD_VERSION`）——
 * 这是记录自己的版本，与模组包版本无关；旧记录缺该字段时按 v1 迁移。
 */
export interface BotRecord {
  /** 记录结构版本（新增记录写当前版本；缺字段的历史记录按 v1 处理） */
  recordVersion: number;
  /** 全局唯一、不复用的整数身份 */
  botId: number;
  /** 显示名（sim- 前缀），可改、不参与存储寻址 */
  name: string;
  /** 主人身份键（playerKey 口径）；null = 无主（仅管理员可管理） */
  ownerKey: string | null;
  /** 当前坐标（唯一写入口=位置改变事件的写回；自带维度） */
  position: Point;
  /** 重生点（缺省等于创建位置；只被显式设定改变，自带维度） */
  respawnPoint: Point;
  /** 死亡点（最近一次死亡的位置；从未死亡时缺省） */
  deathPoint?: Point;
  /** 身体朝向（与坐标分离存放） */
  bodyRotation: BodyRotation;
  /** 头部朝向（与坐标分离存放） */
  headRotation: HeadRotation;
  /** 常加载档位（对象形状，`{ mode }`；缺字段/非法取值一律按 `none` 读） */
  chunkLoad: ChunkLoadConfig;
  /** 工作模式（显式单选） */
  workMode: WorkMode;
  /** 正交开关组 */
  switches: BotSwitches;
  /** 业务标签真源（实体上的只是易失副本，F-07） */
  tags: string[];
  /** 物品仓引用（创建时分配 region；槽位绑定在独立键 mp:store:bind:<botId>） */
  inventoryRef: InventoryRef;
  /** 经验快照（下线/死亡时点） */
  experience: ExperienceRecord;
  /** 效果快照（旧记录缺失 = 无效果） */
  effects: SerializedEffect[];
  /** 跟随目标玩家键（workMode=follow 时的关系持久化） */
  followTarget: string | null;
  /** 工作箱绑定（mp:wchest 注册表条目 id；null=未绑定。每假人最多绑一箱，多假人可共用同一箱；换绑即覆写） */
  workChestId: string | null;
  /** 固定钓点（合并自 mock-player 3.1.7）：设定后自动钓鱼只用该点、不再自动换点，
   *  跨上线沿用；null/缺省 = 照常自动选点 */
  fixedFishingSpot: FixedFishingSpot | null;
  /** 一次性请求：下一次选到钓点时把它记为固定钓点（由命令置位，能力消费后清空） */
  lockFishingSpot: boolean;
  /** 劫掠累计胜场（跨会话/重启持久累计；非劫掠假人恒 0） */
  raidVictories: number;
  /** 在线声明（启动对账归一依据）；唯一写者=上线/下线管线，运行时权威在状态机 */
  declaredOnline: boolean;
  /**
   * 重启后是否要把这个假人恢复上线。
   * true=因重启/玩家离开/死亡等非人为原因掉线，下次进游戏自动拉回；
   * false=玩家主动下线（/mp:offline、面板下线按钮），尊重玩家意愿，重启后保持离线。
   */
  resumeOnRestart: boolean;
  /** 离线死亡标注（autoRespawn=false 死亡转离线时置真，仅展示/上线提示用，不参与状态机） */
  deathMark: boolean;
  /** 创建/更新时间戳（ms） */
  createdAt: number;
  updatedAt: number;
}

/** 创建记录入参（除 botId/name 外的初始态） */
export interface NewRecordParams {
  botId: number;
  rawName: string;
  ownerKey: string | null;
  /** 生成位置（自带维度）；同时作为当前坐标与重生点的初值 */
  position: Point;
  /** 生成朝向（身体 yaw 与头部 pitch；缺省朝正南且平视） */
  bodyYaw?: number;
  headPitch?: number;
  regionId: string;
  now: number;
  /** 常加载档位（缺省 `none`；表单入口在调用方传 `inherit57`） */
  chunkLoadMode?: string;
}

/**
 * 新建记录（含名字规范化与默认值；不校验配额/占用——由管线负责）。
 * @param params - 初始态
 * @returns 记录与名字校验错误（错误串或 undefined）；有错时记录仍返回（调用方判错丢弃）
 */
export function createRecord(params: NewRecordParams): {
  record: BotRecord;
  nameError?: string;
} {
  const name = normalizeBotName(params.rawName);
  const yaw =
    typeof params.bodyYaw === "number" && Number.isFinite(params.bodyYaw)
      ? params.bodyYaw
      : 0;
  const pitch =
    typeof params.headPitch === "number" && Number.isFinite(params.headPitch)
      ? params.headPitch
      : 0;
  const record: BotRecord = {
    [RECORD_VERSION_FIELD]: CURRENT_RECORD_VERSION,
    botId: params.botId,
    name,
    ownerKey: params.ownerKey,
    // 当前坐标与重生点都以生成位置初始化；死亡点留空（从未死亡，编造一个值是错的）
    position: { ...params.position },
    respawnPoint: { ...params.position },
    bodyRotation: { y: yaw },
    headRotation: { x: pitch, y: yaw },
    chunkLoad: { mode: params.chunkLoadMode ?? CHUNK_LOAD_MODE.NONE },
    workMode: "none",
    switches: { sneaking: false, autoRespawn: false, ownerDownOffline: false },
    tags: [],
    inventoryRef: { regionId: params.regionId },
    experience: { level: 0, progress: 0, totalXp: 0 },
    effects: [],
    followTarget: null,
    workChestId: null,
    fixedFishingSpot: null,
    lockFishingSpot: false,
    raidVictories: 0,
    declaredOnline: false,
    resumeOnRestart: false,
    deathMark: false,
    createdAt: params.now,
    updatedAt: params.now,
  };
  return { record, nameError: validateBotName(name) };
}

/**
 * 记录不变量校验：按**当前记录版本**的字段表精确执行（写前与读盘共用同一张表）。
 *
 * 校验失败返回中文错误串（多条用「；」连接），通过返回 undefined。
 * @param record - 待校验记录
 */
export function validateRecord(record: BotRecord): string | undefined {
  const checked = validateByVersion(record, CURRENT_RECORD_VERSION);
  return checked.ok ? undefined : checked.errors.join("；");
}
