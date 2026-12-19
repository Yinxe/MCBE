// ─── 记录模型 v3：三槽位与 v2→v3 迁移 ────────────────────────────
// 这一组盯的是「迁移会不会悄悄丢信息或编造信息」：坐标拆合、朝向剥离、死亡点留空、
// 小数不丢、入参不被修改，以及档位缺字段时回退 `none`。
import test from "node:test";
import assert from "node:assert/strict";

import { createRecord } from "../scripts/domain/Record";
import type { BotRecord } from "../scripts/domain/Record";
import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
  validateByVersion,
} from "../scripts/domain/RecordVersion";
import {
  addChunkLoad,
  migrateCoordinates,
  migrateRecord,
} from "../scripts/domain/RecordMigrate";
import { chunkLoadOf } from "../scripts/domain/ChunkLoad";

/** 真实 v2 形状的记录（家点 + 记录级维度 + 带朝向的重生点） */
function v2Record(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    [RECORD_VERSION_FIELD]: 2,
    botId: 9,
    name: "sim-矿工",
    ownerKey: "阿新",
    dimensionId: "minecraft:the_end",
    home: { position: { x: 10.5, y: 64.25, z: -20.125 }, yaw: 135, pitch: -30 },
    respawnPoint: {
      position: { x: -8.75, y: 70, z: 3.5 },
      yaw: 45,
      pitch: 10,
      dimensionId: "minecraft:nether",
    },
    workMode: "none",
    switches: { sneaking: false, autoRespawn: true, ownerDownOffline: false },
    tags: [],
    inventoryRef: { regionId: "mockplayer3:default:0:0" },
    experience: { level: 3, progress: 0.25, totalXp: 150 },
    effects: [],
    followTarget: null,
    workChestId: null,
    fixedFishingSpot: null,
    lockFishingSpot: false,
    raidVictories: 0,
    declaredOnline: false,
    resumeOnRestart: false,
    deathMark: false,
    createdAt: 1000,
    updatedAt: 2000,
    ...over,
  };
}

test("createRecord：当前版本为 v3，三槽位与朝向、档位齐全", () => {
  const { record } = createRecord({
    botId: 1,
    rawName: "矿工",
    ownerKey: null,
    position: { x: 1.5, y: 64, z: -2.5, dimensionId: "mockplayer3:test" },
    bodyYaw: 90,
    headPitch: -12,
    regionId: "mockplayer3:default:0:0",
    now: 1,
  });

  assert.equal(record.recordVersion, CURRENT_RECORD_VERSION);
  assert.equal(CURRENT_RECORD_VERSION, 3);
  assert.deepEqual(record.position, {
    x: 1.5,
    y: 64,
    z: -2.5,
    dimensionId: "mockplayer3:test",
  });
  assert.deepEqual(
    record.respawnPoint,
    record.position,
    "重生点以生成位置初始化",
  );
  assert.equal(record.deathPoint, undefined, "从未死亡，死亡点必须为空");
  assert.deepEqual(record.bodyRotation, { y: 90 });
  assert.deepEqual(record.headRotation, { x: -12, y: 90 });
  assert.equal(record.chunkLoad.mode, "none", "记录层默认不加载");
  assert.equal("home" in record, false, "家点概念退场");
  assert.equal("dimensionId" in record, false, "记录级维度退场");
});

test("createRecord：表单可指定档位，直接写入记录", () => {
  const { record } = createRecord({
    botId: 2,
    rawName: "农夫",
    ownerKey: null,
    position: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
    regionId: "r",
    now: 1,
    chunkLoadMode: "inherit57",
  });
  assert.deepEqual(record.chunkLoad, { mode: "inherit57" });
  assert.equal(chunkLoadOf(record), "inherit57");
});

test("migrateCoordinates：家点+维度 → 当前坐标，朝向剥离，重生点保留自身维度", () => {
  const migrated = migrateCoordinates(v2Record());

  assert.deepEqual(migrated.position, {
    x: 10.5,
    y: 64.25,
    z: -20.125,
    dimensionId: "minecraft:the_end",
  });
  assert.deepEqual(migrated.bodyRotation, { y: 135 });
  assert.deepEqual(migrated.headRotation, { x: -30, y: 135 });
  assert.deepEqual(
    migrated.respawnPoint,
    { x: -8.75, y: 70, z: 3.5, dimensionId: "minecraft:nether" },
    "重生点保留自己的维度，不被记录级维度覆盖",
  );
  assert.equal("home" in migrated, false);
  assert.equal("dimensionId" in migrated, false);
  assert.equal(
    "deathPoint" in migrated,
    false,
    "旧结构没有可信死亡位置，不得编造",
  );
});

test("migrateCoordinates：小数一分不丢", () => {
  const migrated = migrateCoordinates(v2Record());
  assert.equal((migrated.position as Record<string, number>).x, 10.5);
  assert.equal((migrated.position as Record<string, number>).y, 64.25);
  assert.equal((migrated.position as Record<string, number>).z, -20.125);
});

test("migrateCoordinates：不改输入对象", () => {
  const input = v2Record();
  const snapshot = JSON.parse(JSON.stringify(input));
  migrateCoordinates(input);
  assert.deepEqual(input, snapshot, "迁移必须是纯函数，原文要留给失败路径");
});

test("migrateCoordinates：重生点缺失或损坏时回落到当前坐标", () => {
  for (const bad of [
    null,
    undefined,
    "坏点",
    { position: { x: 1, y: 2, z: 3 } },
  ]) {
    const migrated = migrateCoordinates(v2Record({ respawnPoint: bad }));
    assert.deepEqual(
      migrated.respawnPoint,
      migrated.position,
      `坏重生点应回落：${JSON.stringify(bad)}`,
    );
  }
});

test("addChunkLoad：补 none 而不是 weak", () => {
  const withLoad = addChunkLoad({ botId: 1 });
  assert.deepEqual(withLoad.chunkLoad, { mode: "none" });
  assert.equal(addChunkLoad({ botId: 1 }).botId, 1, "其余字段原样保留");
});

test("v2 → v3：两级串联后记录通过 v3 校验", () => {
  const migrated = migrateRecord(v2Record());
  assert.equal(migrated.ok, true);
  assert.equal(migrated.from, 2);
  assert.equal(migrated.to, 3);

  const record = migrated.record!;
  assert.equal(record[RECORD_VERSION_FIELD], 3);
  const checked = validateByVersion(record, 3);
  assert.equal(checked.ok, true, `v3 校验失败：${checked.errors.join("；")}`);
  assert.equal(chunkLoadOf(record), "none");
});

test("v1 一路迁到 v3：档位 none、坐标来自家点、死亡点为空", () => {
  const v1: Record<string, unknown> = {
    botId: 12,
    name: "sim-老工人",
    ownerKey: null,
    dimensionId: "minecraft:overworld",
    home: { position: { x: 100, y: 63.5, z: -200 }, yaw: 45, pitch: -10 },
    workMode: "harvest",
    harvestKind: "wood",
    switches: { sneaking: true, autoRespawn: false },
    tags: [],
    inventoryRef: { regionId: "r" },
    createdAt: 1,
    updatedAt: 2,
  };

  const migrated = migrateRecord(v1);
  assert.equal(migrated.ok, true);
  const record = migrated.record as unknown as BotRecord;

  assert.equal(record.recordVersion, 3);
  assert.deepEqual(record.position, {
    x: 100,
    y: 63.5,
    z: -200,
    dimensionId: "minecraft:overworld",
  });
  assert.equal(
    record.workMode,
    "harvest_wood",
    "v1 的两级模式在 v1→v2 折进 workMode",
  );
  assert.equal(record.chunkLoad.mode, "none");
  assert.equal(record.deathPoint, undefined);
  assert.equal(validateByVersion(record, 3).ok, true);
});

test("v3 校验：缺 position / 缺 chunkLoad / 残留 home 都必须报错", () => {
  const good = migrateRecord(v2Record()).record!;

  for (const field of [
    "position",
    "chunkLoad",
    "bodyRotation",
    "headRotation",
    "respawnPoint",
  ]) {
    const broken = { ...good } as Record<string, unknown>;
    delete broken[field];
    const checked = validateByVersion(broken, 3);
    assert.equal(checked.ok, false, `${field} 缺失必须报错`);
    assert.ok(
      checked.errors.some((e) => e.includes(field)),
      `${field} 的错误串要点名`,
    );
  }

  const withHome = {
    ...good,
    home: { position: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0 },
  };
  const checked = validateByVersion(withHome, 3);
  assert.equal(checked.ok, false, "v3 不得残留 home");
  assert.ok(checked.errors.some((e) => e.includes("home")));
});

test("v2 字段表一字未改：仍接受家点、不要求三槽位", () => {
  const v2 = v2Record();
  assert.equal(
    validateByVersion(v2, 2).ok,
    true,
    "v2 记录必须仍按 v2 规则通过",
  );

  const withoutHome = { ...v2 };
  delete withoutHome.home;
  const checked = validateByVersion(withoutHome, 2);
  assert.equal(checked.ok, false, "v2 的必填字段没有被放宽");
  assert.ok(checked.errors.some((e) => e.includes("home")));

  const v3Shape = {
    ...v2,
    position: { x: 0, y: 0, z: 0, dimensionId: "minecraft:overworld" },
  };
  delete (v3Shape as Record<string, unknown>).home;
  assert.equal(
    validateByVersion(v3Shape, 2).ok,
    false,
    "v2 表不接受只有 position 的记录",
  );
});

test("v2 缺家点：迁移必须失败并保留原文，不得编造 (0,0,0) 坐标", () => {
  const v2 = v2Record();
  delete (v2 as Record<string, unknown>).home;

  const migrated = migrateRecord(v2);
  assert.equal(migrated.ok, false, "缺家点是结构残缺，不能靠兜底坐标放行");
  assert.match(migrated.reason, /迁移时抛错/);
  assert.match(migrated.reason, /坐标缺失/);
  assert.equal(migrated.record, undefined, "失败不得返回半成品记录");
});
