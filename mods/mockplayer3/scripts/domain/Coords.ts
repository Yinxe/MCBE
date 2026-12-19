// ─── 几何与坐标解析（domain 纯逻辑） ──────────────────────────────
// 本地向量类型（domain 零 @minecraft）+ 坐标串解析（面板文本输入用：
// ~ 相对/全角容错——命令层参数已是原生 Param.Location，引擎负责展开）。

/** 三维向量（数值接口；engine 层与 @minecraft/server 的 Vector3 互转） */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** 二维角向量（pitch/yaw 等） */
export interface Vec2 {
  x: number;
  y: number;
}

// ─── 纯几何工具 ──

/** 水平距离（忽略 Y；导航到达判定用，F-14） */
export function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/** 三维欧氏距离 */
export function distance3d(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/** 方块取整坐标（location → BlockShape：负半轴正确向下取整） */
export function toBlockLocation(p: Vec3): Vec3 {
  return { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) };
}

/** 区块坐标（floor/16） */
export function toChunkLocation(p: Vec3): Vec2 {
  return { x: Math.floor(p.x / 16), y: Math.floor(p.z / 16) };
}

/** 从 yaw（度）导出水平朝向单位向量（bedrock yaw：0=+Z? 采用 -sin/-cos 常规） */
export function yawToDirection(yawDeg: number): { x: number; z: number } {
  const r = (yawDeg * Math.PI) / 180;
  return { x: -Math.sin(r), z: Math.cos(r) };
}

// ─── 坐标串解析（面板文本输入；F-22 容错全集） ──

/** 坐标解析结果：三数值或 null（非法）；~ 相对量以 origin 展开 */
export interface ParsedCoord {
  x: number;
  y: number;
  z: number;
}

const FULLWIDTH_SPACE = "\u3000";

/**
 * 解析 "x y z" / "~ ~ ~" / "~10 ~-3 ~" 风格坐标串。
 * 容错：括号包裹、中英文逗号、全角空格、parseFloat 宽容尾缀（"64x"→64）。
 * @param raw - 命令参数原文
 * @param origin - ~ 展开的基准坐标（执行者位置）
 * @returns 解析结果；非法返回中文错误串（轻校验策略）
 */
/**
 * 世界边界（X/Z 轴的绝对值上限）。
 *
 * **依据不是记忆，是两处查证**：
 * 1. `@minecraft/server` 的 `LocationOutOfWorldBoundariesError` 注释只覆盖**高度**，
 *    说明引擎侧没有针对 X/Z 的独立错误类型可依据；
 * 2. 中文维基「世界边界」：边界长宽均为 59,999,968 格，即 X/Z = ±29,999,984，
 *    并注明「默认位于 X/Z = ±29,999,984 是为了避免玩家掉出世界而预留了 1 个区块」。
 *
 * 因此取 **29,999,984** 而不是凑整到 30,000,000：后者比真实边界多出 16 格，
 * 会把落在边界之外的坐标判为合法。
 *
 * **为什么在解析阶段就拦**：超界坐标在生成阶段会以 `LocationOutOfWorldBoundariesError`
 * 失败，而该失败发生在串行队列的回调里，玩家侧曾经完全不可见。提前给出可读原因，
 * 是让「提交 → 无反应」变成「提交 → 明确提示」的第一道闸门。
 */
export const WORLD_BORDER_LIMIT = 29999984;

/** 世界高度范围（原版 -64..320） */
export const WORLD_MIN_Y = -64;
export const WORLD_MAX_Y = 320;

/**
 * 校验坐标的 X/Z 是否落在世界边界内。
 *
 * 与 {@link isWithinWorldHeight} 分开：高度是「每个维度的上下界」，水平是「整个世界的
 * 边界」，两者来源不同、判据不同；合并成一个函数会让错误信息说不清是哪一类越界。
 */
export function checkHorizontalRange(location: { x: number; z: number }): {
  ok: boolean;
  reason: string;
} {
  for (const [axis, value] of [
    ["x", location.x],
    ["z", location.z],
  ] as const) {
    if (value < -WORLD_BORDER_LIMIT || value > WORLD_BORDER_LIMIT) {
      return {
        ok: false,
        reason: `${axis} ${value} 超出世界边界（±${WORLD_BORDER_LIMIT}），超出后无法生成实体`,
      };
    }
  }
  return { ok: true, reason: "" };
}

/** 判断坐标是否在世界高度范围内 */
export function isWithinWorldHeight(location: { y: number }): boolean {
  return location.y >= WORLD_MIN_Y && location.y <= WORLD_MAX_Y;
}

/**
 * 把坐标格式化为输入框可回填的文本。
 *
 * 小数保留至多 2 位、整数不显示小数点——回填时便于玩家修改。
 * 用 `toFixed(2)` 而非 `Math.round(x*100)/100`：后者对负数向零取整，
 * -20.125 会得到 -20.12 而不是期望的四舍五入结果。
 */
export function formatCoordinates(location: Vec3): string {
  const round = (value: number): string => {
    if (Number.isInteger(value)) return String(value);
    return value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  };
  return `${round(location.x)} ${round(location.y)} ${round(location.z)}`;
}

export function parseCoordString(
  raw: string,
  origin: Vec3,
): { value?: ParsedCoord; error?: string } {
  let normalized = raw
    .trim()
    .replace(/^[([【]/, "")
    .replace(/[)\]】]$/, "");
  normalized = normalized
    .replace(/[，,]/g, " ")
    .replace(new RegExp(FULLWIDTH_SPACE, "g"), " ")
    .trim();
  if (!normalized) return { error: "坐标不能为空" };
  const parts = normalized.split(/\s+/);
  if (parts.length !== 3)
    return { error: "坐标需为三个分量（如 ~ ~ ~ 或 100 64 -200）" };
  const bases = [origin.x, origin.y, origin.z];
  const out: number[] = [];
  for (let i = 0; i < 3; i++) {
    const token = parts[i]!;
    const isRelative = token.startsWith("~");
    const body = isRelative ? token.slice(1) : token;
    const num = body === "" ? 0 : parseFloat(body);
    if (!Number.isFinite(num))
      return { error: `坐标分量 ${token} 不是合法数字` };
    out.push(isRelative ? bases[i]! + num : num);
  }
  const location = { x: out[0]!, y: out[1]!, z: out[2]! };

  // 水平越界必须在解析阶段拦下（引擎侧没有针对 X/Z 的独立错误类型）
  const horizontal = checkHorizontalRange(location);
  if (!horizontal.ok) return { error: horizontal.reason };

  // 高度越界同样提前拦：超出范围时生成必然失败，给出可读原因比让引擎抛错好
  if (!isWithinWorldHeight(location)) {
    return {
      error: `高度 ${location.y} 超出世界范围（${WORLD_MIN_Y} 到 ${WORLD_MAX_Y}）`,
    };
  }

  return { value: location };
}
