// ─── 世界事件桥（只报告不驱动） ────────────────────────────────────
// 实体/玩家事件的订阅与转发；本文件不读写记录、不驱动管线，application 层的
// 对账回调是唯一消费者。回调内一律 try-catch 隔离（F-18）。
// 发布死亡回调上下文标志：2.8.0 无 entityDie before 事件，
// afterEvents.entityDie 回调内短期实体仍可读（F-04），respawn 只能发生在该
// 窗口——respawner 原子凭 isDeathCallbackContext() 校验调用窗口。

import { Player, world } from "@minecraft/server";
import type { Block, Entity, ItemStack } from "@minecraft/server";
import { BOT_MARKER_TAG } from "../domain/Record";
import { TICKING_TAG } from "../domain/Ticking";
import { itemEnchantments } from "./Atomic";
import { isBridgeTrackedEntity } from "./ProjectileTracker";

export interface BridgeHandlers {
  /** entityDie：死亡瞬间是抓遗态快照的唯一窗口（F-04）。只传纯数据（id/名字），
   * 实体句柄经 EntityGateway.byId 在同一 tick 内回取（死亡窗口仍可读） */
  onEntityDie?(entityId: string, entityName: string): void;
  /** playerSpawn after：initialSpawn=true 时库存尚未就绪（F-05） */
  onPlayerSpawn?(
    entityId: string,
    playerName: string,
    initialSpawn: boolean,
  ): void;
  /** playerLeave after：名字+离开时实体 id（供反查/幽灵过滤）；真实玩家也转发（联动下线需要） */
  onPlayerLeave?(playerName: string, playerId: string): void;
  /** playerJoin after：同样只有名字——实体重解析走 EntityGateway（F-05） */
  onPlayerJoin?(playerName: string): void;
  /** entitySpawn after（仅受跟踪投射物/鱼钩，桥内降噪）：句柄经 rawEntity 回取 */
  onProjectileSpawn?(entityId: string): void;
  /** entityLoad after（同上过滤；区块重载/重启路径） */
  onProjectileLoad?(entityId: string): void;
  /**
   * 假人库存槽位变化 after（真人不转发）：工具守护的世界真值源 +
   * 钓鱼战利品事件收集源。item=变化后槽位摘要（含附魔、清槽为
   * undefined——摘要纯数据上达，句柄不出桥）。
   */
  onBotInventoryChanged?(
    botName: string,
    slot: number,
    item?: {
      typeId: string;
      amount: number;
      enchantments: { id: string; level: number }[];
    },
  ): void;
  /**
   * 假人受伤 after（entityHurt 假人限定降噪）：装备耐久复查落盘的触发源
   * （掉血未判也算——护甲吸收同样耗耐久）。
   */
  onBotHurt?(botName: string): void;
  /**
   * 假人生命值变化 after（假人限定降噪）。
   *
   * 与「受伤」并列作为**零延迟位移信号**：击退可能在一次回调内把假人推出加载区，
   * 只靠心跳会让它在不被 tick 的区块里待满一个周期。两者都只上达名字，
   * 位置检查在应用层做（桥不读记录、不碰加载）。
   */
  onBotHealthChanged?(botName: string): void;
  /**
   * 假人跨维度 after（假人限定降噪）。
   *
   * 引擎传送门不会走本模组的传送封装，维度切换后必须立刻检查一次位置，
   * 才能把留在旧维度的 ticking 搬过来。
   */
  onBotDimensionChanged?(botName: string): void;
  /**
   * 实体进入世界 after（ticking 迟到清理通道）。
   *
   * 只转发带 ticking 标记的实体：区块按需加载，一只残留 ticking 可能在启动枚举很久之后
   * 才进入世界，而它自己撑着的区块在它进入世界后才开始加载——错过这个钩子就没有第二次机会。
   */
  onTickingLoaded?(entityId: string): void;
  /**
   * 假人获得状态效果 after（假人限定桥内降噪——effectAdd 全站实体高频，
   * 真人/怪物不转发）。typeId/amplifier 纯数据上达，分流归应用层。
   */
  onBotEffectAdded?(botName: string, typeId: string, amplifier: number): void;
  /**
   * 信物候选 after（真人限定桥内降噪，此类事件唯一注册点）：配置匹配与弹菜单
   * 归 interface；开表单须再 system.run（itemUse 回调上下文不能直接开表单）。
   */
  onRealPlayerItemUse?(playerName: string, itemTypeId: string): void;
  /**
   * 点击假人 before（目标假人→桥内 cancel 后转发，真人源限定——假人自身
   * 交互不截获不转发）：只报数据，站立/潜行分流与表单由 interface 在
   * system.run 内重读判定（F-11：before 回调内不能开表单）。
   */
  onBotInteract?(
    viewerName: string,
    botName: string,
    heldTypeId?: string,
  ): void;
  /**
   * 假人点击方块 before（假人限定桥内降噪，真人点击一律不参与本判定）：
   * 返回 true = 取消这次点击（误点拦截）。须同步给结论——消费方只读配置与
   * 交互许可记录，不碰世界；抛穿或返回非 true 一律保守放行（绝不误杀作业）。
   */
  onBotBlockClick?(botName: string, blockTypeId: string): boolean;
  /**
   * 真人点击方块 before（假人一律不转发）：上达纯数据（格坐标/方块 id/本次
   * 交互实际手持物品 id/潜行态/点击首拍标志），供工作箱绑定等信物入口判定。返回 true =
   * 取消这次点击（如拦截开箱界面改开面板）；开表单须由消费方 system.run
   * （F-11：before 回调内不能开表单）。
   */
  onRealPlayerBlockClick?(info: {
    playerName: string;
    dimId: string;
    x: number;
    y: number;
    z: number;
    blockTypeId: string;
    /** 本次交互实际手持的物品 id（空手＝空串） */
    heldTypeId: string;
    sneaking: boolean;
    firstPress: boolean;
  }): boolean;
}

/** 死亡回调上下文标志（同步回调期间为 true——respawner 原子调用窗口门） */
let deathCallbackContext = false;

/** 当前是否处于死亡处理窗口（respawn 调用窗口校验面） */
export function isDeathCallbackContext(): boolean {
  return deathCallbackContext;
}

function isBotEntity(entity: { hasTag(tag: string): boolean }): boolean {
  try {
    return entity.hasTag(BOT_MARKER_TAG);
  } catch {
    // 实体瞬态失效
    return false;
  }
}

/**
 * 安装事件桥（启动时调用一次）。
 * @returns 全量退订函数
 */
export function installBridges(handlers: BridgeHandlers): () => void {
  const onDie = (event: { deadEntity: Entity }): void => {
    const dying = event.deadEntity;
    // 2.8.0 Entity 面无 name——instanceof Player 收窄后再读
    if (!(dying instanceof Player) || !isBotEntity(dying)) return;
    deathCallbackContext = true;
    try {
      handlers.onEntityDie?.(dying.id, dying.name);
    } catch (e: any) {
      console.error(`[mockplayer3] 死亡对账异常: ${e?.message ?? e}`);
    } finally {
      deathCallbackContext = false;
    }
  };

  const onSpawn = (event: { player: Player; initialSpawn: boolean }): void => {
    // 真人进场无需转发（联动下线走 playerLeave，无自动上线征询）
    if (!isBotEntity(event.player)) return;
    try {
      handlers.onPlayerSpawn?.(
        event.player.id,
        event.player.name,
        event.initialSpawn,
      );
    } catch (e: any) {
      console.error(`[mockplayer3] 出生对账异常: ${e?.message ?? e}`);
    }
  };

  const onLeave = (event: { playerName: string; playerId: string }): void => {
    try {
      handlers.onPlayerLeave?.(event.playerName, event.playerId);
    } catch (e: any) {
      console.error(`[mockplayer3] 离开对账异常: ${e?.message ?? e}`);
    }
  };

  const onJoin = (event: { playerName: string }): void => {
    // join 只给名字且无实体引用（F-05）——是否假由应用层反查名字索引，
    // 实体重解析走 EntityGateway（桥不做 getPlayers，纪律在网关独享）
    try {
      handlers.onPlayerJoin?.(event.playerName);
    } catch (e: any) {
      console.error(`[mockplayer3] 加入对账异常: ${e?.message ?? e}`);
    }
  };

  const onProjectileSpawn = (event: { entity: Entity }): void => {
    try {
      if (!isBridgeTrackedEntity(event.entity.typeId)) return;
      handlers.onProjectileSpawn?.(event.entity.id);
    } catch (e: any) {
      console.error(`[mockplayer3] 投射物生成对账异常: ${e?.message ?? e}`);
    }
  };

  const onProjectileLoad = (event: { entity: Entity }): void => {
    try {
      if (!isBridgeTrackedEntity(event.entity.typeId)) return;
      handlers.onProjectileLoad?.(event.entity.id);
    } catch (e: any) {
      console.error(`[mockplayer3] 投射物加载对账异常: ${e?.message ?? e}`);
    }
  };

  const onInvChange = (event: {
    player: Player;
    slot: number;
    itemStack?: ItemStack;
  }): void => {
    try {
      if (!isBotEntity(event.player)) return;
      const stack = event.itemStack;
      handlers.onBotInventoryChanged?.(
        event.player.name,
        event.slot,
        stack
          ? {
              typeId: stack.typeId,
              amount: stack.amount,
              enchantments: itemEnchantments(stack),
            }
          : undefined,
      );
    } catch (e: any) {
      console.error(`[mockplayer3] 库存变更对账异常: ${e?.message ?? e}`);
    }
  };

  const onEffectAdd = (event: {
    effect: { typeId: string; amplifier: number };
    entity: Entity;
  }): void => {
    try {
      // 2.8.0 Entity 面无 name——判定方式同死亡桥：instanceof 收窄
      if (!(event.entity instanceof Player) || !isBotEntity(event.entity))
        return;
      handlers.onBotEffectAdded?.(
        event.entity.name,
        event.effect?.typeId ?? "",
        event.effect?.amplifier ?? 0,
      );
    } catch (e: any) {
      console.error(`[mockplayer3] 效果对账异常: ${e?.message ?? e}`);
    }
  };

  const onHurt = (event: { hurtEntity: Entity }): void => {
    try {
      // 假人受伤限定（instanceof 收窄同死亡桥）——真人/怪物不转发
      if (
        !(event.hurtEntity instanceof Player) ||
        !isBotEntity(event.hurtEntity)
      )
        return;
      handlers.onBotHurt?.(event.hurtEntity.name);
    } catch (e: any) {
      console.error(`[mockplayer3] 受伤对账异常: ${e?.message ?? e}`);
    }
  };

  const onHealthChanged = (event: { entity: Entity }): void => {
    try {
      // 假人限定（instanceof 收窄同死亡桥）——真人/怪物不转发
      if (!(event.entity instanceof Player) || !isBotEntity(event.entity))
        return;
      handlers.onBotHealthChanged?.(event.entity.name);
    } catch (e: any) {
      console.error(`[mockplayer3] 血量变化对账异常: ${e?.message ?? e}`);
    }
  };

  const onDimensionChanged = (event: { player: Player }): void => {
    try {
      if (!isBotEntity(event.player)) return;
      handlers.onBotDimensionChanged?.(event.player.name);
    } catch (e: any) {
      console.error(`[mockplayer3] 维度切换对账异常: ${e?.message ?? e}`);
    }
  };

  const onTickingLoad = (event: { entity: Entity }): void => {
    try {
      // 桥内先筛掉绝大多数：只认 ticking 的标记标签（不是玩家、也不是假人）
      const tags = event.entity.getTags();
      if (!tags.includes(TICKING_TAG)) return;
      handlers.onTickingLoaded?.(event.entity.id);
    } catch {
      // 实体瞬态失效：跳过
    }
  };

  const onItemUse = (event: {
    source: Player;
    itemStack?: ItemStack;
  }): void => {
    try {
      // 假人自身使用物品不触发菜单
      if (isBotEntity(event.source)) return;
      handlers.onRealPlayerItemUse?.(
        event.source.name,
        event.itemStack?.typeId ?? "",
      );
    } catch (e: any) {
      console.error(`[mockplayer3] 信物对账异常: ${e?.message ?? e}`);
    }
  };

  const onInteractBlock = (event: {
    cancel: boolean;
    player: Player;
    block: Block;
    isFirstEvent: boolean;
    itemStack?: ItemStack;
  }): void => {
    try {
      if (isBotEntity(event.player)) {
        if (
          handlers.onBotBlockClick?.(event.player.name, event.block.typeId) ===
          true
        )
          event.cancel = true;
        return;
      }
      // 真人通道：本次交互实际使用的物品与潜行态在回调内同步读——before 事件自带
      // itemStack（空手为 undefined），不拿快捷栏某一格冒充主手；无消费者不读（省开销）
      if (!handlers.onRealPlayerBlockClick) return;
      let heldTypeId = "";
      let sneaking = false;
      try {
        heldTypeId = event.itemStack?.typeId ?? "";
        sneaking = event.player.isSneaking;
      } catch {
        /* 实体瞬态：按空手非潜行上报，消费方判不命中即放行 */
      }
      const dimId = event.block.dimension.id;
      const at = event.block.location;
      if (
        handlers.onRealPlayerBlockClick({
          playerName: event.player.name,
          dimId,
          x: Math.floor(at.x),
          y: Math.floor(at.y),
          z: Math.floor(at.z),
          blockTypeId: event.block.typeId,
          heldTypeId,
          sneaking,
          firstPress: event.isFirstEvent,
        }) === true
      ) {
        event.cancel = true;
      }
    } catch (e: any) {
      console.error(`[mockplayer3] 方块点击判定异常: ${e?.message ?? e}`);
    }
  };

  const onInteractEntity = (event: {
    cancel: boolean;
    player: Player;
    target: Entity;
    /** before 事件自带本次交互实际使用的物品（空手为 undefined）——与方块交互同口径 */
    itemStack?: ItemStack;
  }): void => {
    try {
      // 2.8.0 Entity 面无 name——instanceof Player 收窄后读（同死亡桥）
      const target = event.target;
      // **ticking 天然被排除**：它不是 Player，也没有 BOT_MARKER_TAG，因此本入口对它不生效——
      // 玩家右键 ticking 打开的是它自己的容器，而不是假人菜单（规格「ticking 交互不打开假人菜单」）
      if (!(target instanceof Player) || !isBotEntity(target)) return;
      if (isBotEntity(event.player)) return; // 假人自身交互（攻击/作业）不截获不转发
      event.cancel = true;
      // ⚠️ 手持物一律取 before 事件自带的 itemStack（v2 线就是这么判羽毛的，实测可靠）。
      // 不要在这里读背包组件：本回调处于 restricted-execution mode，读组件会抛错并被
      // 降级成空串——那正是"拿羽毛点假人却开了假人面板"的成因。
      handlers.onBotInteract?.(
        event.player.name,
        target.name,
        event.itemStack?.typeId ?? "",
      );
    } catch (e: any) {
      console.error(`[mockplayer3] 假人交互对账异常: ${e?.message ?? e}`);
    }
  };

  world.afterEvents.entityDie.subscribe(onDie);
  world.afterEvents.playerSpawn.subscribe(onSpawn);
  world.afterEvents.playerLeave.subscribe(onLeave);
  world.afterEvents.playerJoin.subscribe(onJoin);
  world.afterEvents.entitySpawn.subscribe(onProjectileSpawn);
  world.afterEvents.entityLoad.subscribe(onProjectileLoad);
  world.afterEvents.playerInventoryItemChange.subscribe(onInvChange);
  world.afterEvents.effectAdd.subscribe(onEffectAdd);
  world.afterEvents.entityHurt.subscribe(onHurt);
  world.afterEvents.entityHealthChanged.subscribe(onHealthChanged);
  world.afterEvents.playerDimensionChange.subscribe(onDimensionChanged);
  world.afterEvents.entityLoad.subscribe(onTickingLoad);
  world.afterEvents.itemUse.subscribe(onItemUse);
  world.beforeEvents.playerInteractWithEntity.subscribe(onInteractEntity);
  world.beforeEvents.playerInteractWithBlock.subscribe(onInteractBlock);

  return () => {
    try {
      world.afterEvents.entityDie.unsubscribe(onDie);
    } catch {
      /* 退订失败不阻塞 */
    }
    try {
      world.afterEvents.playerSpawn.unsubscribe(onSpawn);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.playerLeave.unsubscribe(onLeave);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.playerJoin.unsubscribe(onJoin);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.entitySpawn.unsubscribe(onProjectileSpawn);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.entityLoad.unsubscribe(onProjectileLoad);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.playerInventoryItemChange.unsubscribe(onInvChange);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.effectAdd.unsubscribe(onEffectAdd);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.entityHealthChanged.unsubscribe(onHealthChanged);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.playerDimensionChange.unsubscribe(onDimensionChanged);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.entityLoad.unsubscribe(onTickingLoad);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.entityHurt.unsubscribe(onHurt);
    } catch {
      /* 忽略 */
    }
    try {
      world.afterEvents.itemUse.unsubscribe(onItemUse);
    } catch {
      /* 忽略 */
    }
    try {
      world.beforeEvents.playerInteractWithEntity.unsubscribe(onInteractEntity);
    } catch {
      /* 忽略 */
    }
    try {
      world.beforeEvents.playerInteractWithBlock.unsubscribe(onInteractBlock);
    } catch {
      /* 忽略 */
    }
  };
}
