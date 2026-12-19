// ─── ticking 实体与传送门判定测试（注入端口） ──────────────────────
// 锁住三条只在真机才看得出的行为：生成前必须查区块、打标签失败必须移除、
// 合体要求同维度；以及传送门判定的两个实测反例（门旁不接触、跨两层高度接触）。
import "./stubs/MinecraftRuntime"; // 必须首行：@minecraft/* 只发 d.ts

import test from "node:test";
import assert from "node:assert/strict";

import {
  countPassengers,
  dismountTicking,
  isTickingEntity,
  listAllTicking,
  listTickingOf,
  mountTicking,
  removeTicking,
  resetTickingPorts,
  setTickingPorts,
  spawnEventOfRadius,
  spawnTicking,
} from "../scripts/engine/TickingBody";
import { setPortalPorts, touchesPortal } from "../scripts/engine/Portal";
import {
  TICKING_ENTITY_ID,
  TICKING_TAG,
  tickingTagOf,
} from "../scripts/domain/Ticking";

const OVERWORLD = "minecraft:overworld";
const NETHER = "minecraft:nether";

/** 假实体工厂：只实现本层用到的那几个成员 */
function fakeEntity(over: Record<string, unknown> = {}) {
  const tags: string[] = [];
  const calls = {
    removed: 0,
    teleported: [] as Array<{ loc: unknown; dim?: unknown }>,
  };
  const entity = {
    id: "e1",
    typeId: TICKING_ENTITY_ID,
    isValid: true,
    dimension: { id: OVERWORLD },
    getTags: () => [...tags],
    addTag: (tag: string) => {
      if ((entity as { failTag?: boolean }).failTag)
        throw new Error("标签写入失败");
      tags.push(tag);
      return true;
    },
    remove: () => {
      calls.removed += 1;
      entity.isValid = false;
    },
    teleport: (loc: unknown, dim?: unknown) => {
      calls.teleported.push({ loc, dim });
    },
    ...over,
  };
  return { entity, tags, calls };
}

/** 玩家形实体：带可编程座位组件 */
function fakePlayer(over: Record<string, unknown> = {}) {
  const riders: Array<{ id: string }> = [];
  const player = {
    id: "p1",
    isValid: true,
    dimension: { id: OVERWORLD },
    getComponent: (type: string) =>
      type === "minecraft:rideable"
        ? {
            getRiders: () => [...riders],
            addRider: (rider: { id: string }) => {
              if ((player as { rejectRider?: boolean }).rejectRider)
                return false;
              riders.push({ id: rider.id });
              return true;
            },
            ejectRiders: () => {
              riders.length = 0;
            },
          }
        : undefined,
    ...over,
  };
  return { player, riders };
}

test("生成事件名：半径 2~6 各有事件，越界无", () => {
  assert.equal(spawnEventOfRadius(4), "mockplayer3:set_r4");
  assert.equal(spawnEventOfRadius(6), "mockplayer3:set_r6");
  assert.equal(spawnEventOfRadius(7), undefined);
  assert.equal(spawnEventOfRadius(1), undefined);
});

test("生成：区块未加载时按延后返回，不调用生成", () => {
  let spawned = 0;
  setTickingPorts({
    isChunkLoaded: () => false,
    spawnEntity: () => ((spawned += 1), fakeEntity().entity as never),
  });

  const result = spawnTicking({
    botId: 3,
    location: { x: 0, y: 64, z: 0 },
    dimensionId: OVERWORLD,
    radius: 4,
  });
  assert.equal(result.ok, false);
  assert.equal(result.deferred, true);
  assert.match(result.reason, /未加载/);
  assert.equal(spawned, 0, "未加载区块不得尝试生成");
});

test("生成：成功时打上标记与主人标签", () => {
  const { entity, tags } = fakeEntity();
  setTickingPorts({
    isChunkLoaded: () => true,
    spawnEntity: () => entity as never,
  });

  const result = spawnTicking({
    botId: 3,
    location: { x: 0, y: 64, z: 0 },
    dimensionId: OVERWORLD,
    radius: 5,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(tags, [TICKING_TAG, tickingTagOf(3, 5)]);
});

test("生成：打标签失败必须移除实体（不留无法归属的 ticking）", () => {
  const { entity, calls } = fakeEntity({ failTag: true });
  setTickingPorts({
    isChunkLoaded: () => true,
    spawnEntity: () => entity as never,
  });

  const result = spawnTicking({
    botId: 4,
    location: { x: 0, y: 64, z: 0 },
    dimensionId: OVERWORLD,
    radius: 3,
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /打标签失败/);
  assert.equal(calls.removed, 1);
});

test("生成：生成瞬间区块被卸载按延后处理，不判失败", () => {
  setTickingPorts({
    isChunkLoaded: () => true,
    spawnEntity: () => {
      throw new Error("Location is in an unloaded chunk");
    },
  });
  const result = spawnTicking({
    botId: 5,
    location: { x: 0, y: 64, z: 0 },
    dimensionId: OVERWORLD,
    radius: 4,
  });
  assert.equal(result.deferred, true);
  assert.equal(result.ok, false);
});

test("生成：半径越界直接拒绝", () => {
  setTickingPorts({
    isChunkLoaded: () => true,
    spawnEntity: () => {
      throw new Error("不该被调用");
    },
  });
  const result = spawnTicking({
    botId: 6,
    location: { x: 0, y: 64, z: 0 },
    dimensionId: OVERWORLD,
    radius: 9,
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /2~6/);
});

test("枚举：按主人标签跨维度筛，维度不可用跳过", () => {
  const mine = fakeEntity({ id: "mine" });
  mine.entity.getTags = () => [TICKING_TAG, tickingTagOf(7, 4)];
  const other = fakeEntity({ id: "other" });
  other.entity.getTags = () => [TICKING_TAG, tickingTagOf(8, 4)];
  const dead = fakeEntity({ id: "dead" });
  dead.entity.isValid = false;

  setTickingPorts({
    listDimensionIds: () => [OVERWORLD, "broken", NETHER],
    getDimension: (id: string) => {
      if (id === "broken") throw new Error("维度不可用");
      return {
        id,
        getEntities: () =>
          (id === OVERWORLD
            ? [mine.entity, other.entity, dead.entity]
            : []) as never,
        spawnEntity: () => mine.entity as never,
      };
    },
  });

  assert.deepEqual(
    listTickingOf(7).map((e) => e.id),
    ["mine"],
  );
  assert.equal(listTickingOf(8)[0]!.id, "other");
  assert.equal(listAllTicking().length, 2, "失效实体不计入");
});

test("移除：幂等，失效实体按已不存在处理", () => {
  const { entity, calls } = fakeEntity();
  assert.equal(removeTicking(entity as never).ok, true);
  assert.equal(calls.removed, 1);
  assert.equal(removeTicking(entity as never).ok, true, "重复移除不抛错");
  assert.equal(removeTicking(undefined).ok, true);

  const throwing = fakeEntity({
    remove: () => {
      throw new Error("引擎拒绝");
    },
  });
  const failed = removeTicking(throwing.entity as never);
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /移除失败/);
});

test("合体：不同维度拒绝并给出双方维度", () => {
  const { entity } = fakeEntity();
  const { player } = fakePlayer({ dimension: { id: NETHER } });
  const result = mountTicking(entity as never, player as never);
  assert.equal(result.ok, false);
  assert.match(result.reason, /不同维度不能合体/);
  assert.ok(
    result.reason.includes(OVERWORLD) && result.reason.includes(NETHER),
  );
});

test("合体：已合体幂等返回成功；返回 false 时补读乘客列表", () => {
  const { entity } = fakeEntity();
  const { player, riders } = fakePlayer();

  assert.equal(mountTicking(entity as never, player as never).ok, true);
  assert.equal(riders.length, 1);
  assert.match(
    mountTicking(entity as never, player as never).reason,
    /已在合体状态/,
  );

  // 引擎放上座位却返回 false 的情形：必须按成功处理
  const { entity: e2 } = fakeEntity({ id: "e2" });
  const lying = fakePlayer();
  (lying.player as { rejectRider?: boolean }).rejectRider = true;
  lying.player.getComponent = (type: string) =>
    type === "minecraft:rideable"
      ? {
          getRiders: () => [{ id: "e2" }],
          addRider: () => false,
          ejectRiders: () => undefined,
        }
      : undefined;
  assert.equal(mountTicking(e2 as never, lying.player as never).ok, true);
});

test("合体：没有座位组件时报可读原因", () => {
  const { entity } = fakeEntity();
  const noSeat = fakePlayer({ getComponent: () => undefined });
  const result = mountTicking(entity as never, noSeat.player as never);
  assert.equal(result.ok, false);
  assert.match(result.reason, /没有座位组件/);
});

test("解体：全部乘客移出，且不同帧复查", () => {
  const { entity } = fakeEntity();
  const { player, riders } = fakePlayer();
  mountTicking(entity as never, player as never);
  riders.push({ id: "parrot" }, { id: "someone" });

  const result = dismountTicking(entity as never, player as never);
  assert.equal(result.ok, true);
  assert.equal(
    riders.length,
    0,
    "必须 ejectRiders 全部移出（跨维度传送要求座位全空）",
  );
});

test("countPassengers：读不到座位时为 0，不抛错", () => {
  const { player, riders } = fakePlayer();
  assert.equal(countPassengers(player as never), 0);
  riders.push({ id: "a" }, { id: "b" });
  assert.equal(countPassengers(player as never), 2);
  assert.equal(countPassengers(undefined), 0);
  assert.equal(
    countPassengers({
      ...player,
      getComponent: () => {
        throw new Error("失效");
      },
    } as never),
    0,
  );
});

test("isTickingEntity：类型与标签双重判定", () => {
  const { entity } = fakeEntity({ getTags: () => [TICKING_TAG] } as never);
  assert.equal(isTickingEntity(entity as never), true);

  const wrongType = fakeEntity({
    typeId: "minecraft:parrot",
    getTags: () => [TICKING_TAG],
  } as never);
  assert.equal(isTickingEntity(wrongType.entity as never), false);

  const wrongTag = fakeEntity({ getTags: () => ["mockplayer3:bot"] } as never);
  assert.equal(isTickingEntity(wrongTag.entity as never), false);
  assert.equal(isTickingEntity(undefined), false);
});

test("传送门：门旁一格不判接触（外扩网格的错判）", () => {
  const portalAt = (x: number) => ({
    typeId: x === 9 ? "minecraft:portal" : "minecraft:stone",
  });
  setPortalPorts({
    getDimension: () => ({
      getBlock: (loc: { x: number }) => portalAt(loc.x),
    }),
  });

  // 玩家站在 x=10.5，碰撞箱只覆盖方块列 10；门在 9 → 不得判接触
  const beside = {
    isValid: true,
    dimension: { id: OVERWORLD },
    getAABB: () => ({
      center: { x: 10.5, y: 64.9, z: 0.5 },
      extent: { x: 0.3, y: 0.9, z: 0.3 },
    }),
  };
  assert.equal(touchesPortal(beside as never), false);

  // 同一套判据下，站在门里（x=9.5）必须判接触
  const inside = {
    ...beside,
    getAABB: () => ({
      center: { x: 9.5, y: 64.9, z: 0.5 },
      extent: { x: 0.3, y: 0.9, z: 0.3 },
    }),
  };
  assert.equal(touchesPortal(inside as never), true);
});

test("传送门：跨两层高度必须判接触（只看 dy∈{0,1} 的漏判）", () => {
  setPortalPorts({
    getDimension: () => ({
      getBlock: (loc: { y: number }) => ({
        typeId: loc.y === 65 ? "minecraft:end_portal" : "minecraft:air",
      }),
    }),
  });
  const entity = {
    isValid: true,
    dimension: { id: OVERWORLD },
    getAABB: () => ({
      center: { x: 0.5, y: 64.9, z: 0.5 },
      extent: { x: 0.3, y: 0.9, z: 0.3 },
    }),
  };
  assert.equal(
    touchesPortal(entity as never),
    true,
    "碰撞箱覆盖 y=64 与 y=65，门在 65",
  );
});

test("传送门：失效实体与读不到的碰撞箱都按未接触", () => {
  setPortalPorts({
    getDimension: () => ({ getBlock: () => ({ typeId: "minecraft:portal" }) }),
  });
  assert.equal(
    touchesPortal({
      isValid: false,
      dimension: { id: OVERWORLD },
      getAABB: () => ({}),
    } as never),
    false,
  );
  assert.equal(
    touchesPortal({
      isValid: true,
      dimension: { id: OVERWORLD },
      getAABB: () => {
        throw new Error("读不到");
      },
    } as never),
    false,
  );
});

test("端口可重置", () => {
  resetTickingPorts();
  setPortalPorts(undefined);
  assert.equal(typeof spawnTicking, "function");
});
