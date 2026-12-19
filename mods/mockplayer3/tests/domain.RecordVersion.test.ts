// ─── 记录结构版本：版本判定 / 按版本校验（纯逻辑单测） ─────────────────
import test from "node:test";
import assert from "node:assert/strict";

import { createRecord } from "../scripts/domain/Record";
import type { BotRecord } from "../scripts/domain/Record";
import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
  detectVersion,
  needsMigration,
  validateByVersion,
} from "../scripts/domain/RecordVersion";

/** 当前结构记录夹具（createRecord 产物，必然是合法 v3）。 */
function currentRecord(): BotRecord {
  const { record } = createRecord({
    botId: 7,
    rawName: "矿工",
    ownerKey: "阿新",
    position: { x: 10, y: 64, z: -20, dimensionId: "minecraft:overworld" },
    bodyYaw: 90,
    headPitch: -10,
    regionId: "mockplayer3:default:0:0",
    now: 1000,
  });
  return record;
}

/**
 * v1 记录夹具：**真实的旧形状**（家点 + 记录级维度），不是当前形状删几个字段。
 *
 * 用当前形状删字段会让 v1 校验面对 position/chunkLoad 这类 v1 时代不存在的字段，
 * 测出来的「v1 容忍度」是假的。
 */
function legacyRecord(): Record<string, unknown> {
  const record: Record<string, unknown> = {
    botId: 7,
    name: "sim-矿工",
    ownerKey: "阿新",
    dimensionId: "minecraft:overworld",
    home: { position: { x: 10, y: 64, z: -20 }, yaw: 90, pitch: -10 },
    respawnPoint: null,
    workMode: "none",
    switches: { sneaking: false, autoRespawn: false },
    tags: [],
    inventoryRef: { regionId: "mockplayer3:default:0:0" },
    experience: { level: 0, progress: 0, totalXp: 0 },
    effects: [],
    createdAt: 1000,
    updatedAt: 2000,
  };
  delete record.declaredOnline;
  delete record.resumeOnRestart;
  delete record.deathMark;
  delete record.lockFishingSpot;
  delete record.raidVictories;
  delete record.workChestId;
  delete record.fixedFishingSpot;
  delete record.followTarget;
  return record;
}

// ─── detectVersion ──

test("detectVersion：缺版本字段 = v1（引入版本号之前的历史记录）", () => {
  const detected = detectVersion(legacyRecord());
  assert.deepEqual(
    { ok: detected.ok, version: detected.version, tooNew: detected.tooNew },
    {
      ok: true,
      version: 1,
      tooNew: false,
    },
  );
});

test("detectVersion：当前版本按原值返回", () => {
  const detected = detectVersion(currentRecord());
  assert.equal(detected.ok, true);
  assert.equal(detected.version, CURRENT_RECORD_VERSION);
  assert.equal(detected.tooNew, false);
});

test("detectVersion：非正整数版本判非法", () => {
  for (const bad of ["2", 0, -1, 1.5, null]) {
    const record = { ...currentRecord(), [RECORD_VERSION_FIELD]: bad };
    const detected = detectVersion(record);
    assert.equal(detected.ok, false, `${String(bad)} 应判非法`);
    assert.equal(detected.tooNew, false);
  }
});

test("detectVersion：高于当前版本判过新（降级场景），不删不改", () => {
  const detected = detectVersion({
    ...currentRecord(),
    [RECORD_VERSION_FIELD]: CURRENT_RECORD_VERSION + 1,
  });
  assert.equal(detected.ok, false);
  assert.equal(detected.tooNew, true);
  assert.match(detected.reason, /高于当前支持/);
});

test("detectVersion：非对象值直接判非法", () => {
  for (const bad of [null, undefined, 42, "x", []]) {
    assert.equal(detectVersion(bad).ok, false);
  }
});

// ─── needsMigration ──

test("needsMigration：历史记录与低版本为真，当前/过新/非法为假", () => {
  assert.equal(needsMigration(legacyRecord()), true, "缺版本字段");
  assert.equal(
    needsMigration({ ...currentRecord(), [RECORD_VERSION_FIELD]: 1 }),
    true,
    "显式 v1",
  );
  assert.equal(needsMigration(currentRecord()), false, "当前版本");
  assert.equal(
    needsMigration({ ...currentRecord(), [RECORD_VERSION_FIELD]: 99 }),
    false,
    "过新由调用方先判错",
  );
  assert.equal(
    needsMigration({ [RECORD_VERSION_FIELD]: "坏" }),
    false,
    "非法版本由调用方先判错",
  );
});

// ─── validateByVersion ──

test("validateByVersion：当前结构记录通过 v2 校验", () => {
  const checked = validateByVersion(currentRecord(), CURRENT_RECORD_VERSION);
  assert.deepEqual(checked.errors, []);
  assert.equal(checked.ok, true);
});

test("validateByVersion：v1 允许缺失后加字段，但仍要求核心字段", () => {
  const legacy = legacyRecord();
  assert.equal(validateByVersion(legacy, 1).ok, true);

  const noHome = { ...legacy };
  delete noHome.home;
  const checked = validateByVersion(noHome, 1);
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.some((error) => error.includes("home")));
});

test("validateByVersion：v1 必须放行迁移负责修复的脏值（否则迁移走不到那批记录）", () => {
  // 夹具里塞满 v1 时代会被 sanitize() 就地修补的毛病：只要结构字段还在，
  // v1 表就必须判它合法，否则 v1 → v2 迁移永远没有机会跑
  const dirty: Record<string, unknown> = {
    ...legacyRecord(),
    workMode: "harvest",
    harvestKind: "wood",
    raidVictories: -1,
    workChestId: "",
    switches: { sneaking: "坏", autoRespawn: null },
    experience: "坏",
    effects: [{ id: 1 }],
    ownerKey: "",
    lockFishingSpot: "坏",
  };
  const checked = validateByVersion(dirty, 1);
  assert.deepEqual(checked.errors, []);

  // 结构字段仍然要拦：身份、家点、标签缺了就不是 v1 记录
  const noHome = { ...dirty };
  delete noHome.home;
  assert.equal(validateByVersion(noHome, 1).ok, false);
});

test("validateByVersion：v2 四个不变量各自生效", () => {
  // harvestKind 已被折进 workMode，v2 里不得残留
  const withHarvestKind = { ...currentRecord(), harvestKind: "mine" };
  const harvestChecked = validateByVersion(withHarvestKind, 2);
  assert.equal(harvestChecked.ok, false);
  assert.ok(
    harvestChecked.errors.some((error) => error.includes("harvestKind")),
  );

  // workMode 必须是目录内 id
  const unknownMode = { ...currentRecord(), workMode: "定点挖掘" };
  assert.equal(validateByVersion(unknownMode, 2).ok, false);

  // raidVictories 非负整数
  const badRaids = { ...currentRecord(), raidVictories: -1 };
  assert.equal(validateByVersion(badRaids, 2).ok, false);

  // workChestId 必须是非空字符串或 null
  const badChest = { ...currentRecord(), workChestId: "" };
  assert.equal(validateByVersion(badChest, 2).ok, false);
});

test("validateByVersion：未知版本号直接判错", () => {
  const checked = validateByVersion(currentRecord(), 999);
  assert.equal(checked.ok, false);
  assert.match(checked.errors[0]!, /未知记录版本/);
});
