// ─── 迁移备份键：命名 / 解析 / 保留代数（纯逻辑单测） ──────────────────
import test from "node:test";
import assert from "node:assert/strict";

import {
  BACKUP_KEEP,
  BACKUP_PREFIX,
  botBackupPrefix,
  filterBackupKeys,
  parseBackupKey,
  recordBackupKey,
  selectBackupsToPrune,
} from "../scripts/domain/RecordBackup";

test("备份键命名：版本号在末端，同假人不同来源版本互不覆盖", () => {
  assert.equal(BACKUP_PREFIX, "mp:backup:");
  assert.equal(recordBackupKey(7, 1), "mp:backup:7:v1");
  assert.notEqual(recordBackupKey(7, 1), recordBackupKey(7, 2));
  assert.equal(botBackupPrefix(7), "mp:backup:7:");
  // 前缀含冒号：botId=1 不得误匹配 botId=10
  assert.equal("mp:backup:10:v1".startsWith(botBackupPrefix(1)), false);
});

test("备份键解析：合法键给出身份与来源版本", () => {
  assert.deepEqual(parseBackupKey("mp:backup:7:v1"), { botId: 7, fromVersion: 1 });
  assert.deepEqual(parseBackupKey("mp:backup:123:v42"), { botId: 123, fromVersion: 42 });
});

test("备份键解析：非备份键与畸形键一律 undefined", () => {
  for (const key of [
    "mp:bot:7",
    "mp:backup:7",
    "mp:backup:7:1",
    "mp:backup:0:v1",
    "mp:backup:7:v0",
    "mp:backup:x:v1",
    "fp:fp_7:backup:v1",
    "",
  ]) {
    assert.equal(parseBackupKey(key), undefined, `${key} 不是备份键`);
  }
});

test("保留代数：超出上限时删除来源版本号最小的一份", () => {
  const keys = ["mp:backup:7:v3", "mp:backup:7:v1", "mp:backup:7:v2"];
  assert.deepEqual(selectBackupsToPrune(keys, 7), ["mp:backup:7:v1"]);
  assert.equal(BACKUP_KEEP, 2, "默认保留两代");
});

test("保留代数：未超上限时不删任何备份", () => {
  assert.deepEqual(selectBackupsToPrune(["mp:backup:7:v1", "mp:backup:7:v2"], 7), []);
  assert.deepEqual(selectBackupsToPrune([], 7), []);
});

test("保留代数：只处理目标假人的键，别家与杂键不参与", () => {
  const keys = ["mp:backup:7:v1", "mp:backup:8:v1", "mp:backup:8:v2", "mp:backup:8:v3", "mp:bot:7", "mp:backup:70:v9"];
  assert.deepEqual(selectBackupsToPrune(keys, 8), ["mp:backup:8:v1"], "8 有三份，删最早一份");
  assert.deepEqual(selectBackupsToPrune(keys, 7), [], "7 只有一份，不删");
  assert.deepEqual(selectBackupsToPrune(keys, 70), [], "70 只有一份，不删");
});

test("前缀过滤：取某假人的全部备份键供删除清理", () => {
  const keys = ["mp:backup:7:v1", "mp:backup:7:v2", "mp:backup:8:v1", "mp:bot:7", "mp:backup:70:v1"];
  assert.deepEqual(filterBackupKeys(keys, 7), ["mp:backup:7:v1", "mp:backup:7:v2"]);
  assert.deepEqual(filterBackupKeys(keys, 999), []);
});
