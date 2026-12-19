// ─── 实机用例：记录结构版本迁移（DP 真读写，跑在游戏进程里） ──────────
// 与 `tests/engine.RecordStore.test.ts` 的分工：那边用 DP 替身验判定链，这边读写
// 真实世界的动态属性，验证「引擎真的把字符串存下来了」「备份键真的在盘上」。
//
// 测试记录用保留 id 段（9_000_000+），开跑前先确认该键不存在——避免误删真实假人。

import { world } from "@minecraft/server";
import type { BotRecord } from "../../domain/Record";
import { createRecord } from "../../domain/Record";
import { recordBackupKey } from "../../domain/RecordBackup";
import {
  CURRENT_RECORD_VERSION,
  RECORD_VERSION_FIELD,
} from "../../domain/RecordVersion";
import { readRaw, writeRaw } from "../../engine/Dp";
import { services } from "../../Composition";
import type { TestCase, TestContext } from "../kit";

/** 测试记录占用的 botId 段起点（远高于真实 id，靠前缀区分）。 */
const RESERVED_ID_BASE = 9_000_000;

/** 各用例独占的测试 id。 */
const IDS = {
  upgrade: RESERVED_ID_BASE + 1,
  idempotent: RESERVED_ID_BASE + 2,
  tooNew: RESERVED_ID_BASE + 3,
  corrupt: RESERVED_ID_BASE + 4,
  badJson: RESERVED_ID_BASE + 5,
  deleteCleans: RESERVED_ID_BASE + 6,
  current: RESERVED_ID_BASE + 7,
} as const;

function recordKey(botId: number): string {
  return `mp:bot:${botId}`;
}

/** 占位守卫：测试 id 上已有记录时拒绝开跑，绝不覆盖真实数据。 */
function assertSlotFree(t: TestContext, botId: number): void {
  const existing = readRaw(recordKey(botId));
  t.expect.toBe(
    existing,
    undefined,
    `测试 id ${botId} 已被真实记录占用，拒绝覆盖（换 id 或先清掉）`,
  );
}

/** 当前结构的合法记录（经 createRecord，字段齐全）。 */
function currentRecord(botId: number): BotRecord {
  const { record } = createRecord({
    botId,
    rawName: `实机${botId}`,
    ownerKey: null,
    position: { x: 0, y: 64, z: 0, dimensionId: "minecraft:overworld" },
    regionId: "mockplayer3:default:0:0",
    now: 1_700_000_000_000,
  });
  return record;
}

/**
 * 引入版本号之前的历史记录夹具。
 *
 * 带着 v1 时代 `sanitize()` 要就地修补的全部毛病：旧两级模式 `harvest` + `harvestKind`、
 * 非法胜场、空串工作箱、缺 `ownerDownOffline`、缺后加的在线声明字段。
 */
function legacyRecord(botId: number): Record<string, unknown> {
  const record = currentRecord(botId) as unknown as Record<string, unknown>;
  delete record[RECORD_VERSION_FIELD];
  delete record.declaredOnline;
  delete record.resumeOnRestart;
  delete record.deathMark;
  delete record.lockFishingSpot;
  const switches = record.switches as Record<string, unknown>;
  delete switches.ownerDownOffline;
  record.workMode = "harvest";
  record.harvestKind = "wood";
  record.raidVictories = -1;
  record.workChestId = "";
  return record;
}

/** 登记清理：删记录键与其备份（键不存在时也安全）。 */
function cleanupRecord(t: TestContext, botId: number): void {
  t.cleanup(() => services.saveGate.deleteRecord(botId));
}

export const RECORD_MIGRATION_CASES: readonly TestCase[] = [
  {
    id: "migrate:v1-upgrade",
    desc: "v1 记录：备份原文 → 迁移到当前结构 → 经 SaveGate 回写，旧修补全部转正",
    run: (t) => {
      const botId = IDS.upgrade;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      const original = JSON.stringify(legacyRecord(botId));
      writeRaw(recordKey(botId), original);

      const loaded = services.recordStore.loadAll();
      t.expect.toBeTrue(
        loaded.report.migrated.some(
          (entry) => entry.botId === botId && entry.from === 1,
        ),
        "v1 记录应出现在迁入清单里",
      );
      t.expect.toBeTrue(
        loaded.needsWriteBack.includes(botId),
        "迁入记录应标记待回写",
      );

      const record = t.expect.defined(
        loaded.records.find((entry) => entry.botId === botId),
        "迁移后的记录应进入读盘结果",
      );
      t.expect.toBe(
        record.recordVersion,
        CURRENT_RECORD_VERSION,
        "迁移后版本应为当前结构",
      );
      t.expect.toBe(
        record.workMode,
        "harvest_wood",
        "旧两级模式应折进 workMode",
      );
      t.expect.toBe(record.raidVictories, 0, "非法胜场应归零");
      t.expect.toBe(record.workChestId, null, "空串工作箱应归一为 null");
      t.expect.toBe(
        (record.switches as unknown as Record<string, unknown>)
          .ownerDownOffline,
        false,
        "缺省的记录级联动开关应补 false",
      );
      t.expect.toBe(
        readRaw(recordBackupKey(botId, 1)),
        original,
        "备份必须是迁移前原文，逐字一致",
      );
      t.expect.toBe(
        readRaw(recordKey(botId)),
        original,
        "读盘本身不得回写记录键",
      );

      const boot = services.saveGate.loadAllForBoot();
      t.expect.toBeTrue(
        boot.records.some((entry) => entry.botId === botId),
        "回写成功的记录应进入启动结果",
      );

      const stored = t.expect.defined(
        readRaw(recordKey(botId)),
        "回写后记录键应仍在盘上",
      );
      const parsed = JSON.parse(stored) as Record<string, unknown>;
      t.expect.toBe(
        parsed[RECORD_VERSION_FIELD],
        CURRENT_RECORD_VERSION,
        "回写后盘上应为当前结构",
      );
      t.expect.toBe(
        parsed.workMode,
        "harvest_wood",
        "回写内容应带上迁移后的工作模式",
      );
    },
  },

  {
    id: "migrate:idempotent",
    desc: "重复启动加载：第二次不再迁移，也不新增备份",
    run: (t) => {
      const botId = IDS.idempotent;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      writeRaw(recordKey(botId), JSON.stringify(legacyRecord(botId)));

      services.saveGate.loadAllForBoot();
      const backupsAfterFirst = services.recordStore.backupKeys(botId);
      t.expect.toBeTrue(backupsAfterFirst.length > 0, "首次加载应写出一份备份");

      const second = services.saveGate.loadAllForBoot();
      t.expect.toBe(
        second.report.migrated.filter((entry) => entry.botId === botId).length,
        0,
        "第二次加载不应再迁移",
      );
      t.expect.toBe(
        services.recordStore.backupKeys(botId).length,
        backupsAfterFirst.length,
        "第二次加载不应新增备份",
      );
      t.expect.toBeTrue(
        second.records.some((entry) => entry.botId === botId),
        "当前结构记录应照常加载",
      );
    },
  },

  {
    id: "migrate:too-new",
    desc: "过新版本记录：跳过、不进结果、原键一字不改（降级保护）",
    run: (t) => {
      const botId = IDS.tooNew;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      const tooNew = {
        ...currentRecord(botId),
        [RECORD_VERSION_FIELD]: CURRENT_RECORD_VERSION + 1,
      };
      const original = JSON.stringify(tooNew);
      writeRaw(recordKey(botId), original);

      const loaded = services.recordStore.loadAll();
      t.expect.toBeTrue(
        loaded.report.tooNew.some(
          (entry) =>
            entry.botId === botId &&
            entry.version === CURRENT_RECORD_VERSION + 1,
        ),
        "过新记录应记入 tooNew 分项",
      );
      t.expect.toBeFalse(
        loaded.records.some((entry) => entry.botId === botId),
        "过新记录不得进入运行时结果",
      );
      t.expect.toBe(
        readRaw(recordKey(botId)),
        original,
        "过新记录原键必须逐字保留",
      );
      t.expect.toBe(
        services.recordStore.backupKeys(botId).length,
        0,
        "过新记录不应产生备份",
      );
    },
  },

  {
    id: "migrate:corrupt-kept",
    desc: "旧版本但结构残缺：迁移阶段失败 → 跳过加载，原文保留",
    run: (t) => {
      const botId = IDS.corrupt;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      const broken = legacyRecord(botId);
      delete broken.home;
      const original = JSON.stringify(broken);
      writeRaw(recordKey(botId), original);

      const loaded = services.recordStore.loadAll();
      const failure = t.expect.defined(
        loaded.report.failed.find((entry) => entry.botId === botId),
        "残缺记录应记入失败清单",
      );
      t.expect.toMatch(
        failure.reason,
        /迁移后校验失败|迁移时抛错/,
        "失败原因应指向迁移后校验",
      );
      t.expect.toBe(
        readRaw(recordKey(botId)),
        original,
        "失败记录的原文不得被改写",
      );
      t.expect.toBeFalse(
        loaded.records.some((entry) => entry.botId === botId),
        "失败记录不得进入运行时结果",
      );
    },
  },

  {
    id: "migrate:bad-json",
    desc: "不可解析的记录：跳过并保留原文，不当作旧版本迁移",
    run: (t) => {
      const botId = IDS.badJson;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      const original = "{ 这不是 JSON";
      writeRaw(recordKey(botId), original);

      const loaded = services.recordStore.loadAll();
      const failure = t.expect.defined(
        loaded.report.failed.find((entry) => entry.botId === botId),
        "坏 JSON 应记入失败清单",
      );
      t.expect.toMatch(failure.reason, /解析失败/, "失败原因应指向 JSON 解析");
      t.expect.toBe(
        readRaw(recordKey(botId)),
        original,
        "坏 JSON 原文必须保留",
      );
    },
  },

  {
    id: "migrate:delete-cleans",
    desc: "删除假人：记录键与迁移备份一并清理，不留残留",
    run: (t) => {
      const botId = IDS.deleteCleans;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      writeRaw(recordKey(botId), JSON.stringify(legacyRecord(botId)));
      services.recordStore.loadAll();
      t.expect.toBe(
        services.recordStore.backupKeys(botId).length,
        1,
        "迁移后应有一份备份",
      );

      services.saveGate.deleteRecord(botId);
      t.expect.toBe(readRaw(recordKey(botId)), undefined, "记录键应被删除");
      t.expect.toBe(
        services.recordStore.backupKeys(botId).length,
        0,
        "备份键不得残留",
      );
    },
  },

  {
    id: "migrate:current-no-backup",
    desc: "当前结构记录：不迁移、不备份，直接进入结果",
    run: (t) => {
      const botId = IDS.current;
      assertSlotFree(t, botId);
      cleanupRecord(t, botId);

      writeRaw(recordKey(botId), JSON.stringify(currentRecord(botId)));

      const loaded = services.recordStore.loadAll();
      t.expect.toBe(
        loaded.report.migrated.filter((entry) => entry.botId === botId).length,
        0,
        "当前结构记录不应被迁移",
      );
      t.expect.toBeTrue(
        loaded.records.some((entry) => entry.botId === botId),
        "当前结构记录应直接进入结果",
      );
      t.expect.toBe(
        services.recordStore.backupKeys(botId).length,
        0,
        "当前结构记录不应产生备份",
      );
    },
  },

  {
    id: "migrate:no-residue",
    desc: "全量跑完后：保留 id 段内不得残留记录键或备份键（清理纪律自检）",
    run: (t) => {
      // 只认保留段（9_000_000+）的记录/备份键：真实假人的键不在此列，不会被误判
      const residue = world
        .getDynamicPropertyIds()
        .filter((id) => /^mp:(?:bot|backup):9\d{6}(?::v\d+)?$/.test(id));
      t.expect.toBe(
        residue.join(","),
        "",
        "保留 id 段内仍有残留键（用例清理没跑完）",
      );
    },
  },
];
