// ─── mockplayer3 入口（4-Phase 组合根） ────────────────────────────
// 只装配不实现。startup 事件内只注册命令目录（维度由行为包 JSON 声明）。
// worldLoad 后 system.run 一拍装配——对账、桥、时钟、调度器、通知。
import { system, world } from "@minecraft/server";
import { trySendMessage } from "@mc-toolchain/mod-common";
import {
  services,
  persistInventorySlot,
  persistEquipmentCheck,
  decideBotBlockClick,
} from "./Composition";
import { registerCommands } from "./interface/CmdKit";
import { ALL_COMMANDS } from "./interface/Commands";
import { installBridges } from "./engine/Bridges";
import { installNotify } from "./interface/Notify";
import { installCompatWarning } from "./interface/CompatWarning";
import { installClaimReport } from "./interface/ClaimReport";
import { installVaultRelocation } from "./application/VaultRelocation";
import {
  onBotInteract,
  onRealPlayerBlockClick,
  onTokenItemUse,
} from "./interface/Panels/Menu";
import { clock } from "./engine/Clock";
import { entityGateway } from "./engine/EntityGateway";
import { projectileTracker } from "./engine/ProjectileTracker";
import { toolGuard } from "./engine/ToolGuard";
import { installTestingEntry } from "./testing/entry";
import { openChunkView } from "./interface/Panels/ChunkView";
import { CHUNK_LOAD_MODE, needsTickingLayer } from "./domain/ChunkLoad";
import { waitForChunk } from "./engine/ChunkLoad";
import { listTickingOf } from "./engine/TickingBody";
import { checkPosition } from "./application/PositionTracker";
import {
  runBootReconcile,
  runShutdownCleanup,
} from "./application/BootLifecycle";
import {
  markTickingInitialized,
  onTickingLoaded,
  reconcileTickingAll,
  sweepOrphanTicking,
} from "./application/TickingReconciler";
import { listSeedAreas, removeSeedArea } from "./engine/ChunkLoad";
import { listAllTicking, removeTicking } from "./engine/TickingBody";
import { clearSeedQueue } from "./engine/SeedQueue";

system.beforeEvents.startup.subscribe((event) => {
  // 维度由行为包 JSON 声明，随包加载，startup 只做命令注册
  registerCommands(event.customCommandRegistry, ALL_COMMANDS);
});

// 实机测试入口：脚本事件订阅在模块求值时建立，`/reload` 后即可用。
// 只认显式 `/scriptevent mp:recordtest ...`，不改变任何默认行为。
installTestingEntry();

/** 装配只跑一次（worldLoad 与兜底双路径，不赌幂等） */
let booted = false;

async function boot(): Promise<void> {
  if (booted) return;
  booted = true;
  // 旧档迁移须在启动对账前：迁出记录以 v2 身份参与对账，迁入配置经 loadConfig 生效
  if (services.migrator.hasLegacyData()) {
    const rep = services.migrator.run();
    console.warn(
      rep.aborted
        ? `[mockplayer3] 旧档迁移中止: ${rep.aborted}`
        : `[mockplayer3] 旧档迁移: 检出 ${rep.found} 迁入 ${rep.migrated.length} 跳过 ${rep.skipped.length} 失败 ${rep.failures.length}` +
            ` 物品 ${rep.itemSlots.migrated} 格(弃 ${rep.itemSlots.dropped}) 清扫 ${rep.sweptItemKeys} 配置${rep.configMigrated ? "已迁入" : "无"}`,
    );
    for (const f of rep.failures)
      console.warn(`[mockplayer3] 迁移失败 ${f.legacyName}: ${f.error}`);
    for (const n of rep.configNotices)
      console.warn(`[mockplayer3] 配置迁移报备: ${n}`);
    if (services.recordStore.loadConfig().debugLog) {
      for (const m of rep.migrated)
        for (const n of m.notices)
          console.warn(`[mockplayer3] 迁移报备 ${m.name}: ${n}`);
    }
  } else {
    console.info(
      `[mockplayer3] 旧档迁移检测：本包命名空间内无 mockplayer: 旧键（不执行；命名空间键总数 ${
        world.getDynamicPropertyIds().length
      }）`,
    );
  }
  // **启动对账**（规格「启动时对账而非信任」）：顺序 MUST 是「记录 → 修正在线标记 →
  // ticking 对账 → 放行孤儿清理」，否则注册表为空时会把全部 ticking 判成孤儿。
  // 顺序与失败隔离由 BootLifecycle 承担（可在 Node 侧断言）
  const reconcile = runBootReconcile({
    reconcileRecords: () => {
      services.lifecycle.startupReconcile();
      return services.runtime.records.size;
    },
    // 孤儿判定与补建都必须等闸门之后：这里不执行，交给下面两步
    reconcileTicking: () => ({ removed: 0, spawned: 0, deferred: 0 }),
    // **闸门延后**：记录刚被归一为离线、自动上线还没跑，此刻放行清理会把
    // 在线假人的 ticking 当孤儿删光（实机：/reload 后 ticking 消失）。60 刻后
    // 自动上线已尘埃落定，再放行
    markInitialized: () => undefined,
    log: (line) => console.info(`[mockplayer3] ${line}`),
  });
  if (reconcile.failures.length > 0) {
    console.warn(
      `[mockplayer3] 启动对账有 ${reconcile.failures.length} 处失败`,
    );
  }

  // **放行闸门与清孤儿都延后到自动上线之后**（见上方 markInitialized 的说明）
  system.runTimeout(() => {
    markTickingInitialized();
    const orphans = sweepOrphanTicking();
    if (orphans > 0)
      console.info(`[mockplayer3] 启动清理孤儿 ticking ${orphans} 只`);
  }, 60);

  try {
    const rebuilt = reconcileTickingAll();
    if (rebuilt.spawned > 0 || rebuilt.deferred > 0)
      console.info(
        `[mockplayer3] 启动补建 ticking：新增 ${rebuilt.spawned}，延后 ${rebuilt.deferred}`,
      );
  } catch (e: unknown) {
    console.warn(
      `[mockplayer3] 启动补建 ticking 失败: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  // **启动常加载对账**：清崩溃残留的 mp_tc_* 区（区跨重启存活），
  // 并在有在线假人时重建通道。自动上线的假人由自己的上线路径 kick
  try {
    const chunkLoad = services.chunkLoadReconcile();
    if (chunkLoad.cleaned > 0 || chunkLoad.rebuilt > 0)
      console.info(
        `[mockplayer3] 启动常加载对账：清残留区 ${chunkLoad.cleaned}，重建通道 ${chunkLoad.rebuilt}`,
      );
  } catch (e: unknown) {
    console.warn(
      `[mockplayer3] 启动常加载对账失败: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  installBridges({
    // **孤儿发现的第二通道**（参考 adapter/events.js:139-177）：持久化 ticking 自带
    // 加载能力，启动清扫与 entityLoad 互补；错过加载那一刻就只能等下次启动。
    // 心跳 MUST NOT 轮询全量 ticking 判孤儿——在线管线里 ticking 可能先于
    // declaredOnline 落盘出现，按记录判会把它当孤儿误删。
    onTickingLoaded: (entityId) => {
      onTickingLoaded(entityId);
    },
    onEntityDie: (entityId, entityName) =>
      services.lifecycle.handleDeath(entityId, entityName),
    onPlayerSpawn: (entityId, playerName, initialSpawn) =>
      services.lifecycle.handleSpawn(entityId, playerName, initialSpawn),
    onPlayerLeave: (playerName, playerId) =>
      services.lifecycle.handleLeave(playerName, playerId),
    onPlayerJoin: (playerName) => services.lifecycle.handleJoin(playerName),
    onProjectileSpawn: (entityId) => {
      const entity = entityGateway.rawEntity(entityId);
      if (entity) projectileTracker.onProjectileSpawn(entity);
    },
    onProjectileLoad: (entityId) => {
      const entity = entityGateway.rawEntity(entityId);
      if (entity) projectileTracker.onProjectileLoad(entity);
    },
    onBotInventoryChanged: (botName, slot, item) => {
      const botId = entityGateway.botIdOfName(botName);
      if (botId === undefined) return;
      toolGuard.onInventoryChanged(botId, slot);
      persistInventorySlot(botId, slot);
      services.events.emit("botSlotChanged", {
        botId,
        name: botName,
        slot,
        item,
      });
    },
    onBotHurt: (botName) => {
      // 受伤即装备五槽复查：护甲吸收也耗耐久
      const botId = entityGateway.botIdOfName(botName);
      if (botId === undefined) return;
      persistEquipmentCheck(botId);
      // 零延迟位移信号：击退可能在一次回调内把假人推出加载区，只靠心跳要等满一个周期
      checkPosition(botId, "hurt");
    },
    onBotHealthChanged: (botName) => {
      // 扣血同样立即检查一次（受伤未必掉血：护甲吸收、抗性），两者互补不替代
      const botId = entityGateway.botIdOfName(botName);
      if (botId !== undefined) checkPosition(botId, "health");
    },
    onBotDimensionChanged: (botName) => {
      // 引擎传送门不走本模组封装：维度一变必须立刻检查，才能把留在旧维度的 ticking 搬过来
      const botId = entityGateway.botIdOfName(botName);
      if (botId !== undefined) checkPosition(botId, "dimension");
    },
    onBotEffectAdded: (botName, typeId, amplifier) => {
      const botId = entityGateway.botIdOfName(botName);
      if (botId === undefined) return;
      services.events.emit("botEffectAdded", {
        botId,
        name: botName,
        typeId,
        amplifier,
      });
    },
    // 信物右键 / 长按假人：真人限定与 cancel 在桥内，菜单分流归 interface
    onRealPlayerItemUse: (playerName, itemTypeId) =>
      onTokenItemUse(playerName, itemTypeId),
    onBotInteract: (viewerName, botName) => onBotInteract(viewerName, botName),
    // 误点拦截：判定同步给结论，策略与状态在 Composition，桥只执行 cancel
    onBotBlockClick: decideBotBlockClick,
    // 信物+潜行+点击箱子开工作箱绑定面板：判定同步取消开箱，开表单在 interface 侧 system.run
    onRealPlayerBlockClick: (info) => onRealPlayerBlockClick(info),
  });
  // 档位被玩家主动改成功后自动输出一次加载范围。
  // **2 刻只是变更被引擎接受**：ticking 档此时实体可能还没生成、区块也没加载，
  // 直接出图会是一张假图（实机踩到：档位显示 4 格，图上根本没有它的加载区）。
  // 因此先等 2 刻，再确认「新通道已生效」，没生效就每 2 刻重试，最多 40 刻；
  // 仍未生效时照常出图，但明确标注「尚未完全生效」。
  services.events.on(
    "botChunkLoadChanged",
    ({ botId, name: botName, mode, actorKey }) => {
      // **就绪判据只用参考已有的原语**：`waitForChunk`（中心区块就绪）
      // 加上「该档位该有的 ticking 是否已由心跳建出来」。
      const readyNow = (): boolean => {
        if (mode === CHUNK_LOAD_MODE.NONE) return true;
        if (needsTickingLayer(mode) && listTickingOf(botId).length === 0)
          return false;
        return true;
      };

      const openWithNote = (ready: boolean): void => {
        try {
          const player = world.getPlayers().find((p) => p.name === actorKey);
          if (!player) return;
          if (!services.runtime.record(botId)) return;
          if (!ready)
            trySendMessage(
              player,
              "§e档位已切换，但新通道尚未完全生效，以下为本刻实测",
            );
          openChunkView(player, botId);
          console.info(
            `[mockplayer3] 档位变更后已输出加载范围（${botName}，生效=${ready}）`,
          );
        } catch (e: unknown) {
          console.warn(
            `[mockplayer3] 档位变更后输出加载范围失败 bot=${botId}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      };

      // 至少等 2 刻（引擎吃下变更），然后等中心区块就绪，再确认 ticking 已建立
      let attempts = 0;
      const step = (): void => {
        attempts += 1;
        void (async () => {
          try {
            const pose = services.ops.readPose(botId);
            if (!pose) {
              openWithNote(false);
              return;
            }
            // 参考原语：等中心区块就绪（超时不判失败）
            await waitForChunk(pose.dimensionId, pose.position);
            if (readyNow() || attempts >= 10) {
              openWithNote(readyNow());
              return;
            }
            system.runTimeout(step, 2);
          } catch (e: unknown) {
            console.warn(
              `[mockplayer3] 档位变更后就绪检查失败 bot=${botId}: ${e instanceof Error ? e.message : String(e)}`,
            );
            openWithNote(false);
          }
        })();
      };
      system.runTimeout(step, 2);
    },
  );

  clock.start();
  installNotify();
  installCompatWarning();
  installClaimReport();
  services.scheduler.start();
  // 低版本期间存在末地兼容锚点的物品仓：升级后迁回测试维度（首选不可用时内部直接返回）
  installVaultRelocation(
    services.vault,
    services.saveGate,
    (botId) => services.runtime.session(botId) !== undefined,
  );
  if (services.runtime.config.debugLog) {
    console.info(
      `[mockplayer3] 装配完成：记录=${services.runtime.records.size}`,
    );
  }
}

// Phase4：worldLoad 之后再 system.run 一拍装配——事件回调内不碰世界读写，
// 装置/物品仓/寻路从这一拍起才成立。
world.afterEvents.worldLoad.subscribe(() => {
  system.run(() => {
    void boot().catch((e: any) =>
      console.error(`[mockplayer3] 装配异常: ${e?.message ?? e}`),
    );
  });
});

// ─── 世界关闭：尽力而为的清理 ──
// 关闭阶段引擎禁止多数实体操作，移除能否成功不保证。失败 MUST NOT 阻断其余动作，
// MUST NOT 被表述为「已清理」——清理责任由下次世界加载的孤儿清理独立兜住。
system.beforeEvents.shutdown.subscribe(() => {
  runShutdownCleanup({
    listTicking: () => listAllTicking().map((entry) => entry.entity),
    removeTicking: (entity) => removeTicking(entity as never),
    listAreas: () => listSeedAreas(),
    removeArea: (id) => removeSeedArea(id),
    clearQueue: () => clearSeedQueue(),
    log: (line) => console.info(`[mockplayer3] ${line}`),
    warn: (line) => console.warn(`[mockplayer3] ${line}`),
  });
});

// 兜底：脚本在已运行的世界中加载时 worldLoad 不再触发，最迟 10s 后照常装配。
system.runTimeout(() => {
  if (booted) return;
  console.warn(
    "[mockplayer3] worldLoad 未触达（脚本在已运行世界中加载），兜底装配",
  );
  system.run(() => {
    void boot().catch((e: any) =>
      console.error(`[mockplayer3] 装配异常: ${e?.message ?? e}`),
    );
  });
}, 200);
