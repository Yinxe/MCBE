// ─── 维度兼容 domain 测试：锚点选择/成因文案/回落顺序 ──────
import test from "node:test";
import assert from "node:assert/strict";
import {
  FALLBACK_STORAGE_ANCHOR,
  PRIMARY_STORAGE_ANCHOR,
  TEST_DIMENSION_ID,
  dimensionFailureNotice,
  isTestDimensionRegion,
  storageAnchorFor,
  storageUnavailableReason,
  type DimensionFailureInfo,
} from "../scripts/domain/Compat";

test("维度不可用：指向行为包声明与包启用，不再提版本门禁", () => {
  const text = dimensionFailureNotice("not-loaded", null);
  assert.match(text, /当次不可用/);
  assert.match(text, /dimensions\//, "必须指向行为包声明位置");
  assert.match(text, /已启用/);
  assert.match(text, /末地/, "维度不可用时物品仓退末地");
  assert.ok(
    !/1\.26\.20/.test(text),
    `不得再出现脚本注册版本的版本门禁：${text}`,
  );
  assert.ok(!/Beta APIs/.test(text), `维度不再依赖实验开关文案：${text}`);
});

test("维度不可用带引擎原文：保留原文，不留空括号", () => {
  const text = dimensionFailureNotice(
    "not-loaded",
    "维度不存在或不可访问：mockplayer:test",
  );
  assert.match(text, /维度不存在或不可访问/);
  assert.ok(!text.includes("（）"), text);

  const bare = dimensionFailureNotice("not-loaded", null);
  assert.ok(!bare.includes("（）"), bare);
});

test("锚点选择：维度可用取首选，不可用取末地兼容锚点", () => {
  assert.equal(storageAnchorFor(true), PRIMARY_STORAGE_ANCHOR);
  assert.equal(storageAnchorFor(false), FALLBACK_STORAGE_ANCHOR);
  assert.equal(PRIMARY_STORAGE_ANCHOR.dimension, "mockplayer:test");
  assert.deepEqual(PRIMARY_STORAGE_ANCHOR.anchor, { x: 16, y: 0, z: 16 });
  assert.equal(FALLBACK_STORAGE_ANCHOR.dimension, "minecraft:the_end");
  assert.deepEqual(FALLBACK_STORAGE_ANCHOR.anchor, {
    x: 300000,
    y: 0,
    z: 300000,
  });
});

test("首选锚点维度与测试维度是同一常量：改名不可能只改一处", () => {
  assert.equal(PRIMARY_STORAGE_ANCHOR.dimension, TEST_DIMENSION_ID);
  assert.equal(TEST_DIMENSION_ID, "mockplayer:test");
});

test("区域归属判定：测试维度区域按前缀识别，末地/主世界不算", () => {
  assert.equal(isTestDimensionRegion("mockplayer:test:1:1"), true);
  assert.equal(isTestDimensionRegion("mockplayer:test:0:0"), true);
  assert.equal(isTestDimensionRegion("2:18750:18750"), false);
  assert.equal(isTestDimensionRegion("the_end:18750:18750"), false);
  assert.equal(isTestDimensionRegion("mockplayer:testbed:1:1"), false);
});

test("两种锚点都失败：注册原文是根因，维度结论作补充", () => {
  const dim: DimensionFailureInfo = { kind: "not-loaded", detail: null };
  assert.match(
    storageUnavailableReason(dim, "存储区域记录读取失败"),
    /存储区域记录读取失败/,
  );
  assert.match(
    storageUnavailableReason(dim, null),
    /dimensions\//,
    "维度不可用必须指向行为包声明",
  );
  assert.match(
    storageUnavailableReason(null, "存储区域记录读取失败"),
    /物品存储未就绪/,
  );
  assert.match(storageUnavailableReason(null, null), /稍后再试/);
});
