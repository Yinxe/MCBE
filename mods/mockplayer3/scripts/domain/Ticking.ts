// ─── ticking 伴生实体的纯逻辑（domain） ───────────────────────────
// 存在性判定、标签派生与解析、孤儿判定、半径一致性、收敛、传送门方块与 AABB 相交。
// 零游戏依赖，Node 可测。
//
// **本文件的定位是「唯一判定来源」**：心跳对账、生命周期出口、传送封装三处都需要
// 回答「这个假人现在该不该有 ticking、该不该合体、在哪」。若三处各自判断，规则会
// 慢慢漂移——某次改动只更新了一处，表现为「有一只没删掉」或「有一只没生成」，而这类
// 缺陷只在特定操作序列下出现，极难复现。因此判定收敛为一个纯函数 `tickingPlanOf`，
// 三个消费点 MUST 只调它。
//
// 移植自参考实现 core/ticking.js，判据与其实测依据一并保留。
//
// 对应规格：mockplayer3-ticking-entity、mockplayer3-ticking-body。

/**
 * 假人状态（本仓 LifecycleState 收窄后的四态）。
 *
 * | 本仓状态 | 本文件状态 | 判据 |
 * | --- | --- | --- |
 * | `SPAWNING` | `ONLINE_MISSING_ENTITY` | 实体尚未生成，生成会被「位置不可读」延后 |
 * | `RESTORING` | `ONLINE_ALIVE` | 实体已存在且可用，只是物品在恢复；ticking 不碰物品 |
 * | `ACTIVE` / `WORKING` | `ONLINE_ALIVE` | — |
 * | `DYING` | `ONLINE_DEAD` | 存在但必须解体、停在死亡点 |
 * | `OFFLINE` / `REGISTERED` / `DELETED` | `OFFLINE` | 无实体、无有效在线声明 |
 */
export const TICKING_PLAYER_STATE = {
  /** 在线且存活 */
  ONLINE_ALIVE: "online-alive",
  /** 在线但已死亡，等待重生 */
  ONLINE_DEAD: "online-dead",
  /** 在线但实体未加载 */
  ONLINE_MISSING_ENTITY: "online-missing-entity",
  /** 离线 */
  OFFLINE: "offline",
} as const;

export type TickingPlayerState =
  (typeof TICKING_PLAYER_STATE)[keyof typeof TICKING_PLAYER_STATE];

/**
 * ticking 应处于的位置语义。
 *
 * 只有 {@link tickingPlanOf} 会产出这些值；引擎适配层据此决定把实体放在哪里，
 * 不自己解释状态。
 */
export const TICKING_LOCATION = {
  /** 不需要位置（不该存在） */
  NONE: "none",
  /** 假人所在位置（座位派生） */
  PLAYER: "player",
  /** 死亡点（死亡窗口内固定在死亡点） */
  DEATH_POINT: "deathPoint",
} as const;

export type TickingLocation =
  (typeof TICKING_LOCATION)[keyof typeof TICKING_LOCATION];

/**
 * ticking 实体标识。
 *
 * **标签前缀 MUST 与假人身份标签区分开**：假人身份标签是 `mockplayer3:bot`，
 * ticking 用 `mockplayer3:ticking`。共用前缀会让 ticking 被「按身份标签筛实体的
 * 多重实体收敛」当作多余实体删掉。
 */
export const TICKING_ENTITY_ID = "mockplayer3:ticking";

/** ticking 的家族标记标签，用于「筛出全部 ticking」 */
export const TICKING_TAG = "mockplayer3:ticking";

/** 主人标签前缀。完整形态：`mockplayer3:ticking_<botId>_r<半径>` */
export const TICKING_OWNER_PREFIX = "mockplayer3:ticking_";

/**
 * 构造 ticking 的主人标签（含半径）。
 *
 * **半径为什么进标签**：脚本没有任何接口能读回 ticking 的加载半径（`tick_world`
 * 不在 `EntityComponentTypes` 里），而心跳必须能回答「这只 ticking 的半径是否与记录
 * 里的档位一致」。把半径写进标签后，这个一致性检查退化成一次字符串比较，且**重启后
 * 仍然有效**——这是内存映射做不到的。
 *
 * @param botId 假人身份
 * @param radius 加载半径（2~6）
 * @returns 标签；参数非法时返回空串
 */
export function tickingTagOf(botId: number, radius: number): string {
  if (!Number.isInteger(botId) || botId < 1) return "";
  if (!Number.isInteger(radius) || radius < 2 || radius > 6) return "";
  return `${TICKING_OWNER_PREFIX}${botId}_r${radius}`;
}

/**
 * 解析 ticking 的主人标签。
 *
 * 与 {@link tickingTagOf} 互逆。**必须容错**：标签可能来自其他包、旧版本或玩家手动
 * 添加，解析失败返回 `undefined` 而不是抛错——一个坏标签不应该让整次孤儿清理中断。
 *
 * @param tag 待解析标签
 */
export function parseTickingTag(
  tag: unknown,
): { botId: number; radius: number } | undefined {
  if (typeof tag !== "string") return undefined;
  if (!tag.startsWith(TICKING_OWNER_PREFIX)) return undefined;

  const rest = tag.slice(TICKING_OWNER_PREFIX.length);
  // 半径在末尾，形如 `_r4`；用 `_r` 后缀定位是唯一可靠的切分方式
  const match = rest.match(/^(\d+)_r([2-6])$/u);
  if (!match) return undefined;

  const botId = Number.parseInt(match[1]!, 10);
  const radius = Number.parseInt(match[2]!, 10);
  if (!Number.isSafeInteger(botId) || botId < 1) return undefined;

  return { botId, radius };
}

/** 从一组标签里找出 ticking 的主人信息 */
export function ownerOfTags(
  tags: readonly string[] | undefined,
): { botId: number; radius: number } | undefined {
  if (!Array.isArray(tags)) return undefined;
  for (const tag of tags) {
    const parsed = parseTickingTag(tag);
    if (parsed) return parsed;
  }
  return undefined;
}

/**
 * 判定一个实体标签集合是否属于 ticking。
 *
 * **只认本模组的标记标签**，不认家族名或类型名：类型名可能被其他包复用，而
 * `mockplayer3:ticking` 是本模组独占的命名空间。
 */
export function isTickingTags(tags: readonly string[] | undefined): boolean {
  return Array.isArray(tags) && tags.includes(TICKING_TAG);
}

/** ticking 计划 */
export interface TickingPlan {
  shouldExist: boolean;
  shouldMount: boolean;
  location: TickingLocation;
}

/**
 * 计算一个假人此刻的 ticking 计划。
 *
 * **这是本能力的唯一真值表实现**。输入覆盖全部判定维度，缺一个维度就会迫使某个
 * 消费点自己补判断：
 *
 * | 输入 | 取值 | 决定什么 |
 * | --- | --- | --- |
 * | 假人状态 | 离线 / 在线存活 / 在线待重生 / 在线实体缺失 | 存在性与合体 |
 * | 档位是否需要 ticking | 是 / 否 | 存在性 |
 * | 是否处于传送窗口 | 是 / 否 | 合体（不决定存在性） |
 *
 * **半径不进这个函数**：半径只决定「生成时用什么参数」与「现有实体是否要重建」，
 * 不决定「该不该存在」。混进来会让「半径 3 → 半径 5」被误判成「不该存在 → 该存在」
 * 的两次跳变，而它实际是同一层的替换。
 *
 * 真值表：
 *
 * | 状态 | 要 ticking | 应存在 | 合体 | 位置 |
 * | --- | --- | --- | --- | --- |
 * | 离线 | 任意 | 否 | — | — |
 * | 在线存活 | 是 | 是 | 是 | 假人位置 |
 * | 在线存活 | 否 | 否 | — | — |
 * | 在线待重生 | 是 | 是 | **否** | 死亡点 |
 * | 在线待重生 | 否 | 否 | — | — |
 * | 在线实体缺失 | 是 | 是 | 是 | 假人位置 |
 * | 任意 + 传送窗口 | 是 | 是 | **否** | 假人位置 |
 */
export function tickingPlanOf(input?: {
  state?: string;
  wantsTicking?: boolean;
  inTeleportWindow?: boolean;
}): TickingPlan {
  const state = input?.state;
  const wantsTicking = input?.wantsTicking === true;
  const inTeleportWindow = input?.inTeleportWindow === true;

  const absent: TickingPlan = {
    shouldExist: false,
    shouldMount: false,
    location: TICKING_LOCATION.NONE,
  };

  // 档位不需要 ticking 时不存在，与状态无关
  if (!wantsTicking) return absent;

  // 离线（含销毁）：不存在。这是「先有假人在线、再有 ticking」的落点
  if (state === TICKING_PLAYER_STATE.OFFLINE) return absent;

  // 未知状态按「不该存在」处理：宁可少一只，也不要凭猜测生成
  if (
    state !== TICKING_PLAYER_STATE.ONLINE_ALIVE &&
    state !== TICKING_PLAYER_STATE.ONLINE_DEAD &&
    state !== TICKING_PLAYER_STATE.ONLINE_MISSING_ENTITY
  ) {
    return absent;
  }

  // 在线待重生：存在但必须解体，位置固定在死亡点。
  // 待重生不受传送窗口影响——窗口只在存活时才有意义
  if (state === TICKING_PLAYER_STATE.ONLINE_DEAD) {
    return {
      shouldExist: true,
      shouldMount: false,
      location: TICKING_LOCATION.DEATH_POINT,
    };
  }

  // 在线存活 / 在线实体缺失：存在；传送窗口内解体，否则合体
  return {
    shouldExist: true,
    shouldMount: !inTeleportWindow,
    location: TICKING_LOCATION.PLAYER,
  };
}

/**
 * 传送门方块标识集合。
 *
 * **三种都要覆盖**：下界传送门、末地传送门、末地折跃门。漏一种会让假人在对应类型的
 * 门上卡住——而卡住的表现是「假人走到门口不动了」，玩家很难联想到是 ticking 导致的。
 */
export const PORTAL_BLOCK_IDS: ReadonlyArray<string> = Object.freeze([
  "minecraft:portal",
  "minecraft:end_portal",
  "minecraft:end_gateway",
]);

/** 判定一个方块标识是否是传送门 */
export function isPortalBlock(blockTypeId: unknown): boolean {
  if (typeof blockTypeId !== "string") return false;
  return PORTAL_BLOCK_IDS.includes(blockTypeId);
}

/** 方块坐标 */
export interface BlockPos {
  x: number;
  y: number;
  z: number;
}

/** 实体碰撞箱（`@minecraft/server` 的 `AABB` 形状） */
export interface AabbLike {
  center?: { x?: number; y?: number; z?: number };
  extent?: { x?: number; y?: number; z?: number };
}

/**
 * 把实体的碰撞箱换算成它可能相交的**方块坐标集合**。
 *
 * **为什么必须用真实碰撞箱而不是「脚部坐标 + 固定格子偏移」**：初版用
 * `Math.floor(location)` 加 `dy ∈ {0,1}`、`dx/dz ∈ {-1,0,1}` 的 3×3×2 网格，
 * 真机实测两个方向都错判：
 *
 * - 网格外扩到周围 3 格 → 「站在传送门**旁边**」被判成「站在门里」，误解体
 * - 只看 `dy ∈ {0,1}` 两层 → 玩家碰撞箱高 1.8、跨 2~3 个方块层，实际相交的层可能
 *   不在前两层，于是「站在门里」漏判
 *
 * `extent` 是**半长**，因此碰撞箱在三个轴上的跨度是 `2 × extent`。方块 `(x,y,z)`
 * 占据 `[x, x+1) × [y, y+1) × [z, z+1)`，两者相交即该方块被碰到。
 *
 * 边界取 `Math.ceil` 而非 `Math.floor`：碰撞箱上界恰好落在方块边界上时不构成相交，
 * 因此上界用 `Math.ceil(max) - 1`，等价于「严格小于 max」的最大整数。
 *
 * @param aabb 碰撞箱。**参数类型故意宽松**：本函数的存在意义之一就是消化残缺输入
 * @returns 相交的方块坐标
 */
export function blocksInAabb(aabb: AabbLike | undefined): BlockPos[] {
  const center = aabb?.center;
  const extent = aabb?.extent;

  if (
    !center ||
    !extent ||
    typeof center.x !== "number" ||
    typeof center.y !== "number" ||
    typeof center.z !== "number" ||
    typeof extent.x !== "number" ||
    typeof extent.y !== "number" ||
    typeof extent.z !== "number"
  ) {
    return [];
  }

  // `extent` 是半长，可能为负（文档说会被当作正值处理，此处仍取绝对值防御）
  const halfX = Math.abs(extent.x);
  const halfY = Math.abs(extent.y);
  const halfZ = Math.abs(extent.z);

  const minX = Math.floor(center.x - halfX);
  const minY = Math.floor(center.y - halfY);
  const minZ = Math.floor(center.z - halfZ);
  const maxX = Math.ceil(center.x + halfX) - 1;
  const maxY = Math.ceil(center.y + halfY) - 1;
  const maxZ = Math.ceil(center.z + halfZ) - 1;

  const blocks: BlockPos[] = [];
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let z = minZ; z <= maxZ; z += 1) {
        blocks.push({ x, y, z });
      }
    }
  }
  return blocks;
}

/** 孤儿判定结果 */
export interface OrphanVerdict {
  orphan: boolean;
  reason: string;
  botId: number;
}

/**
 * 判定一只 ticking 是否为孤儿。
 *
 * **判据只取主人记录的在线标记，不取「主人实体是否存在」**：世界加载阶段这两者会
 * 大量不一致——假人实体的重建经串行队列异步执行，而 ticking 自带 `tick_world`，
 * 它撑起的区块先加载、自己先进入世界，此时主人实体还不存在但**本来就该存在**。
 * 按实体存在判定会把这类 ticking 全误删，随后心跳再补建一遍，形成每次启动一轮
 * 无谓重建。
 */
export function orphanCheckOf(input?: {
  tags?: readonly string[];
  initialized?: boolean;
  isOnline?: (botId: number) => boolean;
}): OrphanVerdict {
  const tags = input?.tags;
  const initialized = input?.initialized === true;
  const isOnline = input?.isOnline;

  // **初始化完成前一律不判孤儿**：初始化会先读记录、再修正在线标记，在这两步完成前
  // 注册表可能为空。此时任何「主人不在注册表 = 孤儿」的判定都会把全部 ticking 删光
  if (!initialized)
    return { orphan: false, reason: "初始化未完成，不判定", botId: 0 };

  if (!isTickingTags(tags))
    return { orphan: false, reason: "不是 ticking 实体", botId: 0 };

  const owner = ownerOfTags(tags);
  if (!owner) {
    // 带 ticking 标记但没有主人标签：无法归属，按孤儿处理。
    // 这类实体不可能由本模组正常路径产生，留着只会永久加载一片无主区块
    return { orphan: true, reason: "缺少主人标签", botId: 0 };
  }

  if (typeof isOnline !== "function") {
    return {
      orphan: false,
      reason: "缺少在线查询，保守保留",
      botId: owner.botId,
    };
  }

  if (isOnline(owner.botId))
    return { orphan: false, reason: "主人在线", botId: owner.botId };
  return { orphan: true, reason: "主人离线", botId: owner.botId };
}

/** 半径一致性判定结果 */
export interface RadiusConsistency {
  consistent: boolean;
  actualRadius: number | undefined;
  reason: string;
}

/**
 * 判定现有 ticking 的半径是否与档位要求一致。
 *
 * 不一致意味着「档位已改、实体没换」——必须重建。这条检查是**只有标签方案才能做到**
 * 的：脚本读不到 `tick_world.radius`，标签是唯一能从实体本身恢复半径的载体。
 *
 * @param tags ticking 的标签
 * @param requiredRadius 档位要求的半径
 */
export function radiusConsistencyOf(
  tags: readonly string[] | undefined,
  requiredRadius: number,
): RadiusConsistency {
  const owner = ownerOfTags(tags);
  if (!owner)
    return { consistent: false, actualRadius: undefined, reason: "读不出半径" };

  if (!Number.isInteger(requiredRadius)) {
    return {
      consistent: false,
      actualRadius: owner.radius,
      reason: "档位不需要 ticking 或半径非法",
    };
  }
  if (owner.radius !== requiredRadius) {
    return {
      consistent: false,
      actualRadius: owner.radius,
      reason: `半径不符：实体 ${owner.radius}，档位要求 ${requiredRadius}`,
    };
  }

  return { consistent: true, actualRadius: owner.radius, reason: "" };
}

/**
 * 从一批 ticking 里挑出要保留的那一只。
 *
 * 保留优先级：**半径正确且已合体** > 半径正确 > 其余。这样收敛不会误删唯一正确的
 * 那只，也不会打断已有的合体关系。
 *
 * @param candidates 候选实体
 * @param requiredRadius 档位要求的半径
 */
export function convergeTicking(
  candidates: ReadonlyArray<{
    id: string;
    tags: readonly string[];
    mounted: boolean;
  }>,
  requiredRadius: number,
): { keep: string | undefined; remove: string[] } {
  if (!Array.isArray(candidates) || candidates.length === 0)
    return { keep: undefined, remove: [] };
  if (candidates.length === 1) return { keep: candidates[0]!.id, remove: [] };

  // 半径正确 + 已合体 = 3；半径正确 = 2；其余 = 1
  const scoreOf = (candidate: {
    tags: readonly string[];
    mounted: boolean;
  }): number => {
    const owner = ownerOfTags(candidate.tags);
    const radiusOk = owner !== undefined && owner.radius === requiredRadius;
    if (radiusOk) return candidate.mounted ? 3 : 2;
    return 1;
  };

  // 稳定排序：分数相同保留靠前的那只，使收敛结果可预测
  let bestIndex = 0;
  let bestScore = scoreOf(candidates[0]!);
  for (let i = 1; i < candidates.length; i += 1) {
    const score = scoreOf(candidates[i]!);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = i;
    }
  }

  return {
    keep: candidates[bestIndex]!.id,
    remove: candidates
      .filter((_, index) => index !== bestIndex)
      .map((item) => item.id),
  };
}
