// ─── 加载通道的引擎适配层 ──────────────────────────────────────────
// 本文件只做「碰引擎」，不含档位判定：档位取值、层展开、转换动作、区块判据全在
// `domain/ChunkLoad.ts`（零游戏依赖、Node 可测）。这条分界让「档位算错了」与
// 「引擎调用写错了」各有对应的验证手段——前者跑单测，后者只能真机。
//
// **常加载区的唯一创建通道是 `world.tickingAreaManager`**，本模组 MUST NOT 用
// `tickingarea` 命令建区。理由不是风格偏好：命令建的区对脚本完全不可见（既枚举不出
// 也删不净，移除接口无维度参数），配额只有 10 个且跨维度共享，超限还静默失败。
// 管理器建的区**可枚举**，于是「区还在不在」可以问、可以答。
//
// **本文件 MUST NOT 提供「改半径」入口**：半径只能在生成时确定（见 TickingBody）。
//
// 移植自参考实现 adapter/chunk.js，判据与其注释里的实测依据一并保留。
//
// 对应规格：mockplayer3-chunk-loading。

import { world } from "@minecraft/server";
import type { Dimension, DimensionLocation, Vector3 } from "@minecraft/server";
import {
  AREA_ID_PREFIX,
  checkSeedRect,
  INHERIT_AREA_RADIUS,
  SEED_TIMEOUT_TICKS,
  areaIdOf,
  seedRectOf,
  type SeedRect,
} from "../domain/ChunkLoad";
import type { Point } from "../domain/Location";

/**
 * 等待区块就绪的默认上限（刻）。
 *
 * 实测加载中心生效约需 2 刻；取 20 刻留十倍余量——留余量不花代价，因为轮询在区块
 * 就绪的那一瞬就返回。
 */
export const CHUNK_READY_TIMEOUT_TICKS = 20;

/** 轮询间隔（刻）：加载中心生效只要 2 刻，每刻一次查询的代价可以忽略 */
const POLL_INTERVAL_TICKS = 1;

/**
 * 可承载加载中心的实体面。
 *
 * **不用 `@minecraft/server` 的 `Entity`**：`setSpawnPoint` 只声明在玩家型实体上
 * （`Player` / `SimulatedPlayer`），在 `Entity` 上不可见。结构化类型既表达真实约束，
 * 又不把 gametest 的类型依赖引进本文件。
 */
export interface LoadAnchorHolder {
  setSpawnPoint(spawnPoint?: DimensionLocation): void;
}

/** 单次引擎调用结果 */
export interface OpResult {
  ok: boolean;
  reason: string;
}

/**
 * 引擎侧的窄接口（供 Node 单测注入替身）。
 *
 * 与 `engine/Hooks.ts` 的钩子同一手法：直接在模块里写死 `world.tickingAreaManager`
 * 会让「建区失败要不要卸载」这类分支永远只能靠真机验证，而它们恰恰是最容易漏的。
 */
export interface ChunkLoadPorts {
  getDimension(id: string): Dimension;
  createArea(
    id: string,
    options: { dimension: Dimension; from: Vector3; to: Vector3 },
  ): Promise<void>;
  removeArea(id: string): void;
  listAreas(): Array<{ identifier: string; dimension: { id: string } }>;
  waitTicks(ticks: number): Promise<void>;
}

function defaultPorts(): ChunkLoadPorts {
  return {
    getDimension: (id) => world.getDimension(id),
    createArea: (id, options) =>
      world.tickingAreaManager.createTickingArea(id, options),
    removeArea: (id) => world.tickingAreaManager.removeTickingArea(id),
    listAreas: () =>
      world.tickingAreaManager.getAllTickingAreas().map((area) => ({
        identifier: area.identifier,
        dimension: { id: area.dimension.id },
      })),
    waitTicks: (ticks) => systemWait(ticks),
  };
}

/** `system.waitTicks` 的薄包装（早期执行阶段不可用，延迟到调用时再取） */
async function systemWait(ticks: number): Promise<void> {
  const { system } = await import("@minecraft/server");
  await system.waitTicks(ticks);
}

let ports: ChunkLoadPorts = defaultPorts();

/** 装配期/测试注入替身（生产路径不调用） */
export function setChunkLoadPorts(next: Partial<ChunkLoadPorts>): void {
  ports = { ...ports, ...next };
}

/** 恢复默认端口（测试收尾用） */
export function resetChunkLoadPorts(): void {
  ports = defaultPorts();
}

/**
 * 把引擎错误描述成可读文本。
 *
 * `LocationOutOfWorldBoundariesError` 单独识别：它表示坐标越界（例如 y 超出维度上下界），
 * 这是调用方能修的问题，与「引擎内部错误」应当分开报。
 *
 * **按名称判断而不是 instanceof**：该错误类在跨模块实例上 `instanceof` 可能失效。
 */
export function describeChunkError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : "";

  if (
    name === "LocationOutOfWorldBoundariesError" ||
    /out of world/i.test(message)
  ) {
    return `坐标超出世界边界：${message}`;
  }
  if (/read-only|readonly/i.test(message)) {
    return `当前处于只读模式，无法修改加载状态：${message}`;
  }
  return message;
}

/**
 * 设置加载中心：让某坐标所在区块进入加载状态。
 *
 * **这是「引擎重生点」的唯一用途**——它只决定哪片区块被加载与 tick，MUST NOT 再被
 * 当作重生落点；回家由重生后的显式传送实现。
 *
 * 坐标由调用方从**假人当前位置**派生，MUST NOT 从记录里读一个独立的加载中心坐标。
 *
 * @param entity 假人实体
 * @param point 加载中心坐标（含维度）
 */
/**
 * 把加载中心的 Y 夹进维度高度范围。
 *
 * **加载中心只接受世界高度内的 Y**：低于 `heightRange.min` 或高于 `max` 时
 * 传原值会被引擎拒绝（`LocationOutOfWorldBoundariesError`），表现是「传送后
 * 锚点没迁、加载不跟随」。规则：低于取 `min`、高于取 `max`，维度不可读时保留原值。
 *
 * 与 `clampScanY` 同一判据（参考 adapter/chunk.js 的 heightRange 夹取），
 * 但用途不同：这里保护的是**写锚点**，不是观测扫描点。
 */
export function clampAnchorY(dimensionId: string, y: number): number {
  try {
    const range = ports.getDimension(dimensionId).heightRange;
    if (!Number.isFinite(y)) return range.min;
    if (y < range.min) return range.min;
    if (y > range.max) return range.max;
    return y;
  } catch {
    return y;
  }
}

export function setLoadAnchor(
  entity: LoadAnchorHolder | undefined,
  point: Point,
): OpResult {
  if (!entity) return { ok: false, reason: "没有实体可设置加载中心" };

  try {
    const dimension = ports.getDimension(point.dimensionId);
    // **Y 必须夹进世界高度**：越界会被引擎拒绝，锚点迁移随之静默失败
    const y = clampAnchorY(point.dimensionId, point.y);
    // `DimensionLocation` 需要维度对象本身，不是维度标识字符串
    entity.setSpawnPoint({ x: point.x, y, z: point.z, dimension });
    return { ok: true, reason: "" };
  } catch (error) {
    return { ok: false, reason: describeChunkError(error) };
  }
}

/**
 * 清除加载中心。
 *
 * **不以返回值判定成败**：`setSpawnPoint` 返回 `void`，且「清掉了」与「引擎忽略了」
 * 在调用点无法区分。实测只清不释放——已加载区块在数百刻内一个都不释放——因此释放路径
 * MUST 先调 {@link setLoadAnchor} 停泊到主世界原点，再调本函数。
 */
export function clearLoadAnchor(
  entity: LoadAnchorHolder | undefined,
): OpResult {
  if (!entity) return { ok: false, reason: "没有实体可清加载中心" };
  try {
    entity.setSpawnPoint(undefined);
    return { ok: true, reason: "" };
  } catch (error) {
    return { ok: false, reason: describeChunkError(error) };
  }
}

/**
 * 把加载中心停泊到主世界原点（释放第一步）。
 *
 * 实测：迁到远处另一个具体坐标能释放原位置（同刻归零），且新坐标自身不产生加载
 * ——加载中心只在指向假人自身所在区块时才生效。因此停泊的实际代价是 0 个被 tick 区块。
 */
export function parkLoadAnchor(
  entity: LoadAnchorHolder | undefined,
  parkPoint: Point,
): OpResult {
  return setLoadAnchor(entity, parkPoint);
}

/**
 * 检查某坐标所在区块是否已加载。
 *
 * **`isChunkLoaded` 对 Y 轴敏感**：越界高度恒返回 `false`，且与「未加载」无法区分。
 * 因此查询 MUST 用维度边界内的 y，调用方负责保证（视图侧用 clampScanY）。
 */
export function isChunkLoadedAt(
  dimensionId: string,
  location: Vector3,
): boolean {
  try {
    return ports
      .getDimension(dimensionId)
      .isChunkLoaded({ x: location.x, y: location.y, z: location.z });
  } catch {
    // 维度不可用或坐标越界：当作未加载，由调用方的超时路径处理
    return false;
  }
}

/** 等待结果 */
export interface ChunkWaitResult {
  ready: boolean;
  waitedTicks: number;
}

/**
 * 有界轮询等待某坐标所在区块就绪。
 *
 * **超时返回「未就绪」而不抛错、不判失败**：姿态是外观属性，写不进去不该让「上线成功」
 * 变成「上线失败」。调用方拿到 `ready:false` 后仍应继续写姿态。
 *
 * 为什么必须有界：无限等待会让一次心跳或一个菜单操作永久挂住，表现为游戏卡死而不是报错。
 */
export async function waitForChunk(
  dimensionId: string,
  location: Vector3,
  timeoutTicks: number = CHUNK_READY_TIMEOUT_TICKS,
): Promise<ChunkWaitResult> {
  const limit =
    Number.isFinite(timeoutTicks) && timeoutTicks > 0 ? timeoutTicks : 1;

  // 已就绪时零等待返回——最常见的情形（假人没动过）
  if (isChunkLoadedAt(dimensionId, location))
    return { ready: true, waitedTicks: 0 };

  let waited = 0;
  while (waited < limit) {
    await ports.waitTicks(POLL_INTERVAL_TICKS);
    waited += POLL_INTERVAL_TICKS;
    if (isChunkLoadedAt(dimensionId, location))
      return { ready: true, waitedTicks: waited };
  }

  return { ready: false, waitedTicks: waited };
}

/**
 * 建一个播种辅助区。
 *
 * **建区前先删同名残留**：上次会话被 `/reload` 打断时可能留下同名的区，
 * 不删会让本次建区因「标识已存在」而失败。
 *
 * 半径与中心来自调用方；矩形边界 MUST 先过 {@link checkSeedRect} 自检——边界偏一个
 * 区块不会抛错，只会让残留变成 55 而不是 57。
 */
export async function createSeedArea(
  dimensionId: string,
  center: Point,
  radius: number,
  areaId: string,
): Promise<OpResult> {
  const rect = seedRectOf(center.x, center.z, radius, center.y);
  if (rect === undefined)
    return { ok: false, reason: `坐标非法：${center.x}, ${center.z}` };

  const rectError = checkSeedRect(rect, radius);
  if (rectError.length > 0)
    return { ok: false, reason: `矩形边界非法：${rectError}` };

  let dimension: Dimension;
  try {
    dimension = ports.getDimension(dimensionId);
  } catch (error) {
    return { ok: false, reason: describeChunkError(error) };
  }

  // 先清同名残留：标识已存在会让建区直接失败
  try {
    ports.removeArea(areaId);
  } catch {
    // 不存在会抛错，属正常
  }

  try {
    await ports.createArea(areaId, { dimension, ...rect });
    return { ok: true, reason: "" };
  } catch (error) {
    return { ok: false, reason: describeChunkError(error) };
  }
}

/**
 * 移除一个辅助区。
 *
 * **不存在时不报错**：`removeTickingArea` 对不存在的标识会抛错，但「删一个已经不存在的区」
 * 在语义上是成功——它的目的（区不存在）已经达成。当成失败会让清理路径误报，掩盖真问题。
 */
export function removeSeedArea(areaId: string): OpResult {
  try {
    ports.removeArea(areaId);
    return { ok: true, reason: "" };
  } catch (error) {
    // **「不存在」不是失败**：`removeTickingArea` 对不存在的标识会抛
    // `Unknown identifier`，但「删一个已经不存在的区」在语义上已经达成（区不在）。
    // 当成失败会让每次释放都刷一条告警，并掩盖真正的问题
    const message = describeChunkError(error);
    if (/unknown identifier/i.test(message)) return { ok: true, reason: "" };
    return { ok: false, reason: message };
  }
}

/** 列出本模组创建的全部辅助区标识（按前缀过滤；对账与关闭清理的唯一枚举通道） */
export function listSeedAreas(): string[] {
  try {
    return ports
      .listAreas()
      .map((area) => area.identifier)
      .filter((id) => id.startsWith(AREA_ID_PREFIX));
  } catch (error) {
    const message = describeChunkError(error);
    // **受限执行（如世界关闭钩子）里这不是故障**：引擎明确禁止该原生函数，重试也不会成功。
    // 按错误刷日志会让每次退出世界都像是出了事故；按空表返回，让关闭清理安静跳过
    if (/restricted execution/i.test(message)) return [];
    console.error(`[mockplayer3] 常加载区枚举失败：${message}`);
    return [];
  }
}

/** 播种结果 */
export interface SeedResult {
  ok: boolean;
  areaId: string;
  reason: string;
  waitedTicks: number;
  timedOut: boolean;
}

/**
 * 播种一次继承层：建区 → 等就绪 → **卸载该区**。
 *
 * 实测：卸载后加载范围仍保留，且 57 格全部被 tick。这与「保持一个区」的直觉相反，
 * 因此实现 MUST 显式分三步并注释理由。
 *
 * **等待有上限**：正常路径由建区的 Promise 自己 resolve（实测约 4 刻），走不到超时；
 * 上限只兜底「永不 resolve」——没有它，串行队列会被一次引擎内部卡死永久占住，
 * 后面所有假人的播种永远排不到。
 *
 * **超时也要卸载**：区可能已经建出来了，不卸载就永久占住一块地。
 */
/**
 * 统计一个播种区内已加载的区块数（用于「等满再删」）。
 *
 * **为什么必须等满**：继承层的产出条件是「区把 9×9 全部拉起来，再卸载」。
 * 建完立刻删，引擎还没把这些区块拉进加载集合，卸载后自然收敛不出 57 格。
 * 参考探针的完整流程写得很明确：建区 → 轮询等满 → 删区 → 观察残留。
 */
export function countSeedAreaLoaded(
  dimensionId: string,
  center: Point,
  radius: number,
): { loaded: number; total: number } {
  const total = (radius * 2 + 1) * (radius * 2 + 1);
  let dimension;
  try {
    dimension = ports.getDimension(dimensionId);
  } catch {
    return { loaded: 0, total };
  }

  const chunkX = Math.floor(center.x / 16);
  const chunkZ = Math.floor(center.z / 16);
  let loaded = 0;
  for (let dz = -radius; dz <= radius; dz += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      const loc = {
        x: (chunkX + dx) * 16 + 8,
        y: center.y,
        z: (chunkZ + dz) * 16 + 8,
      };
      try {
        if (dimension.isChunkLoaded(loc)) loaded += 1;
      } catch {
        // 读不到算未加载
      }
    }
  }
  return { loaded, total };
}

export async function seedInheritLayer(input: {
  botId: number;
  dimensionId: string;
  center: Point;
  radius?: number;
  timeoutTicks?: number;
}): Promise<SeedResult> {
  const areaId = areaIdOf(input.botId);
  const radius = input.radius ?? INHERIT_AREA_RADIUS;
  const timeout = input.timeoutTicks ?? SEED_TIMEOUT_TICKS;

  // **建区抛错也要走到移除那一步**（参考原文：「无论成败都要走到移除那一步——
  // 建区报错时区可能其实建成了，不尝试移除就留下孤儿」）。因此这里必须包 try。
  const startedAt = Date.now();
  let created: { ok: boolean; reason: string; timeout?: boolean };

  try {
    created = await Promise.race([
      createSeedArea(input.dimensionId, input.center, radius, areaId),
      // **竞速取消不了**：超时分支即使输掉也会在稍后执行。用标记随结果返回，
      // 结束后按「谁赢了」判定 timedOut，避免输掉的分支把标志写脏。
      ports.waitTicks(timeout).then(() => ({
        ok: false,
        reason: `等待建区就绪超时（${timeout} 刻）`,
        timeout: true,
      })),
    ]);
  } catch (error) {
    created = { ok: false, reason: describeChunkError(error) };
  }

  let timedOut = created.timeout === true;

  // 实际等待刻数：引擎刻约 50ms，按耗时折算（诊断与日志用）
  let waitedTicks = Math.round((Date.now() - startedAt) / 50);

  // **建区成功后等满再删**：区必须把半径内全部区块真正拉起来，卸载后才会收敛出
  // 继承的 57 格。超时上限仍是同一份预算，超出就按超时处理、照删不误。
  if (created.ok) {
    const target = (radius * 2 + 1) * (radius * 2 + 1);
    let filled = countSeedAreaLoaded(
      input.dimensionId,
      input.center,
      radius,
    ).loaded;
    while (filled < target && waitedTicks < timeout) {
      await ports.waitTicks(1);
      waitedTicks += 1;
      filled = countSeedAreaLoaded(
        input.dimensionId,
        input.center,
        radius,
      ).loaded;
    }
    if (filled < target) {
      timedOut = true;
      console.warn(
        `[mockplayer3] 播种区在 ${timeout} 刻内只加载 ${filled}/${target}，仍按超时删区`,
      );
    }
  }

  // 唯一的卸载点：成功与超时两条出口共用这一段
  const removed = removeSeedArea(areaId);

  if (!created.ok && !removed.ok) {
    return {
      ok: false,
      areaId,
      reason: `建区与移除都失败：${created.reason} / ${removed.reason}`,
      waitedTicks,
      timedOut,
    };
  }

  return {
    ok: created.ok,
    areaId,
    reason: created.ok ? "" : created.reason,
    waitedTicks,
    timedOut,
  };
}

/** 本包在管理器里的区块占用（只用于日志与诊断；判断残留要用 listSeedAreas 按前缀核对） */
export function readTickingStats():
  { chunkCount: number; maxChunkCount: number } | undefined {
  try {
    const manager = world.tickingAreaManager;
    if (!manager) return undefined;
    return {
      chunkCount: manager.chunkCount,
      maxChunkCount: manager.maxChunkCount,
    };
  } catch {
    return undefined;
  }
}

/**
 * 在单刻内同步扫描一个方形窗口内的区块加载状态。
 *
 * **必须同步，循环内 MUST NOT await**：区块加载状态在变（实测移除实体后 1 刻内归零），
 * 跨刻扫描会拼出一张现实中不存在的形状——前半张图读到加载、后半张读到已释放。
 *
 * @param rings 环数，窗口为 `(2*rings+1)²`
 */
export function scanLoadedGrid(
  dimensionId: string,
  centerChunkX: number,
  centerChunkZ: number,
  y: number,
  rings: number,
): { grid: boolean[][]; elapsedMs: number } {
  const started = Date.now();
  const grid: boolean[][] = [];

  for (let dz = -rings; dz <= rings; dz += 1) {
    const row: boolean[] = [];
    for (let dx = -rings; dx <= rings; dx += 1) {
      // 取区块格心（+8），避免落在区块边界上产生歧义
      row.push(
        isChunkLoadedAt(dimensionId, {
          x: (centerChunkX + dx) * 16 + 8,
          y,
          z: (centerChunkZ + dz) * 16 + 8,
        }),
      );
    }
    grid.push(row);
  }

  return { grid, elapsedMs: Date.now() - started };
}

/**
 * 把 y 夹进维度的高度范围。
 *
 * **为什么不直接写死 0**：实测下界与末地的 `min` 正是 0，y=0 压在边界上；若将来引入
 * `min > 0` 的维度，硬写 0 会让 `isChunkLoaded` 静默全返回 `false`，整张图变全 0
 * 且不报错。夹取让这个失败模式不可能发生。
 */
export function clampScanY(dimensionId: string, preferred = 0): number {
  try {
    const range = ports.getDimension(dimensionId).heightRange;
    if (preferred < range.min) return range.min;
    if (preferred > range.max) return range.max;
    return preferred;
  } catch {
    // 维度解析失败时给出保守值：调用方会另行判定维度有效性
    return preferred;
  }
}

/**
 * 取区块列中心的方块坐标（供加载中心与播种共用，避免调用点各自拼 `*16+8`）。
 */
export function chunkCenterOf(
  chunkX: number,
  chunkZ: number,
  y: number,
): Vector3 {
  return { x: chunkX * 16 + 8, y, z: chunkZ * 16 + 8 };
}

/** 供对账使用：把矩形角点转成可读文本（日志用） */
export function describeSeedRect(rect: SeedRect): string {
  return `${rect.from.x},${rect.from.z}~${rect.to.x},${rect.to.z}`;
}
