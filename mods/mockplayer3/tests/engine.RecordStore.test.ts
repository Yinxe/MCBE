// ─── 记录存储的版本迁移流水线：DP 替身世界（engine 层集成单测） ─────────
// 只把 `world` 的动态属性面换成内存 Map，RecordStore/SaveGate 的真实代码全跑：
// 备份原文 → 逐级迁移 → 按当前版本校验 → 经 SaveGate 回写 → 失败/过新不改写。
import "./stubs/MinecraftRuntime"; // 必须首行：@minecraft/* 只发 d.ts

import test from "node:test";
import assert from "node:assert/strict";

import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
} from "../scripts/domain/RecordVersion";
import {
  recordBackupKey,
  parseBackupKey,
} from "../scripts/domain/RecordBackup";

/** DP 替身世界：键 → 值（字符串为 JSON 原文） */
const dp = new Map<string, unknown>();
/** 指定键写入时抛错（模拟引擎写失败/超限） */
const failingWrites = new Set<string>();

const fakeWorld = {
  getDynamicProperty: (key: string): unknown => dp.get(key),
  setDynamicProperty: (key: string, value: unknown): void => {
    if (failingWrites.has(key)) throw new Error(`替身：写入 ${key} 失败`);
    if (value === undefined) dp.delete(key);
    else dp.set(key, value);
  },
  getDynamicPropertyIds: (): string[] => [...dp.keys()],
};

// 在 RecordStore 被 require 之前把桩导出换成替身世界
const moduleCache = (
  require as unknown as { cache: Record<string, { exports: unknown }> }
).cache;
moduleCache["@minecraft/server"] = { exports: { world: fakeWorld } };

const { RecordStore } =
  require("../scripts/engine/RecordStore") as typeof import("../scripts/engine/RecordStore");
const { SaveGate } =
  require("../scripts/engine/SaveGate") as typeof import("../scripts/engine/SaveGate");

/** 引入版本号之前的历史记录：缺 recordVersion，带 sanitize 时代要修补的毛病。 */
function legacyRecord(
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    botId: 5,
    name: "sim-矿工",
    ownerKey: "阿新",
    dimensionId: "minecraft:overworld",
    home: { position: { x: 10, y: 64, z: -20 }, yaw: 90, pitch: -10 },
    workMode: "harvest",
    harvestKind: "wood",
    switches: { sneaking: false, autoRespawn: true },
    tags: [],
    inventoryRef: { regionId: "mockplayer3:default:0:0" },
    createdAt: 1000,
    updatedAt: 2000,
    ...over,
  };
}

function reset(): void {
  dp.clear();
  failingWrites.clear();
}

function backupKeys(): string[] {
  return [...dp.keys()].filter((key) => parseBackupKey(key) !== undefined);
}

test("低版本记录：备份原文 → 迁移 → 标记待回写，读盘本身不改键", () => {
  reset();
  const original = JSON.stringify(legacyRecord());
  dp.set("mp:bot:5", original);

  const result = new RecordStore().loadAll();

  assert.deepEqual(result.report.migrated, [{ botId: 5, from: 1 }]);
  assert.deepEqual(result.needsWriteBack, [5]);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]!.recordVersion, CURRENT_RECORD_VERSION);
  assert.equal(
    result.records[0]!.workMode,
    "harvest_wood",
    "旧两级模式在迁移里折进 workMode",
  );
  assert.equal(
    dp.get(recordBackupKey(5, 1)),
    original,
    "备份是迁移前原文，逐字一致",
  );
  assert.equal(dp.get("mp:bot:5"), original, "读盘不回写（回写归 SaveGate）");
});

test("迁移失败：原文保留、不入 records、计入 failed 并给出原因", () => {
  reset();
  const broken = legacyRecord({ botId: 6 });
  // 用「迁移修不好」的损坏：名字类型错。删 home 反而会被 v2→v3 的坐标兜底接住
  broken.name = 123;
  const original = JSON.stringify(broken);
  dp.set("mp:bot:6", original);

  const result = new RecordStore().loadAll();

  assert.equal(result.records.length, 0);
  assert.equal(result.report.failed.length, 1);
  assert.equal(result.report.failed[0]!.botId, 6);
  assert.match(result.report.failed[0]!.reason, /迁移后校验失败/);
  assert.equal(dp.get("mp:bot:6"), original, "失败不动原键");
});

test("过新版本：跳过加载且一字不改（降级场景）", () => {
  reset();
  const tooNew = JSON.stringify({
    ...legacyRecord({ botId: 8 }),
    [RECORD_VERSION_FIELD]: CURRENT_RECORD_VERSION + 1,
  });
  dp.set("mp:bot:8", tooNew);

  const result = new RecordStore().loadAll();

  assert.equal(result.records.length, 0);
  assert.deepEqual(result.report.tooNew, [
    { botId: 8, version: CURRENT_RECORD_VERSION + 1 },
  ]);
  assert.equal(dp.get("mp:bot:8"), tooNew, "过新记录不得被删除或改写");
});

test("坏 JSON 与非法版本号：跳过并保留原文", () => {
  reset();
  dp.set("mp:bot:9", "{ 不是 JSON");

  const result = new RecordStore().loadAll();

  assert.equal(result.records.length, 0);
  assert.match(result.report.failed[0]!.reason, /解析失败/);
  assert.equal(dp.get("mp:bot:9"), "{ 不是 JSON");
});

test("SaveGate.loadAllForBoot 回写一次；再次加载幂等不产生新备份", () => {
  reset();
  dp.set("mp:bot:5", JSON.stringify(legacyRecord()));

  const gate = new SaveGate(new RecordStore());
  const first = gate.loadAllForBoot();

  assert.equal(first.report.migrated.length, 1);
  assert.equal(first.records.length, 1);
  const stored = JSON.parse(dp.get("mp:bot:5") as string) as Record<
    string,
    unknown
  >;
  assert.equal(
    stored[RECORD_VERSION_FIELD],
    CURRENT_RECORD_VERSION,
    "回写后盘上已是当前结构",
  );
  const backupsAfterFirst = backupKeys();
  assert.equal(backupsAfterFirst.length, 1);

  const second = gate.loadAllForBoot();
  assert.equal(second.report.migrated.length, 0, "第二次不再迁移");
  assert.deepEqual(backupKeys(), backupsAfterFirst, "不再产生新备份");
});

test("回写失败：本轮不加载该记录，并计入 failed", () => {
  reset();
  dp.set("mp:bot:5", JSON.stringify(legacyRecord()));

  const gate = new SaveGate(new RecordStore());
  failingWrites.add("mp:bot:5");
  const boot = gate.loadAllForBoot();

  assert.equal(
    boot.records.length,
    0,
    "回写失败的记录不得带着未落盘结构进运行时",
  );
  assert.equal(boot.report.failed.length, 1);
  assert.match(boot.report.failed[0]!.reason, /回写失败/);
});

test("备份上限：写入新备份后只保留来源版本号最大的两代", () => {
  reset();
  // 预置三份历史备份（含一份来自更高来源版本的假想备份）
  dp.set(recordBackupKey(5, 1), "v1 原文");
  dp.set(recordBackupKey(5, 2), "v2 原文");
  dp.set(recordBackupKey(5, 3), "v3 原文");
  dp.set("mp:bot:5", JSON.stringify(legacyRecord()));

  new RecordStore().loadAll();

  const kept = backupKeys().sort();
  assert.deepEqual(
    kept,
    [recordBackupKey(5, 2), recordBackupKey(5, 3)].sort(),
    "最早的 v1 被裁掉",
  );
});

test("删除假人：记录键与其全部备份一并清理", () => {
  reset();
  dp.set("mp:bot:5", JSON.stringify(legacyRecord()));
  new RecordStore().loadAll();
  assert.equal(backupKeys().length, 1);

  const store = new RecordStore();
  store.deleteRecord(5);

  assert.equal(dp.has("mp:bot:5"), false);
  assert.deepEqual(backupKeys(), [], "备份不得残留");
});

test("单条只读路径：loadRecord 返回当前结构，但不回写", () => {
  reset();
  const original = JSON.stringify(legacyRecord());
  dp.set("mp:bot:5", original);

  const record = new RecordStore().loadRecord(5);

  assert.ok(record);
  assert.equal(record!.recordVersion, CURRENT_RECORD_VERSION);
  assert.equal(dp.get("mp:bot:5"), original, "只读路径不回写");
});

test("当前结构记录：不产生备份、不进迁移清单", () => {
  reset();
  const store = new RecordStore();
  const { createRecord } =
    require("../scripts/domain/Record") as typeof import("../scripts/domain/Record");
  const { record } = createRecord({
    botId: 4,
    rawName: "甲",
    ownerKey: null,
    position: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
    regionId: "mockplayer3:default:0:0",
    now: 1,
  });
  dp.set("mp:bot:4", JSON.stringify(record));

  const result = store.loadAll();

  assert.equal(result.records.length, 1);
  assert.equal(result.report.migrated.length, 0);
  assert.deepEqual(result.needsWriteBack, []);
  assert.deepEqual(backupKeys(), []);
});

test("档位跨重载保持：写入 ticking-6 后重新读盘仍是 ticking-6", () => {
  reset();
  const botId = 11;
  const { createRecord } =
    require("../scripts/domain/Record") as typeof import("../scripts/domain/Record");
  const { record } = createRecord({
    botId,
    rawName: "重载档位",
    ownerKey: null,
    position: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
    regionId: "mockplayer3:default:0:0",
    now: 1,
    chunkLoadMode: "ticking-6",
  });
  dp.set(`mp:bot:${botId}`, JSON.stringify(record));

  // 完全换一个 store 实例读盘：模拟脚本重载/世界重启
  const loaded = new RecordStore().loadAll();
  assert.equal(loaded.report.failed.length, 0, "档位为合法取值时不应读盘失败");
  assert.equal(loaded.records.length, 1);
  assert.deepEqual(
    loaded.records[0]!.chunkLoad,
    { mode: "ticking-6" },
    "档位必须原样读回，不得回退默认",
  );
  assert.equal(
    loaded.needsWriteBack.includes(botId),
    false,
    "当前版本记录无需回写",
  );
});

test("档位缺字段：v3 把它定为必填，读盘按字段非法跳过并保留原文", () => {
  reset();
  const botId = 12;
  const { createRecord } =
    require("../scripts/domain/Record") as typeof import("../scripts/domain/Record");
  const { record } = createRecord({
    botId,
    rawName: "缺档位",
    ownerKey: null,
    position: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
    regionId: "r",
    now: 1,
    chunkLoadMode: "weak",
  });

  const withoutTier = JSON.parse(JSON.stringify(record)) as Record<
    string,
    unknown
  >;
  delete withoutTier.chunkLoad;
  const original = JSON.stringify(withoutTier);
  dp.set(`mp:bot:${botId}`, original);

  const loaded = new RecordStore().loadAll();
  assert.equal(loaded.records.length, 0, "缺必填字段不得进注册表");
  assert.equal(loaded.report.failed.length, 1);
  assert.match(loaded.report.failed[0]!.reason, /chunkLoad/);
  assert.equal(dp.get(`mp:bot:${botId}`), original, "失败不得改原文");
});
