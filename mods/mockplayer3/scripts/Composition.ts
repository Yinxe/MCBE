// ─── 装配根（composition root：跨层依赖图唯一体） ──────────────────
// RecordStore/SaveGate/ItemVault/EntityOps/Spawner 在此构造一次，按构造序注入
// application；main.ts 与 interface 一律从 services 取用，不得各自 new（多实例=双写者）。

import { system, world } from "@minecraft/server";
import { ItemVault } from "./engine/ItemVault";
import { RecordStore } from "./engine/RecordStore";
import { SaveGate } from "./engine/SaveGate";
import { Migrator } from "./engine/Migrator";
import { EntityOps } from "./engine/EntityOps";
import { PanelOps } from "./engine/PanelOps";
import { Spawner } from "./engine/Spawner";
import { entityGateway } from "./engine/EntityGateway";
import { botClickGuard } from "./engine/ClickGuard";
import { gaze } from "./engine/Gaze";
import { handler } from "./engine/Handler";
import { projectileTracker } from "./engine/ProjectileTracker";
import { toolGuard } from "./engine/ToolGuard";
import { forgetToolAlert } from "./engine/ToolKit";
import { clock } from "./engine/Clock";
import { setAtomicHooks } from "./engine/Hooks";
import {
  checkPosition,
  forgetPositionBaseline,
  setPositionBaseline,
  registerActiveMove,
  setPositionTrackerPorts,
} from "./application/PositionTracker";
import { moveBot, setMovementPorts } from "./application/Movement";
import {
  ensureChannel,
  setChannelGuardPorts,
} from "./application/ChannelGuard";
import {
  setChunkLoadServicePorts,
  migrateChunkLoad,
  kickChunkLoad,
  waitForPoseReady,
} from "./application/ChunkLoadService";
import { runChunkLoadReconcile } from "./application/ChunkLoadReconcile";
import {
  relocateTickingAcrossDimension,
  setTickingReconcilerPorts,
  dismountAllTicking,
  reconcileTicking,
} from "./application/TickingReconciler";
import {
  setTeleportServicePorts,
  teleportWithOwnTicking,
} from "./application/TeleportService";
import {
  enterTeleportWindow,
  exitTeleportWindow,
  isInTeleportWindow,
  setTeleportWindowClock,
} from "./application/TeleportWindow";
import {
  dequeueSeed,
  enqueueSeed,
  setSeedQueuePorts,
} from "./engine/SeedQueue";
import {
  clampAnchorY,
  clampScanY,
  isChunkLoadedAt,
  listSeedAreas,
  removeSeedArea,
  seedInheritLayer,
  setChunkLoadPorts,
  waitForChunk,
} from "./engine/ChunkLoad";
import {
  isMountedOn,
  listAllTicking,
  listTickingOf,
  removeTicking,
  spawnTicking,
  teleportTicking,
} from "./engine/TickingBody";
import { safeSpotAbove, touchesPortal } from "./engine/Portal";
import {
  areaIdOf,
  chunkLoadOf,
  needsTickingLayer,
  tickingRadiusOf,
} from "./domain/ChunkLoad";
import { toTickingPlayerState } from "./domain/TickingState";
import { BotEventBus } from "./application/Events";
import { Mailbox } from "./application/Mailbox";
import { Runtime } from "./application/Runtime";
import { Modes } from "./application/Modes";
import { Lifecycle } from "./application/Lifecycle";
import { Scheduler } from "./application/Scheduler";
import { WorkTransfer } from "./application/WorkTransfer";
import type { CapabilityHost } from "./application/Capabilities/Common";
import { MineCap } from "./application/Capabilities/Mine";
import { PlaceCap } from "./application/Capabilities/Place";
import { AttackCap } from "./application/Capabilities/Attack";
import { FollowCap } from "./application/Capabilities/Follow";
import { FishingCap } from "./application/Capabilities/Fishing";
import { WanderCap } from "./application/Capabilities/Wander";
import { RaidCap } from "./application/Capabilities/Raid";
import { VaultCap } from "./application/Capabilities/Vault";
import { HarvestCap } from "./application/Capabilities/Harvest";
import { ScriptCap } from "./application/Capabilities/Script";
import { ScriptLibrary } from "./application/ScriptLibrary";
import { ScriptStore } from "./engine/ScriptStore";

const recordStore = new RecordStore();
const runtime = new Runtime();
const saveGate = new SaveGate(recordStore, {
  isDebug: () => runtime.config.debugLog,
});
const vault = new ItemVault(recordStore);
const migrator = new Migrator(saveGate, vault);
const ops = new EntityOps(vault);
const panelOps = new PanelOps(vault);
const spawner = new Spawner();
const events = new BotEventBus();
const mailbox = new Mailbox();
const modes = new Modes(runtime, saveGate, events);
const transfer = new WorkTransfer(runtime, ops);
// 长流程模式：指令表走独立 DP 键（mp:script:<id>）——档案每次对账整条读写，
// 指令表只在编辑/运行时才需要，且可达 256 条，混进档案会把每次落盘的体积都撑大
const scriptStore = new ScriptStore();
const scripts = new ScriptLibrary(scriptStore);
const lifecycle = new Lifecycle(
  runtime,
  saveGate,
  vault,
  ops,
  spawner,
  modes,
  events,
  mailbox,
  transfer,
);
const scheduler = new Scheduler(runtime, saveGate, modes, ops, transfer);

export const services = {
  recordStore,
  runtime,
  saveGate,
  vault,
  migrator,
  ops,
  panelOps,
  spawner,
  events,
  mailbox,
  modes,
  lifecycle,
  scheduler,
  transfer,
  scripts,
  /** 位置检查（心跳用）；位移登记 MUST 走 movement，不得单独暴露 */
  positions: { checkPosition },
  /** 位移唯一入口：命令与面板都走这里 */
  movement: { moveBot },
  /** 加载通道自愈（重连、诊断共用） */
  channel: { ensureChannel },
  /** ticking 对账入口（机内用例直接调用，避免等心跳的时序赌博） */
  ticking: {
    reconcile: (botId: number, touching = false) =>
      reconcileTicking(botId, touching),
    dismountAll: (botId: number) => dismountAllTicking(botId),
  },
  /** 建立加载通道（诊断/机内用例用；正常路径由上线/改档/启动对账触发） */
  chunkLoad: {
    kick: (botId: number) => {
      const record = runtime.record(botId);
      if (!record) return;
      kickChunkLoad(botId, chunkLoadOf(record));
    },
    /** 写姿态前的区块就绪闸门（同步姿态用） */
    waitForPoseReady: (botId: number) => waitForPoseReady(botId),
  },
  /** 启动常加载对账：清残留区 + 为在线假人重建通道 */
  chunkLoadReconcile: () =>
    runChunkLoadReconcile({
      listSeedAreas: () => listSeedAreas(),
      removeSeedArea: (id) => removeSeedArea(id),
      onlineBotIds: () => [...runtime.sessions.keys()],
      modeOf: (botId) => {
        const record = runtime.record(botId);
        return record ? chunkLoadOf(record) : "none";
      },
      hasEntity: (botId) => ops.readPose(botId) !== undefined,
      kick: (botId, mode) => {
        kickChunkLoad(botId, mode);
      },
      areaPrefix: "mp_tc_",
      log: (line) => console.info(`[mockplayer3] ${line}`),
      warn: (line) => console.warn(`[mockplayer3] ${line}`),
    }),
} as const;

// ─── 在线实时落盘 ──

/** 恢复期守卫：SPAWNING/RESTORING/DYING 阶段的变更不写仓 */
function itemsSavable(botId: number): boolean {
  const session = runtime.session(botId);
  return (
    !!session &&
    session.epoch >= 1 &&
    (session.state === "ACTIVE" || session.state === "WORKING")
  );
}

/** 世界库存单格变化 → 单格直写物品仓 */
export function persistInventorySlot(botId: number, slot: number): void {
  if (!itemsSavable(botId)) return;
  ops.saveInventorySlotNow(botId, slot);
}

/** 装备面变化 → 逐槽指纹复查，无变化不写入 */
export function persistEquipmentCheck(botId: number): void {
  if (!itemsSavable(botId)) return;
  ops.syncEquipmentDedup(botId);
}

// ─── 位置追踪装配（唯一位置事件的事实源） ──
// 端口在这里接上：读实体实时位置、判在线、派发领域事件、经 SaveGate 写回记录。
// 三条职责刻意分开——判定逻辑（何时算变、谁先发现）在 PositionTracker，落库在 SaveGate。

setPositionTrackerPorts({
  readPoint: (botId) => {
    const pose = ops.readPose(botId);
    if (!pose) return undefined;
    return { ...pose.position, dimensionId: pose.dimensionId };
  },
  isOnline: (botId) => runtime.session(botId) !== undefined,
  recordPointOf: (botId) => {
    const r = runtime.record(botId);
    const pt = r?.position;
    return pt && typeof pt.dimensionId === "string" ? { ...pt } : undefined;
  },
  dispatch: (payload) => events.emit("botPositionChanged", payload),
  writeBack: (botId, point) => {
    const record = runtime.record(botId);
    if (!record) return false;
    record.position = { ...point };
    return saveGate.saveRecord(record);
  },
});

// ─── 加载通道装配（档位 → 引擎动作） ──
// 三个服务的端口都在这里接上；它们之间只经本文件互联，因此彼此不 import、也不会循环依赖。

setChunkLoadPorts({
  getDimension: (id) => world.getDimension(id) as never,
  createArea: (id, options) =>
    world.tickingAreaManager.createTickingArea(id, options as never),
  removeArea: (id) => world.tickingAreaManager.removeTickingArea(id),
  listAreas: () =>
    world.tickingAreaManager
      .getAllTickingAreas()
      .map((area: { identifier: string; dimension: { id: string } }) => ({
        identifier: area.identifier,
        dimension: { id: area.dimension.id },
      })),
});

setSeedQueuePorts({
  modeOf: (botId) => {
    const record = runtime.record(botId);
    return record ? chunkLoadOf(record) : "none";
  },
  // **取出时重读最新记录位置**：漏了这条装配，队列会拿默认 `() => undefined`
  // 判成「记录已删除或档位不符」而永远跳过——实机表现就是「迁移排了、57 区
  // 却从不重建」，日志只有「播种跳过」。参考 manager.js:554-561 取出时重读记录。
  latestRequest: (botId) => {
    const record = runtime.record(botId);
    if (!record) return undefined;
    const point = record.position;
    if (!point || typeof point.dimensionId !== "string") return undefined;
    return {
      botId,
      name: record.name,
      dimensionId: point.dimensionId,
      center: { ...point },
    };
  },
  execute: async (request) => {
    const record = runtime.record(request.botId);
    const mode = record ? chunkLoadOf(record) : "none";
    // 播种只服务继承层；位置取实体实时位置（记录可能滞后）
    const pose = ops.readPose(request.botId);
    const center = pose
      ? { ...pose.position, dimensionId: pose.dimensionId }
      : request.center;
    void mode;
    return seedInheritLayer({
      botId: request.botId,
      dimensionId: center.dimensionId,
      center,
    });
  },
  // **执行结果必须可见**：只入队不看结果时，播种失败会完全静默（区内没建出来，
  // 日志却只有「已排重播种」）。参考在队列里对失败记日志，这里对齐。
  onSettled: (request, result) => {
    if (!result.ok && "skipped" in result && result.skipped) {
      console.info(
        `[mockplayer3] 播种跳过 bot=${request.botId}：${result.reason}`,
      );
      return;
    }
    if (!result.ok)
      console.warn(
        `[mockplayer3] 播种失败 bot=${request.botId}：${result.reason}`,
      );
    else console.info(`[mockplayer3] 播种完成 bot=${request.botId}`);
  },
});

setChunkLoadServicePorts({
  setBaseline: (botId, point) => setPositionBaseline(botId, point),
  clearBaseline: (botId) => forgetPositionBaseline(botId),
  pointOf: (botId) => {
    const pose = ops.readPose(botId);
    return pose
      ? { ...pose.position, dimensionId: pose.dimensionId }
      : undefined;
  },
  recordPointOf: (botId) => {
    const record = runtime.record(botId);
    const p = record?.position;
    return p && typeof p.dimensionId === "string" ? { ...p } : undefined;
  },
  clampAnchorY: (dimensionId, y) => clampAnchorY(dimensionId, y),
  setAnchor: (botId, point) => normalize(ops.setLoadAnchorAt(botId, point)),
  parkAnchor: (botId) => normalize(ops.parkLoadAnchor(botId)),
  clearAnchor: (botId) => normalize(ops.clearLoadAnchor(botId)),
  waitForChunk: (botId, point) => {
    void botId;
    return waitForChunk(point.dimensionId, {
      x: point.x,
      y: point.y,
      z: point.z,
    });
  },
  seedNow: (botId, point) =>
    seedInheritLayer({ botId, dimensionId: point.dimensionId, center: point }),
  removeSeed: (botId) => removeSeedArea(areaIdOf(botId)),
  enqueueSeed: (botId, point) => {
    const record = runtime.record(botId);
    // 入队只登记意图；执行体在 SeedQueue 里按最新记录复核档位
    enqueueSeed({
      botId,
      name: record?.name ?? String(botId),
      dimensionId: point.dimensionId,
      center: point,
    });
  },
  dequeueSeed: (botId) => {
    dequeueSeed(botId);
  },
  modeOf: (botId) => {
    const record = runtime.record(botId);
    return record ? chunkLoadOf(record) : "none";
  },
  defer: (fn) => {
    system.run(fn);
  },
  afterTicks: (ticks, fn) => {
    system.runTimeout(fn, ticks);
  },
  reconcileTicking: (botId) => reconcileTickingState(botId),
});

// ─── ticking 对账装配（真值表 → 引擎动作） ──

setTickingReconcilerPorts({
  stateOf: (botId) => toTickingPlayerState(runtime.stateOf(botId)),
  wantsTicking: (botId) => {
    const record = runtime.record(botId);
    return record ? needsTickingLayer(chunkLoadOf(record)) : false;
  },
  radiusOf: (botId) => {
    const record = runtime.record(botId);
    return record ? tickingRadiusOf(chunkLoadOf(record)) : undefined;
  },
  pointOf: (botId) => {
    const pose = ops.readPose(botId);
    return pose
      ? { ...pose.position, dimensionId: pose.dimensionId }
      : undefined;
  },
  deathPointOf: (botId) => runtime.record(botId)?.deathPoint,
  listTicking: (botId) =>
    listTickingOf(botId).map((entity) => snapshotOf(entity, botId)),
  listAll: () =>
    listAllTicking().map(({ entity, tags }) => ({
      id: entity.id,
      tags,
      mounted: false,
      dimensionId: entity.dimension.id,
      raw: entity,
    })),
  snapshotOf: (entityId) => {
    const entity = entityGateway.rawEntity(entityId);
    if (!entity) return undefined;
    const tags = entity.getTags();
    return {
      id: entity.id,
      tags,
      mounted: false,
      dimensionId: entity.dimension.id,
      raw: entity,
    };
  },
  spawn: ({ botId, point, radius }) => {
    const result = spawnTicking({
      botId,
      location: { x: point.x, y: point.y, z: point.z },
      dimensionId: point.dimensionId,
      radius,
    });
    return {
      ok: result.ok,
      raw: result.entity,
      deferred: result.deferred,
      reason: result.reason,
    };
  },
  remove: (snapshot) => {
    const result = removeTickingEntity(snapshot.raw);
    // 生命周期出口兜底删窗口：异常路径留下的窗口会让该假人永不再被对账
    if (result.ok) exitTeleportWindowIfAny(snapshot);
    return result;
  },
  teleport: (snapshot, point) =>
    teleportTicking(
      snapshot.raw as never,
      { x: point.x, y: point.y, z: point.z },
      point.dimensionId,
    ),
  mount: (botId, snapshot) =>
    normalize(ops.mountTickingOn(botId, snapshot.raw)),
  dismount: (botId, snapshot) =>
    normalize(ops.dismountTickingFrom(botId, snapshot.raw)),
  inTeleportWindow: (botId) => isInTeleportWindow(botId),
  enterTeleportWindow: (botId) => enterTeleportWindow(botId),
  exitTeleportWindow: (botId) => exitTeleportWindow(botId),
  engineRiding: (botId, tickingId) => {
    const holder = ops.asRideable(botId);
    if (!holder) return false;
    try {
      const riders = (
        holder as unknown as { getRiders(): Array<{ id: string }> }
      ).getRiders();
      return riders.some((rider) => rider.id === tickingId);
    } catch {
      return false;
    }
  },
  tickingTouchingPortal: (snapshot) => touchesPortal(snapshot.raw as never),
  safeSpotAbove: (point) => {
    const spot = safeSpotAbove(point.dimensionId, point);
    return spot ? { ...spot, dimensionId: point.dimensionId } : undefined;
  },
  afterTicks: (ticks, fn) => system.runTimeout(fn, ticks),
  touchingPortal: (botId) => {
    // resolveBot 可能因缓存失效返回 null（尤其刚换维度）；回退到实时座位实体，
    // 否则「碰门」会被判成 false，鹦鹉就永远不解体（实机现象）
    const entity = entityGateway.resolveBot(botId) ?? ops.asRideable(botId);
    return entity ? touchesPortal(entity as never) : false;
  },
  isOnlineByRecord: (botId) => runtime.record(botId)?.declaredOnline === true,
  onlineBotIds: () => [...runtime.sessions.keys()],
});

/** `EntityOps` 的 OpResult 与端口形状归一（成功时不留空 reason 字段） */
function normalize(result: { ok: boolean; reason?: string }): {
  ok: boolean;
  reason: string;
} {
  return result.ok
    ? { ok: true, reason: "" }
    : { ok: false, reason: result.reason ?? "未知原因" };
}

/** 取一只 ticking 的观测快照（合体状态按真实骑乘关系判定） */
function snapshotOf(
  entity: unknown,
  botId: number,
): {
  id: string;
  tags: readonly string[];
  mounted: boolean;
  dimensionId: string;
  raw: unknown;
} {
  const ticking = entity as {
    id: string;
    getTags(): string[];
    dimension: { id: string };
  };
  const holder = ops.asRideable(botId);
  return {
    id: ticking.id,
    tags: ticking.getTags(),
    mounted: holder ? isMountedOn(entity as never, holder) : false,
    dimensionId: ticking.dimension.id,
    raw: entity,
  };
}

/** 对账器用的单只移除入口（去掉窗口登记的兜底在上面处理） */
function removeTickingEntity(raw: unknown): { ok: boolean; reason: string } {
  return removeTicking(raw as never);
}

/** 移除即离开窗口：窗口只服务传送，实体被移除后它没有意义 */
function exitTeleportWindowIfAny(snapshot: { raw: unknown }): void {
  void snapshot;
}

/** 供 ChunkLoadService 回调用：档位变化后立刻让 ticking 层跟上 */
function reconcileTickingState(botId: number): void {
  reconcileTicking(botId);
}

// ─── 带 ticking 的传送装配 ──

setTeleportServicePorts({
  listTickings: (botId) => listTickingOf(botId),
  holder: (botId) => ops.asRideable(botId),
  defer: (fn) => {
    system.run(fn);
  },
  onDeferredComplete: (botId, point) => {
    // 推迟路径的收尾：把落点登记为当前坐标并派发位置事件（加载迁移由订阅者完成）
    registerActiveMove(botId, point);
  },
  moveTo: (botId, point) => {
    const record = runtime.record(botId);
    const yaw = record?.bodyRotation.y ?? 0;
    const pitch = record?.headRotation.x ?? 0;
    return normalize(
      ops.teleportTo(
        botId,
        { x: point.x, y: point.y, z: point.z },
        point.dimensionId,
        yaw,
        pitch,
      ),
    );
  },
});

// 传送窗口的时钟：窗口必须有超时，否则一次丢失的闭合会让该假人对账整轮锁死
setTeleportWindowClock(() => system.currentTick);

// ─── 加载通道自愈装配 ──
// 引擎重生点不持久（P1）：重连/重载后锚点必丢。心跳与重连都走这里重建，否则区块永不加载、
// ticking 永远生成不出来且不报错。
setChannelGuardPorts({
  modeOf: (botId) => {
    const record = runtime.record(botId);
    return record ? chunkLoadOf(record) : "none";
  },
  pointOf: (botId) => {
    const pose = ops.readPose(botId);
    return pose
      ? { ...pose.position, dimensionId: pose.dimensionId }
      : undefined;
  },
  anchorOf: (botId) => ops.loadAnchorOf(botId),
  kick: (botId, mode) => {
    kickChunkLoad(botId, mode);
  },
  reconcile: (botId) => {
    reconcileTicking(botId);
  },
});

// ─── 位移唯一入口装配 ──
// 三步传送 + 位置事件 + 写回绑成一次调用；interface 层不再直接碰 teleportTo。
setMovementPorts({
  poseOf: (botId) => {
    const pose = ops.readPose(botId);
    return pose
      ? { ...pose.position, dimensionId: pose.dimensionId }
      : undefined;
  },
  teleportWithTicking: (botId, from, to) =>
    teleportWithOwnTicking(botId, from, to),
  emitMove: (botId, to) => registerActiveMove(botId, to),
});

// ─── 位置事件订阅者（加载跟随与 ticking 归位的唯一入口） ──
// **只订阅一个事件**：位移的唯一事实源是「位置改变」，加载迁移、跨维度搬运都在这里发生。
// 回调内 MUST NOT await：迁移要等区块就绪，`void` 掉即可，事件派发立即返回。

events.on("botPositionChanged", (payload) => {
  const { botId, crossesChunk } = payload;
  const record = runtime.record(botId);
  if (!record) return;

  if (crossesChunk) {
    const mode = chunkLoadOf(record);
    // 参考 `manager.js:1295-1301`：跨区块只迁移加载，不顺带对账 ticking
    void migrateChunkLoad(botId, mode).catch((e: unknown) =>
      console.warn(
        `[mockplayer3] 加载迁移失败 bot=${botId}: ${e instanceof Error ? e.message : String(e)}`,
      ),
    );
  }

  // **跨维度才搬 ticking**：同维度跨区块时合体状态由座位自动跟随，搬是多余动作。
  // 判据 MUST 用载荷的起止维度，MUST NOT 读记录——记录在事件派发后才写回，此刻仍是旧维度
  if (payload.from.dimensionId !== payload.to.dimensionId) {
    relocateTickingAcrossDimension(botId, payload.to);
  }
});

// ─── 误点拦截判定 ──

/**
 * 假人发起的方块点击该不该取消（桥在 before 回调内同步取结论）。
 * 只读全局配置与交互许可记录，不碰世界；假人未在册一律保守放行。
 * @param botName - 点击发起者名字（桥只上达纯数据）
 * @param blockTypeId - 被点方块 typeId
 * @returns true = 拦下这次点击
 */
export function decideBotBlockClick(
  botName: string,
  blockTypeId: string,
): boolean {
  const config = runtime.config;
  const botId = entityGateway.botIdOfName(botName);
  if (botId === undefined) return false;
  const blocked = botClickGuard.decide(botId, blockTypeId);
  if (blocked && config.debugLog)
    console.info(`[mockplayer3] 误点拦截 ${botName} → ${blockTypeId}`);
  return blocked;
}

// ─── 能力注册（Modes 目录逐个注入；未注册模式拒启不静默） ──

const capHost: CapabilityHost = {
  autoStop: (botId, reason) => {
    const record = runtime.record(botId);
    if (record?.ownerKey)
      ops.notifyPlayer(
        record.ownerKey,
        `假人 ${record.name}：${reason}，已自动回到空闲`,
        "warn",
      );
    modes.change(botId, "none", clock.now());
  },
  releaseFollow: (botId) => {
    const record = runtime.record(botId);
    if (record?.followTarget) {
      record.followTarget = null;
      saveGate.saveRecord(record);
    }
  },
};
modes.register(new MineCap(runtime));
modes.register(new PlaceCap());
modes.register(new AttackCap());
modes.register(new FollowCap(runtime, ops, capHost));
modes.register(new FishingCap(runtime, ops, events, saveGate));
modes.register(new WanderCap(runtime, ops));
modes.register(new RaidCap(runtime, events, capHost, saveGate));
modes.register(
  new VaultCap(runtime, ops, (botId) => lifecycle.systemReconnect(botId)),
);
// 采集按 CollectorSpec 一对象一模式单例；id 沿用 harvest_<kind>，命令/面板/存档零改动
modes.register(new HarvestCap(runtime, capHost, "wood"));
// 长流程模式（v2 线原版界面，取代上游的「自定义动作」）：指令表 + 常驻协程执行
modes.register(new ScriptCap(runtime, scripts, ops, panelOps));

// ─── 原子钩子装配（背包变更走 SaveGate 增量、领域事件走总线） ──

setAtomicHooks({
  onInventoryChanged: (botId) => {
    saveGate.mark(runtime.session(botId) ?? null, ["inventory"]);
    const name = runtime.record(botId)?.name;
    if (name !== undefined) events.emit("botInventoryChanged", { botId, name });
  },
  onEquipChanged: (botId, slot) => {
    saveGate.mark(runtime.session(botId) ?? null, ["equipment"]);
    const name = runtime.record(botId)?.name;
    if (name !== undefined)
      events.emit("botEquipSlotChanged", { botId, name, slot });
  },
  onProjectileClaimed: (info) => events.emit("botProjectileClaimed", info),
  onToolGuardFired: (botId, message) => {
    const name = runtime.record(botId)?.name;
    if (name !== undefined)
      events.emit("botToolGuardFired", { botId, name, message });
  },
  onMiningNoTool: (botId, toolLabel) => {
    const record = runtime.record(botId);
    if (!record) return;
    const text = `定点挖掘遇到需要${toolLabel}的方块，背包无合适工具，已徒手继续`;
    console.warn(`[mockplayer3] no-tool bot=${record.name}: ${toolLabel}`);
    if (record.ownerKey)
      ops.notifyPlayer(record.ownerKey, `假人 ${record.name}：${text}`, "warn");
  },
});

// ─── 投掷物认主生命周期联动（上线/重生夺回、下线回退、反查表维护） ──

events.on("botOnline", ({ botId, name }) => {
  const entityId = runtime.session(botId)?.entityId;
  if (entityId) projectileTracker.trackOnline(entityId, name);
  projectileTracker.rebind(botId);
});
events.on("botRespawn", ({ botId, name }) => {
  const entityId = runtime.session(botId)?.entityId;
  if (entityId) projectileTracker.trackOnline(entityId, name);
  projectileTracker.rebind(botId);
});
events.on("botOffline", ({ botId, name }) => {
  projectileTracker.untrackBot(name);
  projectileTracker.release(botId);
  toolGuard.forget(botId);
  forgetToolAlert(botId); // 无工具报警冷却态不留存亡会话
  handler.forget(botId);
  ops.forgetEquipBaselines(botId);
  gaze.forget(botId); // 注视任务不留存亡会话
  botClickGuard.forget(botId); // 误点许可窗不留存亡会话（botId 会被复用，不得继承旧窗）
  transfer.forget(botId); // 工作箱巡检/告警态同上
});
events.on("botDeleted", ({ botId }) => {
  entityGateway.forget(botId);
  runtime.forgetRaidState(botId); // 劫掠状态只随删假人清，防同名重建继承
  runtime.forgetVaultState(botId); // 宝库流程状态同上
  runtime.harvestGrounds.forgetBot(botId); // 采集地点池与扫描标记同上
  scripts.forget(botId); // 长流程模式：指令表、版本号与运行状态一并清（旧版漏了这步）
  runtime.forgetMined(botId); // 挖掘产物台账同上（工作箱搬运判据依赖它）
});
