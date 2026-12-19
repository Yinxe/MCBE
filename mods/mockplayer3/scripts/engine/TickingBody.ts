// ─── ticking 伴生实体的引擎适配层 ──────────────────────────────────
// 本文件只做「碰引擎」：生成、移除、合体、解体、传送、枚举。存在性、合体时机、半径
// 一致性、孤儿判定全在 `domain/Ticking.ts`（零游戏依赖、Node 可测）。这条分界让
// 「判定算错了」与「引擎调用写错了」各有对应的验证手段。
//
// **本文件 MUST NOT 提供「改半径」入口**：脚本读不到 `tick_world.radius`，也没有运行期
// 改组件组的接口，因此半径只能在生成时确定，换半径一律「移除旧实体 + 生成新实体」。
//
// **MUST NOT 用玩家查询面**（`world.getPlayers`）：ticking 不是玩家，枚举一律走
// `dimension.getEntities({ tags })`；跨维度枚举走 `DimensionTypes.getAll()` 全量，
// 不过滤自定义维度——漏一个维度就漏一批孤儿。
//
// 移植自参考实现 adapter/ticking.js，判据与其注释里的实测依据一并保留。
//
// 对应规格：mockplayer3-ticking-entity、mockplayer3-ticking-body。

import { DimensionTypes, world } from "@minecraft/server";
import type { Entity, Vector3 } from "@minecraft/server";
import {
  isTickingTags,
  ownerOfTags,
  TICKING_ENTITY_ID,
  TICKING_TAG,
  tickingTagOf,
} from "../domain/Ticking";

/** 半径对应的生成事件名。事件只用于 `spawnEvent`，不用于运行期换半径。 */
const SPAWN_EVENT_OF_RADIUS: Readonly<Record<number, string>> = {
  2: "mockplayer3:set_r2",
  3: "mockplayer3:set_r3",
  4: "mockplayer3:set_r4",
  5: "mockplayer3:set_r5",
  6: "mockplayer3:set_r6",
};

/**
 * 取半径对应的生成事件名。
 *
 * @param radius 半径（2~6）
 * @returns 事件名；越界时为 `undefined`
 */
export function spawnEventOfRadius(radius: number): string | undefined {
  return SPAWN_EVENT_OF_RADIUS[radius];
}

/** 坐标点（只需水平分量 + 维度） */
export interface SpotLocation {
  x: number;
  y: number;
  z: number;
}

/** 引擎侧窄接口（供 Node 单测注入替身） */
export interface TickingPorts {
  /** 枚举全部维度标识（含自定义维度） */
  listDimensionIds(): string[];
  /** 取维度对象 */
  getDimension(id: string): {
    id: string;
    getEntities(options: { tags: string[] }): Entity[];
    spawnEntity(
      identifier: string,
      location: Vector3,
      options: { spawnEvent?: string },
    ): Entity;
  };
  /** 区块是否已加载（生成前置检查） */
  isChunkLoaded(dimensionId: string, location: Vector3): boolean;
  /** 生成实体（默认走维度对象，替身可覆盖） */
  spawnEntity(dimensionId: string, radius: number, location: Vector3): Entity;
  /** 延时调度（三步传送的座位等待用；替身可同步执行） */
  runAfterTicks(ticks: number, fn: () => void): void;
}

function defaultPorts(): TickingPorts {
  return {
    listDimensionIds: () => {
      try {
        // 实测 DimensionTypes.getAll() 含自定义维度（探针 dimtype:get-all 得到 4 项）
        return DimensionTypes.getAll().map((type) => type.typeId);
      } catch {
        // 枚举整体失败时返回空表：调用方得到「没有 ticking」，比抛错让清理中断安全
        return [];
      }
    },
    getDimension: (id) => world.getDimension(id) as never,
    isChunkLoaded: () => true,
    spawnEntity: (dimensionId, radius, location) => {
      const dimension = world.getDimension(dimensionId);
      const eventName = spawnEventOfRadius(radius);
      // **尖括号注入语法已废弃**，半径经 `spawnEvent` 指定的组件组设置
      return dimension.spawnEntity(
        TICKING_ENTITY_ID as never,
        location,
        eventName === undefined ? {} : { spawnEvent: eventName },
      );
    },
    runAfterTicks: (ticks, fn) => {
      systemRunTimeout(ticks, fn);
    },
  };
}

let ports: TickingPorts = defaultPorts();

/** 装配期/测试注入替身（生产路径不调用） */
export function setTickingPorts(next: Partial<TickingPorts>): void {
  ports = { ...ports, ...next };
}

/** 恢复默认端口 */
export function resetTickingPorts(): void {
  ports = defaultPorts();
}

/**
 * 列出某个假人名下的全部 ticking。
 *
 * **按主人标签筛，不按实体 id 筛**：实体 id 在重建后变化，而标签跟着实体走；这也使
 * 「重启后仍能枚举」成立——内存映射在重启后必然为空。
 */
export function listTickingOf(botId: number): Entity[] {
  if (!Number.isInteger(botId) || botId < 1) return [];

  const found: Entity[] = [];
  for (const dimensionId of ports.listDimensionIds()) {
    let dimension: ReturnType<TickingPorts["getDimension"]>;
    try {
      dimension = ports.getDimension(dimensionId);
    } catch {
      continue;
    }

    let entities: Entity[];
    try {
      entities = dimension.getEntities({ tags: [TICKING_TAG] });
    } catch {
      // 维度不可用（尚未加载）时跳过，不中断其余维度
      continue;
    }

    for (const entity of entities) {
      try {
        if (!entity.isValid) continue;
        const owner = ownerOfTags(entity.getTags());
        if (owner?.botId === botId) found.push(entity);
      } catch {
        // 实体在枚举与读标签之间失效：跳过
      }
    }
  }

  return found;
}

/**
 * 列出世界中全部 ticking（跨维度）。
 *
 * 只做枚举，不判定——是否孤儿由 `domain/Ticking.ts` 的 `orphanCheckOf` 决定。
 */
export function listAllTicking(): Array<{ entity: Entity; tags: string[] }> {
  const found: Array<{ entity: Entity; tags: string[] }> = [];

  for (const dimensionId of ports.listDimensionIds()) {
    let dimension: ReturnType<TickingPorts["getDimension"]>;
    try {
      dimension = ports.getDimension(dimensionId);
    } catch {
      continue;
    }

    let entities: Entity[];
    try {
      entities = dimension.getEntities({ tags: [TICKING_TAG] });
    } catch {
      continue;
    }

    for (const entity of entities) {
      try {
        if (!entity.isValid) continue;
        found.push({ entity, tags: entity.getTags() });
      } catch {
        // 实体在枚举与读标签之间失效：跳过
      }
    }
  }

  return found;
}

/** 生成结果 */
export interface SpawnTickingResult {
  ok: boolean;
  entity?: Entity;
  /** 因区块未加载而延后（调用方本轮跳过，下轮再试） */
  deferred: boolean;
  reason: string;
}

/**
 * 生成一只 ticking 并设置半径。
 *
 * **未加载区块中不能生成**：`spawnEntity` 在未加载区块会抛错。本函数先查 `isChunkLoaded`，
 * 未加载时返回「延后」而不是抛错——调用方据此本轮跳过，下一轮心跳再试。
 *
 * **生成失败 MUST NOT 使假人被判定为异常**：返回 `ok:false` 并带原因，由调用方决定是否记录。
 */
export function spawnTicking(input: {
  botId: number;
  location: SpotLocation;
  dimensionId: string;
  radius: number;
}): SpawnTickingResult {
  const { botId, location, dimensionId, radius } = input;

  if (!Number.isInteger(botId) || botId < 1)
    return { ok: false, deferred: false, reason: "缺少假人身份" };
  if (!location || typeof location.x !== "number")
    return { ok: false, deferred: false, reason: "缺少生成位置" };
  if (typeof dimensionId !== "string" || dimensionId.length === 0) {
    return { ok: false, deferred: false, reason: "缺少维度" };
  }

  const eventName = spawnEventOfRadius(radius);
  if (eventName === undefined)
    return {
      ok: false,
      deferred: false,
      reason: `半径 ${String(radius)} 不在 2~6 内`,
    };

  // 前置检查：区块未加载时不尝试，避免一次必然失败的生成
  if (
    !ports.isChunkLoaded(dimensionId, {
      x: location.x,
      y: location.y,
      z: location.z,
    })
  ) {
    return { ok: false, deferred: true, reason: "所在区块未加载" };
  }

  let entity: Entity;
  try {
    entity = ports.spawnEntity(dimensionId, radius, {
      x: location.x,
      y: location.y,
      z: location.z,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // **两类都算延后**：区块被卸载（竞态），或「已加载但还没在 tick」——
    // `isChunkLoaded` 只说明加载，`spawnEntity` 要求加载**且在 tick**（弱加载下锚点
    // 生效需要几刻）。把它当硬失败会让每次上线都刷一条假故障
    if (/unloaded|not loaded|not in a chunk currently loaded/iu.test(message))
      return {
        ok: false,
        deferred: true,
        reason: "生成时区块未就绪（加载或 tick 未生效）",
      };
    return { ok: false, deferred: false, reason: `生成失败：${message}` };
  }

  // 标签是唯一能从实体本身恢复「主人 + 半径」的载体，生成后立即打上
  const ownerTag = tickingTagOf(botId, radius);
  try {
    entity.addTag(TICKING_TAG);
    if (ownerTag.length > 0) entity.addTag(ownerTag);
  } catch (error) {
    // 打标签失败时移除实体：一只无法归属的 ticking 会被孤儿清理当无主删除，
    // 留着只会短暂加载一片无主区块
    const message = error instanceof Error ? error.message : String(error);
    try {
      entity.remove();
    } catch {
      // 移除也失败：由孤儿清理兜住
    }
    return { ok: false, deferred: false, reason: `打标签失败：${message}` };
  }

  return { ok: true, entity, deferred: false, reason: "" };
}

/** 单次操作结果 */
export interface TickingOpResult {
  ok: boolean;
  reason: string;
}

/**
 * 移除一只 ticking。
 *
 * **已失效或不可读的实体按「已不存在」处理**：重复移除不抛错。
 */
export function removeTicking(entity: Entity | undefined): TickingOpResult {
  if (!entity) return { ok: true, reason: "实体已不存在" };

  try {
    if (!entity.isValid) return { ok: true, reason: "实体已失效" };
  } catch {
    return { ok: true, reason: "实体不可读" };
  }

  try {
    entity.remove();
    return { ok: true, reason: "" };
  } catch (error) {
    return {
      ok: false,
      reason: `移除失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** 能承载座位的实体面（玩家型实体） */
export interface RideableHolder {
  id: string;
  isValid: boolean;
  dimension: { id: string };
  getComponent(type: string): unknown;
}

interface RideableComponent {
  getRiders(): Array<{ id: string }>;
  addRider(rider: Entity): boolean;
  ejectRiders(): void;
}

/**
 * 取座位组件。
 *
 * **用字面量而不是 `EntityComponentTypes` 枚举**：引擎只认这个字符串，而枚举在 Node 侧
 * 被桩替换后取不到值——本仓库其余 engine 模块（如 `EntityOps` 取 `minecraft:inventory`）
 * 同样用字面量，保持一致。
 */
const RIDEABLE_COMPONENT_ID = "minecraft:rideable";

function rideableOf(entity: RideableHolder): RideableComponent | undefined {
  const component = entity.getComponent(RIDEABLE_COMPONENT_ID) as
    RideableComponent | undefined;
  return component ?? undefined;
}

/** 读座位上现有乘客数（0 表示可安全跨维度传送） */
export function countPassengers(entity: RideableHolder | undefined): number {
  if (!entity) return 0;
  try {
    const rideable = rideableOf(entity);
    if (!rideable) return 0;
    return rideable.getRiders().length;
  } catch {
    return 0;
  }
}

/**
 * 让 ticking 骑乘到假人身上（合体）。
 *
 * **位置由座位派生，不由脚本设置坐标**：自己算坐标会产生移动滞后，也会让解体与合体的
 * 位置不一致。
 *
 * **不同维度的两者不能合体**：`addRider` 要求同维度。守卫放在本层而不是只放在调用方，
 * 是因为合体有多个调用点（心跳对账、传送三步、跨维度搬运），每个都记得先判维度是不可能的。
 */
export function mountTicking(
  ticking: Entity | undefined,
  fakePlayer: RideableHolder | undefined,
): TickingOpResult {
  if (!ticking || !fakePlayer) return { ok: false, reason: "缺少实体" };

  try {
    if (!ticking.isValid) return { ok: false, reason: "ticking 已失效" };
    if (!fakePlayer.isValid) return { ok: false, reason: "假人实体已失效" };
  } catch {
    return { ok: false, reason: "实体不可读" };
  }

  try {
    const tickingDimension = ticking.dimension.id;
    const playerDimension = fakePlayer.dimension.id;
    if (tickingDimension !== playerDimension) {
      return {
        ok: false,
        reason: `不同维度不能合体：ticking 在 ${tickingDimension}，假人在 ${playerDimension}`,
      };
    }
  } catch {
    // 读不到维度时继续尝试：实体刚失效的情况由后续 addRider 给出更准确的错
  }

  let rideable: RideableComponent | undefined;
  try {
    rideable = rideableOf(fakePlayer);
  } catch (error) {
    return {
      ok: false,
      reason: `读取座位组件失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!rideable) return { ok: false, reason: "假人实体没有座位组件" };

  // 已骑乘时直接返回成功：重复合体不该报错，否则心跳每次都要记一条失败
  try {
    if (rideable.getRiders().some((rider) => rider.id === ticking.id))
      return { ok: true, reason: "已在合体状态" };
  } catch {
    // 读不到乘客列表时继续尝试
  }

  try {
    const added = rideable.addRider(ticking);
    if (added) return { ok: true, reason: "" };

    // **返回 false 时补读一次乘客列表**：引擎可能已把它放上座位但仍返回 false，不能只凭返回值判定
    try {
      if (rideable.getRiders().some((rider) => rider.id === ticking.id))
        return { ok: true, reason: "" };
    } catch {
      // 读不到就按失败处理
    }
    return { ok: false, reason: "addRider 返回 false（可能被家族校验挡住）" };
  } catch (error) {
    return {
      ok: false,
      reason: `合体失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 让 ticking 离开假人（解体）。
 *
 * **解体不改变位置**：ticking 停在假人当时的位置，与合体时一致。
 *
 * **用 `ejectRiders()` 全部移出，而不是只移自己**：引擎在跨维度传送前要求
 * 「dismount passengers」（复数），假人的 rideable 有 2 个座位（双肩），只要还有任何
 * 一个乘客，传送就被拒。只 eject 自己会把「ticking 已解体但传送仍失败」留成最难排查的组合。
 *
 * **MUST NOT 在同帧复查乘客列表**：`ejectRiders()` 同步调用、异步生效，同帧复查必然仍读到
 * 原乘客（实测 0~5 刻才真正解除）。初版据此返回失败，后果是所有解体都报「仍有 N 个乘客」，
 * 而调用方（死亡解体、下线移除）以为失败——症状是死亡后 ticking 仍骑在尸体上。
 * 座位是否真的清空由需要它的调用方轮询确认（见 `teleportWithTicking`）。
 */
export function dismountTicking(
  ticking: Entity | undefined,
  fakePlayer: RideableHolder | undefined,
): TickingOpResult {
  if (!ticking) return { ok: false, reason: "缺少 ticking 实体" };

  let rideable: RideableComponent | undefined;
  try {
    if (!fakePlayer?.isValid) return { ok: false, reason: "假人实体已失效" };
    rideable = rideableOf(fakePlayer);
  } catch (error) {
    return {
      ok: false,
      reason: `读取座位组件失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (!rideable) return { ok: true, reason: "假人实体没有座位组件" };

  try {
    rideable.ejectRiders();
    return { ok: true, reason: "" };
  } catch (error) {
    return {
      ok: false,
      reason: `解体失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 判断一只 ticking 是否正骑乘在指定假人身上。
 *
 * **只对「存活假人」有意义**：死亡后尸体没有座位语义，ticking 即使仍挂在尸体上也
 * 不构成「合体」——死亡窗口的判据是「不跟随活着的假人」，不是引擎的骑乘关系。
 */
export function isMountedOn(
  ticking: Entity | undefined,
  fakePlayer: RideableHolder | undefined,
): boolean {
  if (!ticking || !fakePlayer) return false;

  // **逐字照参考（manager.js:2314）**：只读 `minecraft:riding` 组件。
  // 曾经改成「先读座位清单」以规避读数不可靠，但那不是参考行为；
  // 解体本身由心跳无条件调用，不依赖这里的读数。
  try {
    const riding = (
      ticking as unknown as {
        getComponent(
          type: string,
        ): { entityRidingOn?: { id?: string } } | undefined;
      }
    ).getComponent("minecraft:riding");
    if (!riding) return false;
    return (
      riding.entityRidingOn?.id ===
      (fakePlayer as unknown as { id?: string }).id
    );
  } catch {
    return false;
  }
}

/**
 * 把 ticking 传送到指定位置（含跨维度）。
 *
 * **ticking 单独传送，不随假人一起**：合体状态下假人无法穿越传送门。
 */
export function teleportTicking(
  ticking: Entity | undefined,
  location: SpotLocation,
  dimensionId: string,
): TickingOpResult {
  if (!ticking) return { ok: false, reason: "缺少实体" };
  if (!location) return { ok: false, reason: "缺少目标位置" };

  // 维度经端口取（与其余引擎调用同源，测试可注入替身）
  let dimension;
  try {
    dimension = ports.getDimension(dimensionId);
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    ticking.teleport(
      { x: location.x, y: location.y, z: location.z },
      { dimension: dimension as never },
    );
    return { ok: true, reason: "" };
  } catch (error) {
    return {
      ok: false,
      reason: `传送失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** system.runTimeout 的薄包装（早期执行阶段不可用，延迟到调用时再取） */
function systemRunTimeout(ticks: number, fn: () => void): void {
  void import("@minecraft/server").then(({ system }) =>
    system.runTimeout(fn, ticks),
  );
}

/**
 * 座位清空的**阶梯式检查点**（刻）。
 *
 * **为什么需要等待**：`ejectRiders()` 是同步调用，但引擎解除骑乘关系要若干刻才生效。
 * 实测 1 刻后复查仍读到乘客，同帧传送必被拒：
 * `needs to dismount passengers before teleporting to a different dimension!`
 *
 * **为什么是阶梯而不是固定间隔**：多数情况 5 刻内就清空，逐刻轮询是无谓查询；少数要更久。
 * 按 5 → 10 → 20 递增，总上限 35 刻（约 1.75 秒），既让常见情况快速通过，又给慢的情况留余量。
 *
 * **每次到检查点才查一次座位**，中间不查——查询本身要读组件，不必每刻做。
 */
export const PASSENGER_CLEAR_CHECKPOINTS: ReadonlyArray<number> = Object.freeze(
  [5, 10, 20],
);

/** 三步传送的结果 */
export interface TeleportWithTickingResult {
  ok: boolean;
  reason: string;
  /** 本次是否执行了解体 */
  dismounted: boolean;
  /** 本次是否执行了重新合体 */
  mounted: boolean;
  /** 是否推迟到下一帧（等待座位清空） */
  deferred: boolean;
}

/**
 * 把假人传送到目标位置，并在需要时先解体 ticking、传送后再合体。
 *
 * **合体状态下的 ticking MUST NOT 参与假人的传送**：架在肩上的乘客会让跨维度传送被引擎拒绝。
 * 三步固定为「解体 → 传送假人 → 搬 ticking 并合体」。
 *
 * **位置怎么写交给调用方**（`move`）：不同入口对写位置的要求不同——同步姿态要一次完成
 * 「换维度 + 定位 + 定朝向」（分两次会让实体中间闪现），重生回家要在传送后单独处理姿态回写。
 * 把这些差异塞进本函数会让它长出一堆互相干扰的开关。
 *
 * **同区块不解体**：合体状态下 ticking 随座位自动跟随，三步是多余动作。
 *
 * **等待座位清空时整个后续动作被推迟**（`defer`），窗口在推迟回调结束时闭合——否则会出现
 * 「已解体、等下次心跳再合体」的中间态。
 */
export function teleportWithTicking(input: {
  fakePlayer: RideableHolder | undefined;
  location: SpotLocation;
  dimensionId: string;
  /** 该假人名下现有的 ticking（调用方先枚举；空表表示无需三步） */
  tickings: Entity[];
  /** 是否跨区块（缺省按跨区块处理：多走一次三步的代价远小于漏解体） */
  crossesChunk?: boolean;
  /** 推迟一帧执行（需要等待座位清空时必需） */
  defer?(fn: () => void): void;
  /** 实际写位置的函数 */
  move(): TickingOpResult;
  /**
   * 推迟路径的最终结果回执（只在 `defer` 路径触发）。
   *
   * **为什么由本函数回传而不是让调用方猜**：推迟路径里「传送是否成功、还是等到超时放弃」
   * 只有这里知道；让上层根据日志推断，会把一次失败当成成功去登记位置与派发事件。
   */
  onDeferredDone?(result: { ok: boolean; reason: string }): void;
}): TeleportWithTickingResult {
  const fakePlayer = input.fakePlayer;
  if (!fakePlayer) {
    return {
      ok: false,
      reason: "缺少假人实体",
      dismounted: false,
      mounted: false,
      deferred: false,
    };
  }
  if (!input.location || typeof input.location.x !== "number") {
    return {
      ok: false,
      reason: "缺少目标位置",
      dismounted: false,
      mounted: false,
      deferred: false,
    };
  }

  const tickings = Array.isArray(input.tickings) ? input.tickings : [];
  const needsThreeSteps = tickings.length > 0 && input.crossesChunk !== false;

  // **跨维度：移除 ticking，而不是解体**（参考原理）。
  // 跨维度 teleport 后旧句柄会失效，搬运 + 合体必然报「ticking 已失效」；
  // 移除后由心跳在新维度按档位重建，是唯一可靠路径。
  if (!needsThreeSteps) {
    // 同区块或没有 ticking：直接写位置，合体状态保持不变
    const direct = input.move();
    return { ...direct, dismounted: false, mounted: false, deferred: false };
  }

  // 第一步：解体（下肩）
  let dismountedCount = 0;
  for (const ticking of tickings) {
    const result = dismountTicking(ticking, fakePlayer);
    if (result.ok) dismountedCount += 1;
    else
      console.warn(`[mockplayer3] 传送前解体 ticking 失败：${result.reason}`);
  }

  const stillOccupied = countPassengers(fakePlayer);
  if (stillOccupied > 0) {
    if (typeof input.defer !== "function") {
      return {
        ok: false,
        reason: `传送前仍有 ${stillOccupied} 个乘客（跨维度传送要求座位全空）`,
        dismounted: dismountedCount > 0,
        mounted: false,
        deferred: false,
      };
    }

    // 把「等待座位清空 → 传送 → 搬运 → 合体」整体推迟，按阶梯检查点轮询
    input.defer(() => {
      const finish = (): void => {
        const moved = input.move();
        if (!moved.ok) {
          console.warn(`[mockplayer3] 座位清空后传送仍失败：${moved.reason}`);
          for (const ticking of tickings) mountTicking(ticking, fakePlayer);
          input.onDeferredDone?.({ ok: false, reason: moved.reason });
          return;
        }
        for (const ticking of tickings) {
          const movedTicking = teleportTicking(
            ticking,
            input.location,
            input.dimensionId,
          );
          if (!movedTicking.ok)
            console.warn(
              `[mockplayer3] 传送后搬运 ticking 失败：${movedTicking.reason}`,
            );
        }
        for (const ticking of tickings) {
          const mounted = mountTicking(ticking, fakePlayer);
          if (!mounted.ok)
            console.warn(
              `[mockplayer3] 传送后合体 ticking 失败：${mounted.reason}`,
            );
        }
        // 推迟路径的成功回执：调用方据此登记位置并派发事件（失败分支各自已回执）
        input.onDeferredDone?.({ ok: true, reason: "" });
      };

      // 放弃时把 ticking 合回去，绝不留在解体状态
      const giveUp = (remaining: number): void => {
        console.warn(
          `[mockplayer3] 等待 ${PASSENGER_CLEAR_CHECKPOINTS.join("/")} 刻后座位仍有 ${remaining} 个乘客，放弃跨维度传送`,
        );
        for (const ticking of tickings) mountTicking(ticking, fakePlayer);
        input.onDeferredDone?.({
          ok: false,
          reason: `等待座位清空超时（仍有 ${remaining} 个乘客）`,
        });
      };

      const checkAt = (index: number): void => {
        // 实体可能在等待期间失效（区块卸载、被移除）：失效就没必要再等
        let alive = true;
        try {
          alive = fakePlayer.isValid;
        } catch {
          alive = false;
        }
        if (!alive) {
          console.warn(
            "[mockplayer3] 等待座位清空期间假人实体失效，放弃跨维度传送",
          );
          return;
        }

        const remaining = countPassengers(fakePlayer);
        if (remaining === 0) {
          finish();
          return;
        }
        if (index >= PASSENGER_CLEAR_CHECKPOINTS.length) {
          giveUp(remaining);
          return;
        }

        ports.runAfterTicks(PASSENGER_CLEAR_CHECKPOINTS[index]!, () =>
          checkAt(index + 1),
        );
      };

      checkAt(0);
    });

    return {
      ok: true,
      reason: "等待座位清空，传送已推迟",
      dismounted: dismountedCount > 0,
      mounted: false,
      deferred: true,
    };
  }

  // 第二步：写位置
  const moved = input.move();
  if (!moved.ok)
    return {
      ...moved,
      dismounted: dismountedCount > 0,
      mounted: false,
      deferred: false,
    };

  // 第三步：ticking 单独搬运 + 重新合体
  for (const ticking of tickings) {
    const movedTicking = teleportTicking(
      ticking,
      input.location,
      input.dimensionId,
    );
    if (!movedTicking.ok)
      console.warn(
        `[mockplayer3] 传送后搬运 ticking 失败：${movedTicking.reason}`,
      );
  }

  let mountedCount = 0;
  for (const ticking of tickings) {
    const result = mountTicking(ticking, fakePlayer);
    if (result.ok) mountedCount += 1;
    else
      console.warn(`[mockplayer3] 传送后合体 ticking 失败：${result.reason}`);
  }

  return {
    ok: true,
    reason: "",
    dismounted: dismountedCount > 0,
    mounted: mountedCount > 0,
    deferred: false,
  };
}

/**
 * 判断一只实体是否是本模组的 ticking。
 *
 * 供实体加载钩子使用：那里只拿到一个实体，需要先快速筛掉绝大多数。
 */
export function isTickingEntity(entity: Entity | undefined): boolean {
  if (!entity) return false;
  try {
    if (!entity.isValid) return false;
    if (entity.typeId !== TICKING_ENTITY_ID) return false;
    return isTickingTags(entity.getTags());
  } catch {
    return false;
  }
}
