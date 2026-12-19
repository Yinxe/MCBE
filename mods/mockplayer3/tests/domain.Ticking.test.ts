// ─── ticking 判定 domain 测试 ─────────────────────────────────────
// 重点覆盖四类会静默出错的判定：真值表每一行、标签往返与坏标签容错、
// 孤儿判定的「初始化前不判」与「不看实体存在性」、AABB 相交的两个实测反例
// （站在门旁不得判相交、跨层高度必须判相交）。
import test from "node:test";
import assert from "node:assert/strict";

import {
  PORTAL_BLOCK_IDS,
  TICKING_ENTITY_ID,
  TICKING_LOCATION,
  TICKING_OWNER_PREFIX,
  TICKING_PLAYER_STATE,
  TICKING_TAG,
  blocksInAabb,
  convergeTicking,
  isPortalBlock,
  isTickingTags,
  orphanCheckOf,
  ownerOfTags,
  parseTickingTag,
  radiusConsistencyOf,
  tickingPlanOf,
  tickingTagOf,
} from "../scripts/domain/Ticking";
import { toTickingPlayerState } from "../scripts/domain/TickingState";
import { BOT_MARKER_TAG } from "../scripts/domain/Record";

test("常量：标识与标签前缀与假人身份标签可区分", () => {
  assert.equal(TICKING_ENTITY_ID, "mockplayer3:ticking");
  assert.equal(TICKING_TAG, "mockplayer3:ticking");
  assert.ok(TICKING_OWNER_PREFIX.startsWith(TICKING_TAG));
  assert.notEqual(
    TICKING_ENTITY_ID,
    "mockplayer3:bot",
    "不得与假人身份标识共用命名空间",
  );
});

test("主人标签：往返一致，半径越界与非整数身份返回空串", () => {
  assert.equal(tickingTagOf(7, 4), "mockplayer3:ticking_7_r4");
  assert.deepEqual(parseTickingTag(tickingTagOf(7, 4)), {
    botId: 7,
    radius: 4,
  });
  assert.deepEqual(parseTickingTag(tickingTagOf(1, 2)), {
    botId: 1,
    radius: 2,
  });

  assert.equal(tickingTagOf(7, 1), "", "半径 1 低于下限");
  assert.equal(tickingTagOf(7, 7), "", "半径 7 超上限");
  assert.equal(tickingTagOf(0, 4), "", "botId 必须为正整数");
  assert.equal(tickingTagOf(7.5, 4), "", "botId 必须是整数");
});

test("标签解析：坏标签一律 undefined，绝不抛错", () => {
  for (const bad of [
    undefined,
    null,
    123,
    "",
    "mockplayer3:ticking",
    "mockplayer3:ticking_7",
    "mockplayer3:ticking_7_r",
    "mockplayer3:ticking_7_r9",
    "mockplayer3:ticking__r4",
    "other:ticking_7_r4",
  ]) {
    assert.equal(parseTickingTag(bad), undefined, `应拒绝：${String(bad)}`);
  }
});

test("ownerOfTags / isTickingTags：按标记标签筛，不被类型名误导", () => {
  const tags = [TICKING_TAG, "mockplayer3:ticking_9_r5"];
  assert.deepEqual(ownerOfTags(tags), { botId: 9, radius: 5 });
  assert.equal(isTickingTags(tags), true);
  assert.equal(isTickingTags(["mockplayer3:bot"]), false);
  assert.deepEqual(
    ownerOfTags(["mockplayer3:ticking_9_r5"]),
    { botId: 9, radius: 5 },
    "有主人标签即可归属",
  );
  assert.equal(ownerOfTags(undefined), undefined);
});

test("真值表：七行逐行", () => {
  const OFFLINE = {
    shouldExist: false,
    shouldMount: false,
    location: TICKING_LOCATION.NONE,
  };

  // 离线：任意档位都不存在
  assert.deepEqual(
    tickingPlanOf({ state: TICKING_PLAYER_STATE.OFFLINE, wantsTicking: true }),
    OFFLINE,
  );
  // 在线存活 + 要 ticking：存在、合体、位置=假人
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_ALIVE,
      wantsTicking: true,
    }),
    {
      shouldExist: true,
      shouldMount: true,
      location: TICKING_LOCATION.PLAYER,
    },
  );
  // 在线存活 + 不要 ticking：不存在
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_ALIVE,
      wantsTicking: false,
    }),
    OFFLINE,
  );
  // 在线待重生 + 要：存在、**不解体不成立→必须解体**、位置=死亡点
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_DEAD,
      wantsTicking: true,
    }),
    {
      shouldExist: true,
      shouldMount: false,
      location: TICKING_LOCATION.DEATH_POINT,
    },
  );
  // 在线待重生 + 不要：不存在
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_DEAD,
      wantsTicking: false,
    }),
    OFFLINE,
  );
  // 在线实体缺失 + 要：存在、合体（位置由调用方在实体可用时读）
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_MISSING_ENTITY,
      wantsTicking: true,
    }),
    {
      shouldExist: true,
      shouldMount: true,
      location: TICKING_LOCATION.PLAYER,
    },
  );
  // 传送窗口：存在但解体
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_ALIVE,
      wantsTicking: true,
      inTeleportWindow: true,
    }),
    {
      shouldExist: true,
      shouldMount: false,
      location: TICKING_LOCATION.PLAYER,
    },
  );
});

test("真值表：未知状态按「不该存在」，缺输入不抛错", () => {
  assert.deepEqual(tickingPlanOf(undefined), {
    shouldExist: false,
    shouldMount: false,
    location: TICKING_LOCATION.NONE,
  });
  assert.deepEqual(tickingPlanOf({ state: "WHATEVER", wantsTicking: true }), {
    shouldExist: false,
    shouldMount: false,
    location: TICKING_LOCATION.NONE,
  });
  // 待重生不受传送窗口影响：窗口只在存活时才有意义
  assert.deepEqual(
    tickingPlanOf({
      state: TICKING_PLAYER_STATE.ONLINE_DEAD,
      wantsTicking: true,
      inTeleportWindow: true,
    }),
    {
      shouldExist: true,
      shouldMount: false,
      location: TICKING_LOCATION.DEATH_POINT,
    },
  );
});

test("传送门：三种方块都认，其余不认", () => {
  assert.deepEqual(
    [...PORTAL_BLOCK_IDS],
    ["minecraft:portal", "minecraft:end_portal", "minecraft:end_gateway"],
  );
  for (const id of PORTAL_BLOCK_IDS) assert.equal(isPortalBlock(id), true);
  assert.equal(isPortalBlock("minecraft:stone"), false);
  assert.equal(isPortalBlock(undefined), false);
});

test("AABB：残缺输入返回空数组", () => {
  assert.deepEqual(blocksInAabb(undefined), []);
  assert.deepEqual(blocksInAabb({}), []);
  assert.deepEqual(blocksInAabb({ center: { x: 0, y: 0, z: 0 } }), []);
});

test("AABB：站在门旁一格不得判相交（外扩网格法的错判）", () => {
  // 玩家碰撞箱宽 0.6、常规站在 x=10.5 附近：只覆盖 x=10
  const blocks = blocksInAabb({
    center: { x: 10.5, y: 64.9, z: 10.5 },
    extent: { x: 0.3, y: 0.9, z: 0.3 },
  });
  const xs = new Set(blocks.map((b) => b.x));
  assert.deepEqual(
    [...xs].sort((a, b) => a - b),
    [10],
    "横向只应覆盖所在方块列，不得外扩到 9/11",
  );
  assert.equal(
    blocks.some((b) => b.x === 9),
    false,
  );
  assert.equal(
    blocks.some((b) => b.x === 11),
    false,
  );
});

test("AABB：身高方向跨两层必须都算（只看 dy∈{0,1} 的错判）", () => {
  // 站在 y=64 的地面上：碰撞箱 [64, 65.8] 覆盖 y=64 与 y=65
  const blocks = blocksInAabb({
    center: { x: 0.5, y: 64.9, z: 0.5 },
    extent: { x: 0.3, y: 0.9, z: 0.3 },
  });
  const ys = [...new Set(blocks.map((b) => b.y))].sort((a, b) => a - b);
  assert.deepEqual(ys, [64, 65]);
});

test("AABB：上界恰好落在方块边界时不构成相交", () => {
  // [63, 64] 上界正好 64，不得计入 y=64
  const blocks = blocksInAabb({
    center: { x: 0.5, y: 63.5, z: 0.5 },
    extent: { x: 0.3, y: 0.5, z: 0.3 },
  });
  const ys = [...new Set(blocks.map((b) => b.y))];
  assert.deepEqual(ys, [63]);
});

test("孤儿判定：初始化未完成一律不判", () => {
  const tags = [TICKING_TAG, tickingTagOf(3, 4)];
  assert.deepEqual(
    orphanCheckOf({ tags, initialized: false, isOnline: () => false }),
    {
      orphan: false,
      reason: "初始化未完成，不判定",
      botId: 0,
    },
  );
});

test("孤儿判定：主人离线即孤儿，缺主人标签按孤儿，缺在线查询保守保留", () => {
  const online = [TICKING_TAG, tickingTagOf(3, 4)];
  assert.equal(
    orphanCheckOf({ tags: online, initialized: true, isOnline: () => true })
      .orphan,
    false,
  );
  assert.equal(
    orphanCheckOf({ tags: online, initialized: true, isOnline: () => false })
      .orphan,
    true,
  );
  assert.equal(
    orphanCheckOf({
      tags: [TICKING_TAG],
      initialized: true,
      isOnline: () => true,
    }).orphan,
    true,
  );
  assert.equal(
    orphanCheckOf({ tags: online, initialized: true }).orphan,
    false,
    "缺查询能力时保守保留",
  );
  assert.equal(
    orphanCheckOf({
      tags: ["mockplayer3:bot"],
      initialized: true,
      isOnline: () => false,
    }).orphan,
    false,
    "不是 ticking 的实体不参与孤儿判定",
  );
});

test("半径一致性：标签是唯一可恢复来源", () => {
  const tags = [TICKING_TAG, tickingTagOf(3, 4)];
  assert.equal(radiusConsistencyOf(tags, 4).consistent, true);
  const mismatch = radiusConsistencyOf(tags, 6);
  assert.equal(mismatch.consistent, false);
  assert.equal(mismatch.actualRadius, 4);
  assert.match(mismatch.reason, /半径不符/);
  assert.equal(radiusConsistencyOf(["mockplayer3:bot"], 4).consistent, false);
  assert.match(
    radiusConsistencyOf(tags, Number.NaN).reason,
    /不需要 ticking|非法/,
  );
});

test("收敛：优先保留「半径正确且已合体」，结果可预测", () => {
  const good = { id: "a", tags: [tickingTagOf(3, 4)], mounted: true };
  const goodNotMounted = {
    id: "b",
    tags: [tickingTagOf(3, 4)],
    mounted: false,
  };
  const wrongRadius = { id: "c", tags: [tickingTagOf(3, 6)], mounted: true };

  const decision = convergeTicking([wrongRadius, goodNotMounted, good], 4);
  assert.equal(decision.keep, "a");
  assert.deepEqual(decision.remove.sort(), ["b", "c"]);

  // 半径都对、都未合体时保留靠前的那只（稳定）
  assert.equal(
    convergeTicking([goodNotMounted, { ...good, id: "d", mounted: false }], 4)
      .keep,
    "b",
  );
  assert.deepEqual(convergeTicking([], 4), { keep: undefined, remove: [] });
  assert.deepEqual(convergeTicking([good], 4), { keep: "a", remove: [] });
});

test("状态映射：七态全覆盖，REGISTERED/DELETED 不得映射成在线", () => {
  assert.equal(
    toTickingPlayerState("SPAWNING"),
    TICKING_PLAYER_STATE.ONLINE_MISSING_ENTITY,
  );
  assert.equal(
    toTickingPlayerState("RESTORING"),
    TICKING_PLAYER_STATE.ONLINE_ALIVE,
    "恢复期实体已存在，不得当成缺失",
  );
  assert.equal(
    toTickingPlayerState("ACTIVE"),
    TICKING_PLAYER_STATE.ONLINE_ALIVE,
  );
  assert.equal(
    toTickingPlayerState("WORKING"),
    TICKING_PLAYER_STATE.ONLINE_ALIVE,
  );
  assert.equal(toTickingPlayerState("DYING"), TICKING_PLAYER_STATE.ONLINE_DEAD);
  assert.equal(toTickingPlayerState("OFFLINE"), TICKING_PLAYER_STATE.OFFLINE);
  assert.equal(
    toTickingPlayerState("REGISTERED"),
    TICKING_PLAYER_STATE.OFFLINE,
  );
  assert.equal(toTickingPlayerState("DELETED"), TICKING_PLAYER_STATE.OFFLINE);
  assert.equal(toTickingPlayerState(null), TICKING_PLAYER_STATE.OFFLINE);
});

test("标签体系互斥：ticking 永远不会被当成假人（交互入口据此排除）", () => {
  const tickingTags = [TICKING_TAG, tickingTagOf(5, 4)];
  assert.notEqual(BOT_MARKER_TAG, TICKING_TAG);
  assert.equal(
    tickingTags.includes(BOT_MARKER_TAG),
    false,
    "ticking 不带假人身份标签，交互入口不认它",
  );
  assert.equal(
    isTickingTags([BOT_MARKER_TAG]),
    false,
    "假人也不会被当成 ticking，收敛不误删",
  );
});
