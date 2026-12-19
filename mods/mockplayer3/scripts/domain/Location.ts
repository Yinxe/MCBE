// ─── 坐标点（domain 纯逻辑） ──────────────────────────────────────
// 每个坐标都是「精确 xyz + 维度标识」的完整点，彼此独立。记录 MUST NOT 再保存一个
// 记录级维度让所有坐标共用——一旦存在那种字段，「主世界挂机、重生点在下界」这种
// 正常场景就无法表达，因为记录级维度只能属于其中一个。
//
// 零游戏依赖，Node 可测。移植自参考实现 core/point.js，含其注释里的依据。
//
// 对应规格：mockplayer3-location。

import type { Vec3 } from "./Coords";

/** 默认维度标识 */
export const DEFAULT_DIMENSION_ID = "minecraft:overworld";

/** 区块边长（方块） */
export const CHUNK_SIZE = 16;

/**
 * 自带维度的精确点。
 *
 * `y` 参与「位置是否变了」的判定（掉下去也是位置变化），但不参与「是否跨越区块」
 * ——tick 是按区块列（垂直柱）判定的，同一列的任何高度状态一致。
 */
export interface Point extends Vec3 {
  /** 完整维度标识（如 `minecraft:overworld`）；不可读时为空串 */
  dimensionId: string;
}

/** 校验结果 */
export interface PointValidation {
  ok: boolean;
  reason: string;
}

/**
 * 校验一个坐标点。
 *
 * 坐标必须是有限数值——`NaN` 与 `Infinity` 会让生成接口抛出难以定位的错误，因此在
 * 记录层就拦下。**不取整**：小数坐标合法且有意义（精确站位）。
 *
 * 维度 MUST 非空。**不做维度白名单校验**：自定义维度必须可用，合法性只由
 * `world.getDimension` 决定。
 *
 * @param point 待校验值
 */
export function validatePoint(point: unknown): PointValidation {
  if (typeof point !== "object" || point === null)
    return { ok: false, reason: "坐标必须是对象" };

  const value = point as Record<string, unknown>;
  for (const key of ["x", "y", "z"] as const) {
    const coord = value[key];
    if (typeof coord !== "number" || !Number.isFinite(coord)) {
      return {
        ok: false,
        reason: `坐标 ${key} 必须是有限数值，收到 ${String(coord)}`,
      };
    }
  }
  if (typeof value.dimensionId !== "string" || value.dimensionId.length === 0) {
    return { ok: false, reason: "坐标必须带非空的维度标识" };
  }

  return { ok: true, reason: "" };
}

/**
 * 校验维度标识可用性（可注入解析器，保持 domain 零游戏依赖）。
 *
 * **判据是「能否解析」而不是白名单**：自定义维度必须可用，而哪些维度存在只由引擎决定
 * （`world.getDimension` 不抛即可）。写死三个原版维度会把自定义维度全判死。
 *
 * 调用方在写入任一坐标槽位前调它：失败 MUST 给出可读原因且**不落盘**，
 * 否则记录里会出现一个永远取不到维度的坐标，症状是「假人上线后位置全错」而
 * 无从归因到当初那次写入。
 *
 * @param dimensionId 待校验的维度标识
 * @param canResolve 维度解析探测（引擎侧传 `(id) => { try { world.getDimension(id); return true } catch { return false } }`）
 * @returns 错误文本；可用时为空串
 */
export function checkDimensionId(
  dimensionId: unknown,
  canResolve: (id: string) => boolean,
): string {
  if (typeof dimensionId !== "string" || dimensionId.length === 0) {
    return "维度标识必须是非空字符串";
  }
  let ok = false;
  try {
    ok = canResolve(dimensionId) === true;
  } catch {
    ok = false;
  }
  return ok ? "" : `维度不可用：${dimensionId}`;
}

/**
 * 构造一个坐标点并校验。
 *
 * @param location 位置
 * @param dimensionId 维度标识（缺省主世界）
 * @throws 坐标非法时抛错
 */
export function createPoint(
  location: Vec3,
  dimensionId: string = DEFAULT_DIMENSION_ID,
): Point {
  const point: Point = {
    x: location.x,
    y: location.y,
    z: location.z,
    dimensionId,
  };
  const result = validatePoint(point);
  if (!result.ok) throw new Error(`坐标非法：${result.reason}`);
  return point;
}

/**
 * 由「位置 + 维度」构造坐标点，不做校验。
 *
 * 用于从引擎对象（`entity.location` + `entity.dimension.id`）转成记录用的点：
 * 调用方拿到的已是引擎保证的合法值，再校验只是重复开销。
 *
 * 缺 `x` / `z` 时返回 `undefined`——没有水平坐标就不是位置。`y` 缺失按 0 补，
 * 因为它不参与任何区块判据，只在载荷里给订阅者参考。
 *
 * @param location 任意来源的位置值
 * @param dimensionId 维度标识
 */
export function pointOf(
  location: Partial<Vec3> | undefined,
  dimensionId?: string,
): Point | undefined {
  if (
    !location ||
    typeof location.x !== "number" ||
    typeof location.z !== "number"
  )
    return undefined;
  if (!Number.isFinite(location.x) || !Number.isFinite(location.z))
    return undefined;

  return {
    x: location.x,
    y:
      typeof location.y === "number" && Number.isFinite(location.y)
        ? location.y
        : 0,
    z: location.z,
    dimensionId:
      typeof dimensionId === "string" && dimensionId.length > 0
        ? dimensionId
        : "",
  };
}

/** 复制坐标点，避免外部对象与记录共享引用 */
export function clonePoint(point: Point): Point {
  return { x: point.x, y: point.y, z: point.z, dimensionId: point.dimensionId };
}

/**
 * 判断两个坐标点是否完全相同（含维度）。
 *
 * **用严格相等而非容差**：坐标是精确值，容差比较会掩盖「本该相同却不同」的缺陷。
 * 比对 MUST 用精确数值而不是区块坐标：同区块内的位移不迁移加载，但仍要写回记录的
 * 当前坐标，两者少一个都会让记录与实体长期不一致。
 */
export function pointEquals(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || a === null) return false;
  if (typeof b !== "object" || b === null) return false;

  const pa = a as Record<string, unknown>;
  const pb = b as Record<string, unknown>;
  return (
    pa.x === pb.x &&
    pa.y === pb.y &&
    pa.z === pb.z &&
    pa.dimensionId === pb.dimensionId
  );
}

/** 判断两个坐标点是否在同一维度 */
export function sameDimension(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || a === null) return false;
  if (typeof b !== "object" || b === null) return false;
  return (
    (a as Record<string, unknown>).dimensionId ===
    (b as Record<string, unknown>).dimensionId
  );
}

/**
 * 把坐标点格式化为可读文本，保留小数。
 *
 * 详情页要显示小数坐标——四舍五入会把精确站位显示成整数，让玩家误以为记录值被取整了。
 *
 * @param point 坐标点
 * @param digits 保留几位小数，默认 2
 * @returns 形如 `10.50, 64.00, -3.25 @ minecraft:overworld`
 */
export function formatPoint(point: unknown, digits = 2): string {
  if (typeof point !== "object" || point === null) return "未设定";

  const value = point as Record<string, unknown>;
  const x = typeof value.x === "number" ? value.x.toFixed(digits) : "?";
  const y = typeof value.y === "number" ? value.y.toFixed(digits) : "?";
  const z = typeof value.z === "number" ? value.z.toFixed(digits) : "?";
  const dim = typeof value.dimensionId === "string" ? value.dimensionId : "?";
  return `${x}, ${y}, ${z} @ ${dim}`;
}

// ─── 区块判据 ──
// 区块判据只在此处定义一次：位置事件、加载迁移、重生窗口、视图环号都读同一份口径。
// 两处各算一遍迟早出现「事件说没跨、订阅者说跨了」。

/**
 * 精确坐标 → 区块坐标。
 *
 * **必须向下取整，不能四舍五入**：坐标 15.9 与 16.0 分属两个区块。负数同样向下
 * （-0.5 → -1），与数学意义的 floor 一致。
 */
export function chunkCoordOf(value: number): number {
  return Math.floor(value / CHUNK_SIZE);
}

/** 区块坐标三元组（含维度——区块归属由维度 + 两个坐标共同决定） */
export interface ChunkRef {
  chunkX: number;
  chunkZ: number;
  dimensionId: string;
}

/** 把点转成区块坐标三元组 */
export function chunkOf(
  point: Partial<Point> | undefined,
): ChunkRef | undefined {
  if (!point || typeof point.x !== "number" || typeof point.z !== "number")
    return undefined;

  return {
    chunkX: chunkCoordOf(point.x),
    chunkZ: chunkCoordOf(point.z),
    dimensionId: typeof point.dimensionId === "string" ? point.dimensionId : "",
  };
}

/**
 * 判定两个位置是否处于不同区块。
 *
 * **判据是区块坐标三元组**：同一区块内的移动不改变加载覆盖范围，按精确坐标判定会让
 * 每次微小移动都触发一次加载中心重设。**维度变化一律视为跨越**。
 *
 * 任一方缺少坐标时返回 `false`：没有可比对的基线就不该派发迁移。
 */
export function crossesChunk(
  from: Partial<Point> | undefined,
  to: Partial<Point> | undefined,
): boolean {
  const a = chunkOf(from);
  const b = chunkOf(to);
  if (!a || !b) return false;
  return (
    a.chunkX !== b.chunkX ||
    a.chunkZ !== b.chunkZ ||
    a.dimensionId !== b.dimensionId
  );
}

/**
 * 「位置改变」事件载荷。
 *
 * 起止点自带维度：跨维度同坐标移动时，裸坐标版本会让两端完全相同，订阅者读不出差异。
 * `crossesChunk` 由载荷直接给出，订阅者 MUST NOT 自行重算。
 */
export interface PositionChangePayload {
  botId: number;
  from: Point;
  to: Point;
  crossesChunk: boolean;
}

/** 构造位置改变事件载荷；任一端坐标不完整时为 `undefined` */
export function buildPositionChangePayload(
  botId: number,
  from: Partial<Point> | undefined,
  to: Partial<Point> | undefined,
): PositionChangePayload | undefined {
  const a = pointOf(from, from?.dimensionId);
  const b = pointOf(to, to?.dimensionId);
  if (!a || !b) return undefined;
  return { botId, from: a, to: b, crossesChunk: crossesChunk(a, b) };
}
