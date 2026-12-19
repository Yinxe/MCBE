// ─── 实机用例：常加载 / ticking / 位置事件（真机跑，真实引擎状态） ─────
// 与 `tests/` 的分工：那边用端口替身验判定，这边验证「引擎真的按我们以为的方式工作」——
// ticking 实体真生成了吗、座位真的合上了吗、加载中心真的指向当前位置吗、
// 跨维度传送后 ticking 真的搬过去了吗。这些**只能**在游戏进程里断言。
//
// 用例一律在测试维度 `mockplayer:test`（void 维度）里建假人：那里没有地形，
// 不会因为生成点被方块占据而失败，也不会误改玩家世界。
//
// 触发：`/scriptevent mp:recordtest chunkload:all`（或逐条 `chunkload:tier-switch` 等）。

import {
  BlockPermutation,
  DimensionTypes,
  Player,
  system,
  world,
} from "@minecraft/server";
import { TEST_DIMENSION_ID } from "../../domain/Compat";
import { chunkLoadOf } from "../../domain/ChunkLoad";
import { CHUNK_LOAD_MODE } from "../../domain/ChunkLoad";
import { normalizeBotName } from "../../domain/Identity";
import { asSimulated } from "../../engine/Compat";
import { listTickingOf, spawnTicking } from "../../engine/TickingBody";
import { isMountedOn } from "../../engine/TickingBody";
import { entityGateway } from "../../engine/EntityGateway";
import { touchesPortal } from "../../engine/Portal";
import {
  inspectChunkLoad,
  reportOpenCount,
} from "../../interface/Panels/ChunkView";
import { removeTickingOf } from "../../application/TickingReconciler";
import { releaseChunkLoad } from "../../application/ChunkLoadService";
import { services } from "../../Composition";
import type { Viewer } from "../../domain/Permissions";
import type { TestCase, TestContext } from "../kit";

/** 测试维度内的生成点（void 维度，安全） */
const SPAWN = { x: 50_000, y: 100, z: 50_000 };

/** 以管理员身份跑用例：创建/搬运需要管理权，且不依赖某个真人在线 */
const VIEWER: Viewer = { key: "实机测试", isOp: true };

/** 等若干刻（引擎状态迁移需要时间：加载中心生效约 2 刻，实体生成与合体各若干刻） */
async function wait(ticks: number): Promise<void> {
  await system.waitTicks(ticks);
}

/**
 * 清掉同名测试假人在**存档**里的残留记录。
 *
 * 为什么需要：上一轮若在创建中途关闭游戏，会留下「记录在存档、运行时没加载」的状态。
 * 此时运行时查不到它，能挡住建卡的只有存档里的重名检查；测试名是保留命名空间，
 * 直接清掉不会伤到玩家数据。
 */

/**
 * 清掉世界里同名的残留模拟玩家实体。
 *
 * 记录删掉、名字索引释放之后，**实体本身仍可能在世界里**（上一轮脚本被重载/世界重载
 * 打断，离场事件没跑到）。生成器把「受保护的在线同名实体」判成名字被占用，于是
 * 建好的新假人上线失败。测试名是保留命名空间，清掉安全。
 */
function purgeGhostPlayers(name: string): number {
  const target = normalizeBotName(name);
  let purged = 0;
  let players;
  try {
    // **必须用 world.getPlayers**：`getEntities({type:"player"})` 读不到模拟玩家的 name，
    // 而仲裁用的就是 `world.getPlayers({name})`（见 EntityGateway.nameBlockers）
    players = world.getPlayers();
  } catch {
    return 0;
  }
  for (const p of players) {
    const n = p.name;
    if (n !== target && n !== name && !n.startsWith(`${target}(`)) continue;
    // 模拟玩家优先用 disconnect：kill 对它们不总是生效，仲裁又会把它当受保护实体
    try {
      const sim = asSimulated(p);
      if (sim) sim.disconnect();
      else p.kill();
      purged += 1;
    } catch {
      try {
        p.kill();
        purged += 1;
      } catch {
        /* 两招都失败交给仲裁 */
      }
    }
  }
  return purged;
}

function purgeTestRecordByName(name: string): number {
  let purged = 0;
  for (const propId of world.getDynamicPropertyIds()) {
    if (!propId.startsWith("mp:bot:")) continue;
    try {
      const raw = world.getDynamicProperty(propId);
      if (typeof raw !== "string") continue;
      const parsed = JSON.parse(raw) as { name?: unknown };
      // **按规范化后的名字比**：记录里存的是 `sim-…`，用例传的是显示名
      if (parsed?.name !== name && parsed?.name !== normalizeBotName(name))
        continue;
      world.setDynamicProperty(propId, undefined);
      purged += 1;
    } catch {
      /* 坏记录跳过 */
    }
  }
  if (purged > 0) services.saveGate.releaseName(name);
  return purged;
}

/**
 * 建一个测试假人并上线；返回它的 botId。
 *
 * **botId 由身份计数器分配，不能预设**：`lifecycle.create` 内部走 `allocateBotId`，
 * 因此守卫只能按**名字**做——重名会污染真实假人，id 冲突不会（它一定是新号）。
 */
async function createOnlineBot(
  t: TestContext,
  name: string,
  mode: string,
  spot: { x: number; y: number; z: number } = SPAWN,
): Promise<number> {
  // **同名残留自愈**：上一轮若因游戏中途关闭没跑到清理，会留下同名假人。
  // 测试名是保留命名空间，删掉它不会伤到玩家数据；不删则整条用例无法开跑。
  const ghosts = purgeGhostPlayers(name);
  if (ghosts > 0) {
    console.info(`[mockplayer3] 清理同名残留实体 ${ghosts} 个（${name}）`);
    await wait(3); // 让离场事件与实体清理落地
  }
  const stale = services.saveGate.lookupBotId(name);
  if (stale !== undefined) {
    console.info(`[mockplayer3] 清理上一轮残留的测试假人 ${name}（#${stale}）`);
    await services.lifecycle.remove(VIEWER, stale);
  }

  /**
   * 在测试点下方铺一块站台。
   *
   * **测试维度是 void：不给支撑假人会一直自由落体**，位置每刻都在变，加载点跟着迁移，
   * ticking 永远追不上——表现为「档位明明开着却没有 TK」。夹具必须给地面。
   */
  function buildPlatform(spot: { x: number; y: number; z: number }): void {
    try {
      const dimension = world.getDimension(TEST_DIMENSION_ID);
      for (let dx = -2; dx <= 2; dx += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          dimension
            .getBlock({ x: spot.x + dx, y: spot.y - 1, z: spot.z + dz })
            ?.setType("minecraft:stone");
        }
      }
    } catch (error) {
      console.warn(
        `[mockplayer3] 测试站台搭建失败（用例可能因自由落体而不稳）：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** 拆除站台（尽力而为） */
  function clearPlatform(spot: { x: number; y: number; z: number }): void {
    try {
      const dimension = world.getDimension(TEST_DIMENSION_ID);
      for (let dx = -2; dx <= 2; dx += 1) {
        for (let dz = -2; dz <= 2; dz += 1) {
          dimension
            .getBlock({ x: spot.x + dx, y: spot.y - 1, z: spot.z + dz })
            ?.setType("minecraft:air");
        }
      }
    } catch {
      /* 清理失败不影响用例结论 */
    }
  }

  const buildOnce = () =>
    services.lifecycle.create(
      VIEWER,
      name,
      { ...spot, dimensionId: TEST_DIMENSION_ID },
      0,
      0,
      mode,
    );

  let created = buildOnce();
  if (!created.ok && /已被占用/.test(created.reason)) {
    // **重名残留的真实来源**：名字索引与运行时注册表可能不同步（上一轮游戏中途关闭）。
    // 按运行时名字找回它，删掉后重试一次；测试名是保留命名空间，不会伤到玩家数据。
    const staleId = services.runtime.findBotIdByName(name);
    console.info(
      `[mockplayer3] 建卡遇重名，尝试清理残留 ${name}（#${staleId ?? "索引残留"}）`,
    );
    if (staleId !== undefined) {
      const removed = await services.lifecycle.remove(VIEWER, staleId);
      console.info(
        `[mockplayer3] 清理残留结果：${removed.ok ? "成功" : removed.reason}`,
      );
    } else {
      // **运行时查不到、存档里还在**（上一轮游戏中途关闭的典型残留）：
      // 直接按名字清掉存档记录并释放名字
      const purged = purgeTestRecordByName(name);
      // 两个键都释放：显示名与规范化名（记录里用的是后者）
      services.saveGate.releaseName(name);
      services.saveGate.releaseName(normalizeBotName(name));
      console.info(
        `[mockplayer3] 已清理存档里的同名测试记录 ${purged} 条，释放显示名与规范化名`,
      );
    }
    created = buildOnce();
  }
  if (!created.ok) throw new Error(`建卡失败：${created.reason}`);
  const botId = created.botId;
  if (botId === undefined) throw new Error("建档回执缺少 botId");

  const online = await services.lifecycle.online(VIEWER, botId);
  if (!online.ok) throw new Error(`上线失败：${online.reason}`);

  await wait(20); // 让加载通道与实体稳定

  // **上线后才铺站台**：建卡前区块尚未加载，`getBlock` 返回 undefined，`setType`
  // 静默无效——之前假人一直在虚空里下落，站台根本不存在（回读 below=air 即证据）。
  buildPlatform(spot);
  await wait(2);
  // 铺好后把假人放回台面（它可能已经下落了一段）
  services.ops.teleportTo(botId, spot, TEST_DIMENSION_ID, 0, 0);
  await wait(2);

  // 清理：先撤加载通道，再断实体、删记录、还名字（顺序不能反：删记录后读不到档位就不知道要撤什么）
  t.cleanup(() => {
    try {
      removeTickingOf(botId);
    } catch {
      /* 尽力 */
    }
    try {
      releaseChunkLoad(botId, "none");
    } catch {
      /* 尽力 */
    }
    try {
      services.ops.disconnect(botId);
    } catch {
      /* 尽力 */
    }
    try {
      clearPlatform(spot);
      services.saveGate.deleteRecord(botId);
      services.saveGate.releaseName(name);
      services.runtime.records.delete(botId);
    } catch {
      /* 尽力 */
    }
  });

  return botId;
}

/** 当前名下 ticking 的数量 */
function tickingCount(botId: number): number {
  return listTickingOf(botId).length;
}

/** 是否有一只 ticking 正处于合体（骑乘）状态 */
function anyMounted(botId: number): boolean {
  const holder = services.ops.asRideable(botId);
  if (!holder) return false;
  return listTickingOf(botId).some((entity) => isMountedOn(entity, holder));
}

export const CHUNK_LOAD_CASES: readonly TestCase[] = [
  {
    id: "chunkload:record-v3",
    desc: "新建记录是 v3：三槽位自带维度、朝向独立、档位为对象；不得残留 home 与记录级维度",
    run: (t) => {
      const name = "实机记录-结构";
      t.expect.toBe(
        services.saveGate.lookupBotId(name),
        undefined,
        `测试名 ${name} 应空闲（该用例只建记录，不建实体）`,
      );

      const created = services.lifecycle.create(
        VIEWER,
        name,
        { ...SPAWN, dimensionId: TEST_DIMENSION_ID },
        0,
        0,
        CHUNK_LOAD_MODE.TICKING4,
      );
      // 先收窄再取字段：`expect` 不断言类型，直接读会在失败分支上崩
      if (!created.ok) throw new Error(`建档应成功：${created.reason}`);
      const realId = created.botId!;
      t.cleanup(() => {
        services.saveGate.deleteRecord(realId);
        services.saveGate.releaseName(name);
        services.runtime.records.delete(realId);
      });

      const saved = t.expect.defined(
        services.runtime.record(realId),
        "记录应进入运行时",
      );
      t.expect.toBe(saved.recordVersion, 3, "当前记录结构版本必须是 3");
      t.expect.toBeTrue("position" in saved, "必须有当前坐标槽位");
      t.expect.toBeTrue("respawnPoint" in saved, "必须有重生点槽位");
      t.expect.toBe("home" in saved, false, "家点概念必须退场");
      t.expect.toBe("dimensionId" in saved, false, "记录级维度必须退场");
      t.expect.toBe(
        saved.position.dimensionId,
        TEST_DIMENSION_ID,
        "当前坐标自带维度",
      );
      t.expect.toBe(
        saved.chunkLoad.mode,
        CHUNK_LOAD_MODE.TICKING4,
        "档位按创建参数写入",
      );
      t.expect.toBeTrue(
        typeof saved.bodyRotation.y === "number",
        "身体朝向独立存放",
      );
    },
  },

  {
    id: "chunkload:tier-switch",
    desc: "七档切换：记录即时生效；ticking 档有且仅有一只实体，其余档不得有",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-切换",
        CHUNK_LOAD_MODE.NONE,
      );

      const tiers: Array<{ mode: string; expectTicking: boolean }> = [
        { mode: CHUNK_LOAD_MODE.WEAK, expectTicking: false },
        { mode: CHUNK_LOAD_MODE.INHERIT57, expectTicking: false },
        { mode: CHUNK_LOAD_MODE.TICKING2_3, expectTicking: true },
        { mode: CHUNK_LOAD_MODE.TICKING4, expectTicking: true },
        { mode: CHUNK_LOAD_MODE.TICKING6, expectTicking: true },
        { mode: CHUNK_LOAD_MODE.NONE, expectTicking: false },
      ];

      for (const tier of tiers) {
        const result = services.lifecycle.setChunkLoad(
          VIEWER,
          botId,
          tier.mode,
        );
        t.expect.toBeTrue(result.ok, `改档到 ${tier.mode} 应成功`);
        await wait(25); // 档位三态生效 + ticking 对账（心跳 20 刻一轮）

        const record = t.expect.defined(
          services.runtime.record(botId),
          "记录应仍在",
        );
        t.expect.toBe(
          chunkLoadOf(record),
          tier.mode,
          `记录档位应为 ${tier.mode}`,
        );
        t.expect.toBe(
          tickingCount(botId),
          tier.expectTicking ? 1 : 0,
          `${tier.mode} 名下 ticking 数不符（ticking 档必须恰好一只，其余必须为零）`,
        );
      }
    },
  },

  {
    id: "chunkload:anchor-follows",
    desc: "弱加载档：加载中心指向假人当前位置，移动后跟随（引擎重生点语义已降级为加载中心）",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-跟随",
        CHUNK_LOAD_MODE.WEAK,
      );

      const before = t.expect.defined(
        services.ops.loadAnchorOf(botId),
        "弱加载档应已设置加载中心",
      );
      t.expect.toBe(
        before.dimensionId,
        TEST_DIMENSION_ID,
        "加载中心应在假人所在维度",
      );

      // 同维度搬 200 格（跨多个区块）
      const target = { x: 200, y: 100, z: 200 };
      const moved = services.ops.teleportTo(
        botId,
        target,
        TEST_DIMENSION_ID,
        0,
        0,
      );
      t.expect.toBeTrue(moved.ok, "传送应成功");
      await wait(20);

      const after = t.expect.defined(
        services.ops.loadAnchorOf(botId),
        "移动后加载中心仍应存在",
      );
      t.expect.toBe(Math.floor(after.x), target.x, "加载中心 X 应跟随到新位置");
      t.expect.toBe(Math.floor(after.z), target.z, "加载中心 Z 应跟随到新位置");

      // 记录里不得出现独立的加载点字段（加载中心由运行时派生）
      const record = t.expect.defined(
        services.runtime.record(botId),
        "记录应仍在",
      );
      t.expect.toBe("loadAnchor" in record, false, "加载中心不得持久化");
    },
  },

  {
    id: "chunkload:offline-release",
    desc: "下线释放：ticking 清空、加载中心被清除（不得停在假人离开的位置）",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-下线",
        CHUNK_LOAD_MODE.TICKING4,
      );

      t.expect.toBe(tickingCount(botId), 1, "上线后应有一只 ticking");

      const offline = await services.lifecycle.offline(botId, "command");
      t.expect.toBeTrue(offline.ok, "下线应成功");
      await wait(10);

      t.expect.toBe(tickingCount(botId), 0, "下线必须移除 ticking");
      t.expect.toBe(
        services.ops.loadAnchorOf(botId),
        undefined,
        "下线应清除加载中心（迁原点后清除）",
      );
    },
  },

  {
    id: "chunkload:death-offline",
    desc: "自动重生关闭的死亡：立即转离线、ticking 移除、加载释放（本模组无死亡窗口）",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-死亡",
        CHUNK_LOAD_MODE.TICKING4,
      );

      t.expect.toBe(tickingCount(botId), 1, "上线后应有一只 ticking");

      // 关掉自动重生：本模组此时没有「待重生」状态，必须立即转离线
      const off = services.lifecycle.setSwitch(botId, "autoRespawn", false);
      t.expect.toBeTrue(off.ok, "关闭自动重生应成功");

      const killed = services.ops.kill(botId);
      t.expect.toBeTrue(killed.ok, "击杀应成功");
      await wait(10);

      // **判据全是可观测状态**：会话已拆、实体没了、ticking 清了、死亡点记下了
      t.expect.toBe(
        services.runtime.session(botId),
        undefined,
        "自动重生关闭必须立即转离线（本模组没有待重生时段）",
      );
      t.expect.toBe(tickingCount(botId), 0, "离线后 ticking 必须被移除");
      t.expect.toBe(
        services.ops.loadAnchorOf(botId),
        undefined,
        "实体已移除，加载通道随之消失",
      );

      const record = t.expect.defined(
        services.runtime.record(botId),
        "记录应仍在（离线不是删除）",
      );
      t.expect.toBe(record.declaredOnline, false, "记录应标为离线");
      const death = t.expect.defined(record.deathPoint, "死亡点必须被记录");
      t.expect.toBe(death.dimensionId, TEST_DIMENSION_ID, "死亡点自带维度");
    },
  },

  {
    id: "chunkload:three-step-teleport",
    desc: "跨维度传送三步：ticking 被搬到新维度并重新合体，同帧路径不推迟",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-三步",
        CHUNK_LOAD_MODE.TICKING4,
      );

      t.expect.defined(services.ops.readPose(botId), "应读到姿态");
      const to = { x: 8, y: 100, z: 8, dimensionId: "minecraft:nether" };

      // 走唯一入口：三步传送（解体→搬→合体）与位置事件是一次调用
      const moved = services.movement.moveBot(botId, to);
      t.expect.toBeTrue(moved.ok, `三步传送应成功（原因：${moved.reason}）`);

      if (moved.deferred) {
        // 座位未清空时会推迟一帧；此处必须能观察到「推迟」而不是静默成功
        t.expect.toBeTrue(moved.deferred, "推迟路径应如实回执");
        await wait(40);
      } else {
        await wait(20);
      }

      const ticking = listTickingOf(botId);
      t.expect.toBe(ticking.length, 1, "传送后仍应只有一只 ticking");
      t.expect.toBe(
        ticking[0]!.dimension.id,
        to.dimensionId,
        "ticking 必须被搬到目标维度",
      );
      t.expect.toBeTrue(anyMounted(botId), "传送完成后必须重新合体");

      const pose = t.expect.defined(
        services.ops.readPose(botId),
        "传送后应读到姿态",
      );
      t.expect.toBe(pose.dimensionId, to.dimensionId, "假人应在目标维度");
    },
  },

  {
    id: "chunkload:view-report",
    desc: "加载范围图：五段齐全、分布图固定 17 行、tick 状态声明为推导值",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-观测",
        CHUNK_LOAD_MODE.INHERIT57,
      );

      const report = inspectChunkLoad(botId);
      t.expect.toBeTrue(report.ok, `观测应成功（原因：${report.reason}）`);
      const lines = report.lines!;
      const text = lines.join("\n");

      t.expect.toMatch(lines[0]!, /加载范围/, "第一段是标题");
      t.expect.toContain(text, "坐标", "第二段应含坐标");
      t.expect.toContain(text, "区块", "第二段应含区块坐标");
      t.expect.toContain(text, "档位", "第三段应含档位");
      t.expect.toContain(text, "分布图", "第四段标题");
      t.expect.toContain(
        text,
        "tick 状态由档位推导",
        "必须声明 tick 是推导而非实测",
      );
      t.expect.toContain(text, "假人 > 真人玩家", "图例必须给出优先级");

      // 分布图固定 17 行，每行 17 个格子字符（去掉色码后）
      const gridLines = lines.filter((line) => {
        const stripped = line.replace(/§./g, "");
        return stripped.length === 17 && stripped === "█".repeat(17);
      });
      t.expect.toBe(
        gridLines.length,
        17,
        "分布图必须固定画满 17×17，不得按实际范围裁剪",
      );
    },
  },

  {
    id: "chunkload:respawn-return",
    desc: "重生归位：重生后再合体、坐标回到重生点；死亡点作为历史记录保留",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-重生",
        CHUNK_LOAD_MODE.TICKING4,
      );

      const before = t.expect.defined(
        services.runtime.record(botId),
        "记录应仍在",
      );
      const respawnPoint = { ...before.respawnPoint };

      // 自动重生默认开启：死亡后管线会在死亡窗口内 respawn 并在 20 刻后做尾段
      const killed = services.ops.kill(botId);
      t.expect.toBeTrue(killed.ok, "击杀应成功");
      await wait(60); // 死亡窗口 + respawn 尾段（20t）+ 挂载稳定

      const pose = t.expect.defined(
        services.ops.readPose(botId),
        "重生后应再次读到实体",
      );
      t.expect.toBe(
        pose.dimensionId,
        respawnPoint.dimensionId,
        "重生落点维度应等于记录重生点",
      );
      t.expect.toBe(
        Math.floor(pose.position.x),
        Math.floor(respawnPoint.x),
        "重生落点 X 应回到重生点",
      );
      t.expect.toBe(
        Math.floor(pose.position.z),
        Math.floor(respawnPoint.z),
        "重生落点 Z 应回到重生点",
      );

      t.expect.toBe(tickingCount(botId), 1, "重生后仍应只有一只 ticking");
      t.expect.toBeTrue(anyMounted(botId), "重生归位后必须重新合体");

      const after = t.expect.defined(
        services.runtime.record(botId),
        "记录应仍在",
      );
      t.expect.toBeTrue(
        after.deathPoint !== undefined,
        "死亡点作为历史记录保留（它不是当前坐标的重复）",
      );
      t.expect.toBe(
        after.position.x,
        pose.position.x,
        "当前坐标随位置事件同步到实体实际位置",
      );
    },
  },

  {
    id: "chunkload:ticking-container",
    desc: "ticking 边界：带容器、标签可区分、不是玩家实体（交互入口不会开假人菜单）",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-容器",
        CHUNK_LOAD_MODE.TICKING4,
      );

      const ticking = t.expect.defined(
        listTickingOf(botId)[0],
        "应存在一只 ticking",
      );
      t.expect.toBe(
        ticking.typeId,
        "mockplayer3:ticking",
        "必须是本模组的自定义实体",
      );

      const tags = ticking.getTags();
      t.expect.toBeTrue(
        tags.some(
          (tag) =>
            tag.startsWith("mockplayer3:ticking_") && tag.endsWith("_r4"),
        ),
        "主人标签必须带半径（脚本读不到 tick_world.radius，标签是唯一可恢复来源）",
      );
      t.expect.toBeFalse(
        tags.includes("mockplayer3:bot"),
        "不得带假人身份标签，否则交互入口会把它当假人、多重实体收敛会误删",
      );

      // 容器：27 格私有背包（可交互打开，但不掉落、不可被漏斗抽取）
      const inventory = t.expect.defined(
        (
          ticking as unknown as { getComponent: (type: string) => unknown }
        ).getComponent("minecraft:inventory"),
        "ticking 必须带容器组件",
      ) as { container?: unknown };
      t.expect.toBeTrue(inventory.container !== undefined, "容器必须可打开");

      // **它不是玩家实体**：假人交互入口先按 `instanceof Player` 收窄，因此对 ticking 不生效
      t.expect.toBeFalse(
        ticking instanceof Player,
        "ticking 不得是玩家实体，否则右键会开假人菜单",
      );
    },
  },

  {
    id: "chunkload:anchor-event",
    desc: "弱加载点随位移事件刷新：8 刻内到位（快于 20 刻心跳，证明是事件驱动而非巡检）",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-事件",
        CHUNK_LOAD_MODE.WEAK,
      );

      const before = t.expect.defined(
        services.ops.loadAnchorOf(botId),
        "弱加载档应已设加载点",
      );
      t.expect.toBe(Math.floor(before.x), SPAWN.x, "初始加载点应在出生点");
      t.expect.toBe(Math.floor(before.z), SPAWN.z, "初始加载点应在出生点");

      // 走唯一入口：三步传送 + 位置事件 + 加载迁移一次完成
      const target = { x: 400, y: 100, z: 400, dimensionId: TEST_DIMENSION_ID };
      const moved = services.movement.moveBot(botId, target);
      t.expect.toBeTrue(moved.ok, `位移应成功：${moved.reason}`);
      t.expect.toBe(moved.deferred, undefined, "无乘客时不得推迟");

      // **只用 8 刻**：心跳是 20 刻一轮。若 8 刻内加载点已到位，只能是事件驱动做的
      await wait(8);

      const after = t.expect.defined(
        services.ops.loadAnchorOf(botId),
        "位移后加载点应仍在",
      );
      t.expect.toBe(
        Math.floor(after.x),
        target.x,
        "加载点 X 必须已跟到新位置（事件驱动）",
      );
      t.expect.toBe(
        Math.floor(after.z),
        target.z,
        "加载点 Z 必须已跟到新位置（事件驱动）",
      );
    },
  },

  {
    id: "chunkload:cold-start",
    desc: "冷启动：从未加载过的区块里上线，本刻不生成、等就绪后自动生成（不靠 20 刻心跳）",
    async run(t) {
      // 测试维度里一个**从没去过**的远区：该区块必定未加载
      const cold = { x: 30_000, y: 100, z: 30_000 };
      const botId = await createOnlineBot(
        t,
        "实机常加载-冷启动",
        CHUNK_LOAD_MODE.TICKING4,
        cold,
      );

      // createOnlineBot 内部等 20 刻：够覆盖「设锚点 → 区块进入 tick → 生成」的完整时序
      const ticking = listTickingOf(botId);
      t.expect.toBe(
        ticking.length,
        1,
        "冷启动上线后必须已有一只 ticking（不得靠心跳兜底）",
      );
      t.expect.toBe(
        ticking[0]!.dimension.id,
        TEST_DIMENSION_ID,
        "ticking 应在假人所在维度",
      );

      // 加载点必须已经在冷区：证明锚点先设好、再生成
      const anchor = t.expect.defined(
        services.ops.loadAnchorOf(botId),
        "冷启动也应设置加载点",
      );
      t.expect.toBe(Math.floor(anchor.x), cold.x, "加载点应指向冷区");
      t.expect.toBe(Math.floor(anchor.z), cold.z, "加载点应指向冷区");
    },
  },

  {
    id: "chunkload:dedupe-1to1",
    desc: "1:1 硬约束：人为再生成一只同主 ticking，下一轮心跳必须收敛回 1 只",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-去重",
        CHUNK_LOAD_MODE.TICKING4,
      );
      t.expect.toBe(tickingCount(botId), 1, "初始应恰好一只");

      // 人为多生成一只（模拟并发残留）：同主人、同半径
      const pose = t.expect.defined(services.ops.readPose(botId), "应读到姿态");
      const extra = spawnTicking({
        botId,
        location: {
          x: pose.position.x,
          y: pose.position.y,
          z: pose.position.z,
        },
        dimensionId: pose.dimensionId,
        radius: 4,
      });
      if (!extra.ok) throw new Error(`多生成一只应成功：${extra.reason}`);
      t.expect.toBe(
        tickingCount(botId),
        2,
        "此时应有两只（制造出竞态残留的状态）",
      );

      // 心跳 20 刻一轮：等一轮半
      await wait(30);
      t.expect.toBe(
        tickingCount(botId),
        1,
        "心跳必须把多余的那只收敛掉（1:1 是硬约束）",
      );
    },
  },

  {
    id: "chunkload:kick-deferred",
    desc: "建立延迟：kick 当刻不设加载点，下一拍才建立（参考语义）",
    async run(t) {
      const botId = await createOnlineBot(
        t,
        "实机常加载-延迟",
        CHUNK_LOAD_MODE.WEAK,
      );

      const cleared = services.ops.clearLoadAnchor(botId);
      t.expect.toBeTrue(cleared.ok, "清除加载点应成功");
      await wait(2);
      t.expect.toBe(
        services.ops.loadAnchorOf(botId),
        undefined,
        "清除后应为空",
      );

      services.chunkLoad.kick(botId);
      t.expect.toBe(
        services.ops.loadAnchorOf(botId),
        undefined,
        "kick 当刻不得建立（参考是推迟一拍）",
      );

      await wait(3);
      t.expect.defined(
        services.ops.loadAnchorOf(botId),
        "下一拍必须已建立加载点",
      );
    },
  },

  {
    id: "chunkload:diag-ticking",
    desc: "诊断：按维度枚举全部实体并按 typeId 筛 ticking，打印数量/标签/坐标与异常",
    run(t) {
      let total = 0;
      for (const type of DimensionTypes.getAll()) {
        let dimension;
        try {
          dimension = world.getDimension(type.typeId);
        } catch (error) {
          console.info(
            `MP3_DIAG|dim=${type.typeId}|dimError|${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }

        let all;
        try {
          all = dimension.getEntities();
        } catch (error) {
          console.info(
            `MP3_DIAG|dim=${type.typeId}|enumError|${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }

        const tickings = all.filter((entity) => {
          try {
            return entity.typeId === "mockplayer3:ticking";
          } catch {
            return false;
          }
        });

        console.info(
          `MP3_DIAG|dim=${type.typeId}|entities=${all.length}|ticking=${tickings.length}`,
        );
        for (const entity of tickings) {
          total += 1;
          let position = "?";
          let tags = "?";
          try {
            const loc = entity.location;
            position = `${Math.floor(loc.x)},${Math.floor(loc.y)},${Math.floor(loc.z)}`;
            tags = entity.getTags().join("+") || "无标签";
          } catch {
            /* 失效 */
          }
          console.info(
            `MP3_DIAG|entry|${type.typeId}|${position}|${tags}|${entity.id.slice(0, 8)}`,
          );
        }
      }
      console.info(`MP3_DIAG|tickingTotal=${total}`);
      t.expect.toBe(total >= 0, true, "诊断不改变状态");
    },
  },

  {
    id: "chunkload:diag-portal",
    desc: "诊断：在线假人的碰撞箱、周围方块、门户判定、骑乘读数与心跳可见性",
    run(t) {
      for (const botId of services.runtime.sessions.keys()) {
        const record = services.runtime.record(botId);
        const pose = services.ops.readPose(botId);
        const holder = services.ops.asRideable(botId);
        const ticking = listTickingOf(botId)[0];
        const mounted =
          holder && ticking ? isMountedOn(ticking, holder) : "无法判定";
        console.info(
          `MP3_PORTAL|bot=${botId}|name=${record?.name ?? "?"}|pose=${pose ? `${Math.floor(pose.position.x)},${Math.floor(pose.position.y)},${Math.floor(pose.position.z)}@${pose.dimensionId}` : "无实体"}` +
            `|holder=${holder ? "有" : "无"}|ticking=${ticking ? "有" : "无"}|mounted=${String(mounted)}`,
        );

        // 碰撞箱与周围方块（复刻引擎侧判定，观察每一步的中间值）
        try {
          const raw = entityGateway.resolveBot(botId);
          if (!raw) {
            console.info(`MP3_PORTAL|bot=${botId}|rawEntity=不可得`);
            continue;
          }
          const aabb = (
            raw as unknown as {
              getAABB(): {
                center: { x: number; y: number; z: number };
                extent: { x: number; y: number; z: number };
              };
            }
          ).getAABB();
          console.info(
            `MP3_PORTAL|bot=${botId}|aabbCenter=${aabb.center.x.toFixed(2)},${aabb.center.y.toFixed(2)},${aabb.center.z.toFixed(2)}|extent=${aabb.extent.x.toFixed(2)},${aabb.extent.y.toFixed(2)},${aabb.extent.z.toFixed(2)}`,
          );
          const dimension = (
            raw as unknown as {
              dimension: {
                getBlock(loc: {
                  x: number;
                  y: number;
                  z: number;
                }): { typeId: string } | undefined;
              };
            }
          ).dimension;
          const seen: string[] = [];
          for (let dy = -1; dy <= 2; dy += 1) {
            for (let dx = -1; dx <= 1; dx += 1) {
              for (let dz = -1; dz <= 1; dz += 1) {
                const base = {
                  x: Math.floor(pose?.position.x ?? 0),
                  y: Math.floor(pose?.position.y ?? 0),
                  z: Math.floor(pose?.position.z ?? 0),
                };
                const block = dimension.getBlock({
                  x: base.x + dx,
                  y: base.y + dy,
                  z: base.z + dz,
                });
                if (block && block.typeId.includes("portal"))
                  seen.push(`${dx},${dy},${dz}=${block.typeId}`);
              }
            }
          }
          console.info(
            `MP3_PORTAL|bot=${botId}|portalBlocks=${seen.join(";") || "附近无门方块"}`,
          );

          // 家族与座位：addRider 返回 false 时，唯一能定位原因的两组读数
          try {
            const family = ticking
              ? ((
                  ticking as unknown as { getComponent(t: string): unknown }
                ).getComponent("minecraft:type_family") as
                  { family?: string[] } | undefined)
              : undefined;
            console.info(
              `MP3_PORTAL|bot=${botId}|tickingFamily=[${(family?.family ?? []).join(",")}]`,
            );
          } catch (error) {
            console.info(
              `MP3_PORTAL|bot=${botId}|familyError|${error instanceof Error ? error.message : String(error)}`,
            );
          }
          try {
            const rideable = (
              raw as unknown as { getComponent(t: string): unknown }
            ).getComponent("minecraft:rideable") as
              | {
                  familyTypes?: string[];
                  seatCount?: number;
                  getRiders(): Array<{ id: string }>;
                }
              | undefined;
            console.info(
              `MP3_PORTAL|bot=${botId}|seats=${rideable?.seatCount ?? "?"}|acceptFamilies=[${(rideable?.familyTypes ?? []).join(",")}]|riders=${rideable?.getRiders().length ?? "?"}`,
            );
          } catch (error) {
            console.info(
              `MP3_PORTAL|bot=${botId}|seatError|${error instanceof Error ? error.message : String(error)}`,
            );
          }

          // 原始骑乘读数：两个来源都打出来（getRiders 与 riding 组件）
          try {
            const rideable = (
              raw as unknown as { getComponent(t: string): unknown }
            ).getComponent("minecraft:rideable") as
              | { getRiders(): Array<{ id: string; typeId: string }> }
              | undefined;
            const riders =
              rideable
                ?.getRiders()
                .map((r) => `${r.typeId}:${r.id.slice(0, 8)}`) ?? [];
            console.info(
              `MP3_PORTAL|bot=${botId}|riders=[${riders.join(",")}]`,
            );
            try {
              const tPos = ticking
                ? (
                    ticking as unknown as {
                      location?: { x: number; y: number; z: number };
                    }
                  ).location
                : undefined;
              const tTouch = ticking
                ? touchesPortal(ticking as never)
                : undefined;
              console.info(
                `MP3_PORTAL|bot=${botId}|tickingPos=${tPos ? `${tPos.x.toFixed(1)},${tPos.y.toFixed(1)},${tPos.z.toFixed(1)}` : "无"}|tickingTouch=${String(tTouch)}`,
              );
            } catch (e) {
              console.info(`MP3_PORTAL|bot=${botId}|tickingPosErr`);
            }
          } catch (error) {
            console.info(
              `MP3_PORTAL|bot=${botId}|ridersError|${error instanceof Error ? error.message : String(error)}`,
            );
          }
          try {
            const riding = ticking
              ? ((
                  ticking as unknown as { getComponent(t: string): unknown }
                ).getComponent("minecraft:riding") as
                  { entityRidingOn?: { id: string } } | undefined)
              : undefined;
            console.info(
              `MP3_PORTAL|bot=${botId}|ridingComponent=${riding ? `on=${riding.entityRidingOn?.id?.slice(0, 8) ?? "无"}` : "null"}|tickingId=${ticking ? ticking.id.slice(0, 8) : "-"}`,
            );
          } catch (error) {
            console.info(
              `MP3_PORTAL|bot=${botId}|ridingError|${error instanceof Error ? error.message : String(error)}`,
            );
          }
        } catch (error) {
          console.info(
            `MP3_PORTAL|bot=${botId}|probeError|${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
      t.expect.toBe(true, true, "诊断");
    },
  },

  {
    id: "chunkload:diag-portalplace",
    desc: "诊断：在测试维度尝试三种铺门方式并回读类型",
    async run(t) {
      const spot = { x: 760, y: 100, z: 760 };
      const dimension = world.getDimension(TEST_DIMENSION_ID) as unknown as {
        getBlock(loc: { x: number; y: number; z: number }):
          | {
              typeId: string;
              setType(id: string): void;
              setPermutation(p: unknown): void;
            }
          | undefined;
        runCommandAsync?: (command: string) => Promise<unknown>;
        runCommand?: (command: string) => unknown;
      };

      const read = (): string => {
        try {
          return dimension.getBlock(spot)?.typeId ?? "无";
        } catch (error) {
          return `读失败:${error instanceof Error ? error.message : String(error)}`;
        }
      };

      try {
        dimension.getBlock(spot)?.setType("minecraft:portal");
      } catch (error) {
        console.info(
          `MP3_PLACE|setType|err=${error instanceof Error ? error.message : String(error)}`,
        );
      }
      console.info(`MP3_PLACE|afterSetType|${read()}`);

      try {
        const { BlockPermutation } = await import("@minecraft/server");
        dimension
          .getBlock(spot)
          ?.setPermutation(BlockPermutation.resolve("minecraft:portal"));
      } catch (error) {
        console.info(
          `MP3_PLACE|setPermutation|err=${error instanceof Error ? error.message : String(error)}`,
        );
      }
      console.info(`MP3_PLACE|afterSetPermutation|${read()}`);

      if (typeof dimension.runCommand === "function") {
        try {
          dimension.runCommand(`setblock ${spot.x} ${spot.y} ${spot.z} portal`);
        } catch (error) {
          console.info(
            `MP3_PLACE|syncCommand|err=${error instanceof Error ? error.message : String(error)}`,
          );
        }
        console.info(`MP3_PLACE|afterSyncCommand|${read()}`);
      } else {
        console.info("MP3_PLACE|syncCommand|unavailable");
      }

      if (typeof dimension.runCommandAsync === "function") {
        try {
          await dimension.runCommandAsync(
            `setblock ${spot.x} ${spot.y} ${spot.z} portal`,
          );
        } catch (error) {
          console.info(
            `MP3_PLACE|command|err=${error instanceof Error ? error.message : String(error)}`,
          );
        }
        console.info(`MP3_PLACE|afterCommand|${read()}`);
      } else {
        console.info("MP3_PLACE|command|unavailable");
      }

      t.expect.toBe(true, true, "诊断");
    },
  },

  {
    id: "chunkload:diag-bots",
    desc: "诊断：列出运行时注册表里的全部假人（id/名字/在线/重启恢复/主人）与会话",
    run(t) {
      let total = 0;
      for (const [botId, record] of services.runtime.records) {
        total += 1;
        const session = services.runtime.session(botId);
        console.info(
          `MP3_BOTS|id=${botId}|name=${record.name}|declaredOnline=${record.declaredOnline}` +
            `|resume=${record.resumeOnRestart}|owner=${record.ownerKey ?? "无"}` +
            `|session=${session ? `${session.state}:${session.epoch}` : "无"}` +
            `|resumeMode=${record.resumeOnRestart}`,
        );
      }
      console.info(`MP3_BOTS|total=${total}`);
      t.expect.toBe(true, true, "诊断");
    },
  },

  {
    id: "chunkload:auto-report",
    desc: "主动改档后 2 刻自动输出加载范围；离线改档不出图（抑制条件）",
    async run(t) {
      const actor = world.getPlayers()[0];
      if (!actor) {
        t.expect.toBe(true, true, "无真人在线，跳过（报告需要发给操作者）");
        return;
      }
      const botId = await createOnlineBot(
        t,
        "实机常加载-出图",
        CHUNK_LOAD_MODE.WEAK,
      );
      const viewer = { key: actor.name, isOp: true } as never;

      const before = reportOpenCount();
      const changed = services.lifecycle.setChunkLoad(
        viewer,
        botId,
        CHUNK_LOAD_MODE.TICKING4,
      );
      if (!changed.ok) throw new Error(`改档应成功：${changed.reason}`);
      // 参考就绪判据：2 刻后等通道生效，最多 20 刻；这里留到 25 刻
      for (let i = 0; i < 12 && reportOpenCount() === before; i += 1)
        await wait(2);
      t.expect.toBe(
        reportOpenCount(),
        before + 1,
        "改档成功后通道生效时必须自动输出一次加载范围",
      );

      // 离线改档：范围没变，不得出图
      const offline = await services.lifecycle.offline(botId, "command");
      t.expect.toBeTrue(offline.ok, "下线应成功");
      await wait(2);
      const beforeOffline = reportOpenCount();
      const deferred = services.lifecycle.setChunkLoad(
        viewer,
        botId,
        CHUNK_LOAD_MODE.INHERIT57,
      );
      t.expect.toBeTrue(deferred.ok, "离线改档仍应写入记录");
      await wait(6);
      t.expect.toBe(
        reportOpenCount(),
        beforeOffline,
        "离线改档不得输出报告（范围未变化）",
      );
    },
  },

  {
    id: "chunkload:inherit-move",
    desc: "继承57：传送到远处后，57 区必须在新位置重建，旧位置释放",
    async run(t) {
      const dim = world.getDimension(TEST_DIMENSION_ID);
      const loadedAt = (x: number, z: number): boolean => {
        try {
          return dim.isChunkLoaded({
            x: Math.floor(x / 16) * 16 + 8,
            y: 100,
            z: Math.floor(z / 16) * 16 + 8,
          });
        } catch {
          return false;
        }
      };
      const waitLoaded = async (
        x: number,
        z: number,
        want: boolean,
        budget: number,
      ): Promise<boolean> => {
        for (let i = 0; i < budget; i += 1) {
          if (loadedAt(x, z) === want) return true;
          await wait(5);
        }
        return loadedAt(x, z) === want;
      };

      const spot = { x: 60_000, y: 100, z: 60_000 };
      const botId = await createOnlineBot(
        t,
        "实机常加载-继承迁移",
        CHUNK_LOAD_MODE.INHERIT57,
        spot,
      );

      // 环 4 的边界区块：只有继承 57 覆盖到这里（弱加载只有中心附近）
      const ring = (p: { x: number; z: number }) => ({
        x: p.x + 4 * 16,
        z: p.z,
      });
      t.expect.toBeTrue(
        await waitLoaded(ring(spot).x, ring(spot).z, true, 24),
        "初始位置必须建出继承层（环 4 已加载）",
      );

      const target = {
        x: 62_000,
        y: 100,
        z: 62_000,
        dimensionId: TEST_DIMENSION_ID,
      };
      const moved = services.movement.moveBot(botId, target);
      t.expect.toBeTrue(moved.ok, `位移应成功：${moved.reason}`);

      // 合并窗口 20 刻 + 建区最长 100 刻
      const arrived = await waitLoaded(
        ring(target).x,
        ring(target).z,
        true,
        30,
      );
      console.info(`MP3_INHERIT|moved|old=...|-|newLoaded=${arrived}`);
      t.expect.toBeTrue(arrived, "传送后必须在新位置重建 57 区");

      const oldReleased = await waitLoaded(
        ring(spot).x,
        ring(spot).z,
        false,
        12,
      );
      t.expect.toBeTrue(oldReleased, "旧位置的继承层必须释放");
    },
  },

  {
    id: "chunkload:position-persist",
    desc: "主动位移后位置必须既更新内存记录、也落盘（重启读回的来源）",
    async run(t) {
      const spot = { x: 64_000, y: 100, z: 64_000 };
      const botId = await createOnlineBot(
        t,
        "实机常加载-落盘",
        CHUNK_LOAD_MODE.WEAK,
        spot,
      );
      await wait(2);

      const target = {
        x: spot.x + 3000,
        y: 100,
        z: spot.z + 3000,
        dimensionId: TEST_DIMENSION_ID,
      };
      const moved = services.movement.moveBot(botId, target);
      t.expect.toBeTrue(moved.ok, `位移应成功：${moved.reason}`);
      t.expect.toBe(moved.deferred, undefined, "弱加载无乘客，不得推迟");
      await wait(3);

      const memory = services.runtime.record(botId);
      t.expect.toBeTrue(memory !== undefined, "记录必须存在");
      t.expect.toBe(
        Math.floor(memory!.position.x),
        target.x,
        "内存记录位置必须已更新",
      );

      const disk = services.saveGate.loadRecord(botId);
      t.expect.toBeTrue(disk !== undefined, "落盘记录必须可读回");
      t.expect.toBe(
        Math.floor(disk!.position.x),
        target.x,
        "落盘位置必须已更新（重启读回的就是它）",
      );
      t.expect.toBe(
        Math.floor(disk!.position.z),
        target.z,
        "落盘 Z 也必须更新",
      );
    },
  },
];
