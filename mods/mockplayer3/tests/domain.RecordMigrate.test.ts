// ─── 记录结构迁移链：逐级升级 / 修补转正 / 不改入参 / 缺步骤失败（纯逻辑单测） ──
import test from "node:test";
import assert from "node:assert/strict";

import { createRecord } from "../scripts/domain/Record";
import type { BotRecord } from "../scripts/domain/Record";
import { normalizeStoredWorkMode } from "../scripts/domain/Catalog";
import {
  MIGRATION_STEPS,
  migrateRecord,
  migrateRecordWithSteps,
} from "../scripts/domain/RecordMigrate";
import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
  validateByVersion,
} from "../scripts/domain/RecordVersion";

/** 引入版本号之前的历史记录：缺 recordVersion，且带着 sanitize 时代要就地修补的毛病。 */
function v1Fixture(
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    botId: 11,
    name: "sim-矿工",
    ownerKey: "阿新",
    dimensionId: "minecraft:overworld",
    home: { position: { x: 100, y: 64, z: -200 }, yaw: 45, pitch: -10 },
    workMode: "harvest",
    harvestKind: "wood",
    switches: { sneaking: true, autoRespawn: false },
    tags: ["mockplayer3:bot"],
    inventoryRef: { regionId: "mockplayer3:default:0:0" },
    createdAt: 1000,
    updatedAt: 2000,
    ...over,
  };
}

test("v1 → v2：旧两级模式折进 workMode 并摘除 harvestKind", () => {
  const migrated = migrateRecord(v1Fixture());
  assert.equal(migrated.ok, true);
  assert.equal(migrated.from, 1);
  assert.equal(migrated.to, CURRENT_RECORD_VERSION);

  const record = migrated.record!;
  assert.equal(
    record.workMode,
    "harvest_wood",
    "旧两级模式 harvest + wood 折成 harvest_wood",
  );
  assert.equal("harvestKind" in record, false, "残留键不得进入 v2");
  assert.equal(record[RECORD_VERSION_FIELD], CURRENT_RECORD_VERSION);
});

test("v1 → v2：workMode 复用目录归一规则，不另写一份", () => {
  for (const [mode, kind] of [
    ["harvest", "wood"],
    ["harvest", undefined],
    ["harvest", "未知对象"],
    ["mine", "wood"],
    ["定点挖掘", undefined],
  ] as const) {
    const migrated = migrateRecord(
      v1Fixture({ workMode: mode, harvestKind: kind }),
    );
    assert.equal(migrated.ok, true);
    assert.equal(
      migrated.record!.workMode,
      normalizeStoredWorkMode(mode, kind),
      `${mode} + ${String(kind)} 应与 normalizeStoredWorkMode 同结果`,
    );
  }
});

test("v1 → v2：目录外 workMode 归零（沿用目录归一规则）", () => {
  for (const bad of ["定点挖掘", "harvest_未知对象", "", 42]) {
    const migrated = migrateRecord(
      v1Fixture({ workMode: bad, harvestKind: undefined }),
    );
    assert.equal(migrated.ok, true);
    assert.equal(
      migrated.record!.workMode,
      "none",
      `${String(bad)} 应归为 none`,
    );
  }
});

test("v1 → v2：脏字段按旧语义补齐（胜场/工作箱/开关/经验/效果）", () => {
  const migrated = migrateRecord(
    v1Fixture({
      raidVictories: -1,
      workChestId: "",
      switches: undefined,
      experience: "坏",
      effects: null,
    }),
  );
  assert.equal(migrated.ok, true);
  const record = migrated.record!;

  assert.equal(record.raidVictories, 0, "非负整数以外归零");
  assert.equal(record.workChestId, null, "空串按未绑定");
  assert.deepEqual(record.switches, {
    sneaking: false,
    autoRespawn: false,
    ownerDownOffline: false,
  });
  assert.deepEqual(record.experience, { level: 0, progress: 0, totalXp: 0 });
  assert.deepEqual(record.effects, []);
  assert.equal(record.lockFishingSpot, false);
  assert.equal(record.declaredOnline, false);
  assert.equal(record.resumeOnRestart, false);
  assert.equal(record.deathMark, false);
});

test("v1 → v2：迁移结果必须通过 v2 精确校验", () => {
  const migrated = migrateRecord(
    v1Fixture({ workChestId: "wc-1", raidVictories: 3, declaredOnline: true }),
  );
  assert.equal(migrated.ok, true);
  const checked = validateByVersion(migrated.record, CURRENT_RECORD_VERSION);
  assert.deepEqual(checked.errors, []);
});

test("v1 → v3：坏重生点回落到当前坐标（v3 的重生点是非空点，不是 null）", () => {
  for (const bad of [
    "坏点",
    { position: { x: 1, y: 2, z: 3 } },
    { position: { x: 1, y: 2, z: 3 }, yaw: 0, pitch: 0 },
  ]) {
    const migrated = migrateRecord(v1Fixture({ respawnPoint: bad }));
    assert.equal(
      migrated.ok,
      true,
      `${JSON.stringify(bad)} 不应让整条记录失败`,
    );
    assert.deepEqual(
      migrated.record!.respawnPoint,
      migrated.record!.position,
      "坏重生点不得变成 null（v3 要求非空点），回落当前坐标",
    );
    assert.equal(
      validateByVersion(migrated.record, CURRENT_RECORD_VERSION).ok,
      true,
    );
  }

  const good = {
    position: { x: 1, y: 2, z: 3 },
    yaw: 0,
    pitch: 0,
    dimensionId: "minecraft:overworld",
  };
  const migrated = migrateRecord(v1Fixture({ respawnPoint: good }));
  assert.deepEqual(
    migrated.record!.respawnPoint,
    { x: 1, y: 2, z: 3, dimensionId: "minecraft:overworld" },
    "合法重生点保留位置与自身维度；其自带朝向在新结构里无处安放",
  );
});

test("迁移是纯函数：不修改传入对象", () => {
  const source = v1Fixture();
  const before = JSON.parse(JSON.stringify(source)) as Record<string, unknown>;

  const migrated = migrateRecord(source);
  assert.equal(migrated.ok, true);

  assert.deepEqual(source, before, "入参一字不改");
  assert.notEqual(migrated.record, source, "返回独立对象");
});

test("已是当前版本：原样返回副本，不再迁移", () => {
  const { record } = createRecord({
    botId: 3,
    rawName: "甲",
    ownerKey: null,
    position: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
    regionId: "mockplayer3:default:0:0",
    now: 1,
  });
  const migrated = migrateRecord(record as unknown as Record<string, unknown>);
  assert.equal(migrated.ok, true);
  assert.equal(migrated.from, CURRENT_RECORD_VERSION);
  assert.equal(migrated.to, CURRENT_RECORD_VERSION);
  assert.notEqual(migrated.record, record, "返回副本，不与内存记录共享引用");
});

test("缺步骤：判定迁移失败并指出缺失的版本对", () => {
  const migrated = migrateRecordWithSteps(
    v1Fixture(),
    {},
    CURRENT_RECORD_VERSION,
  );
  assert.equal(migrated.ok, false);
  assert.equal(migrated.record, undefined);
  assert.match(migrated.reason, /缺少从版本 1 到 2 的迁移函数/);
});

test("迁移函数抛错：失败并保留原因（调用方据此保留原文）", () => {
  const boom = (): Record<string, unknown> => {
    throw new Error("构造的失败");
  };
  const migrated = migrateRecordWithSteps(
    v1Fixture(),
    { 1: boom },
    CURRENT_RECORD_VERSION,
  );
  assert.equal(migrated.ok, false);
  assert.match(migrated.reason, /从版本 1 迁移时抛错：构造的失败/);
});

test("迁移表覆盖 1..当前版本-1 的每个相邻版本对", () => {
  for (let version = 1; version < CURRENT_RECORD_VERSION; version += 1) {
    assert.equal(
      typeof MIGRATION_STEPS[version],
      "function",
      `缺 v${version} → v${version + 1} 的迁移`,
    );
  }
});

test("非法输入：版本判定失败时不产出记录", () => {
  const migrated = migrateRecord({ [RECORD_VERSION_FIELD]: "坏" });
  assert.equal(migrated.ok, false);
  assert.equal(migrated.record, undefined);
});

/** 供后续版本追加时复用：迁移后的记录应满足 BotRecord 的关键字段。 */
test("迁移产物保留身份与家点字段", () => {
  const migrated = migrateRecord(v1Fixture());
  const record = migrated.record as unknown as BotRecord;
  assert.equal(record.botId, 11);
  assert.equal(record.name, "sim-矿工");
  assert.deepEqual(record.position, {
    x: 100,
    y: 64,
    z: -200,
    dimensionId: "minecraft:overworld",
  });
  assert.deepEqual(record.bodyRotation, { y: 45 });
  assert.deepEqual(record.headRotation, { x: -10, y: 45 });
  assert.equal(
    record.deathPoint,
    undefined,
    "v1 从未记录死亡位置，迁移不得编造",
  );
});
