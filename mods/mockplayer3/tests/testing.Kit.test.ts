// ─── 实机测试内核：日志格式 / 断言 / 调度（纯逻辑单测） ────────────────
import test from "node:test";
import assert from "node:assert/strict";

import {
  LOG_PREFIX,
  AssertionError,
  createExpect,
  formatCaseLine,
  formatSummaryLine,
  makeRunId,
  runCases,
  singleLine,
} from "../scripts/testing/kit";
import type { TestCase } from "../scripts/testing/kit";

// ─── 单行化 ──

test("singleLine：换行与竖线必须被替换，否则一条记录会变成多行/字段错位", () => {
  assert.equal(singleLine("a\nb"), "a b");
  assert.equal(singleLine("a|b"), "a/b", "竖线换成斜杠，字段分隔符不得混进文本");
  assert.equal(singleLine("a\r\nb\tc"), "a b c");
  assert.equal(singleLine("  多  空格  "), "多 空格");
  assert.equal(singleLine(undefined), "");
});

// ─── 结果行 ──

test("formatCaseLine：通过行含 run/case/ok/asserts/ms，且只有单行", () => {
  const line = formatCaseLine({ id: "migrate:v1-upgrade", ok: true, asserts: 9, ms: 3 }, "20261218-2030");
  assert.equal(line, "MP3_TEST|run=20261218-2030|case=migrate:v1-upgrade|ok=1|asserts=9|ms=3");
  assert.equal(line.includes("\n"), false);
});

test("formatCaseLine：失败行追加 err 字段，错误里的换行与竖线被压平", () => {
  const line = formatCaseLine(
    { id: "migrate:x", ok: false, asserts: 1, ms: 0, error: "期望 1|实际 2\n第二行" },
    "r1"
  );
  assert.match(line, /^MP3_TEST\|run=r1\|case=migrate:x\|ok=0\|asserts=1\|ms=0\|err=/);
  assert.equal(line.split("|").length, 7, "竖线不得出现在 err 文本里");
});

test("formatSummaryLine：总览行字段齐全", () => {
  assert.equal(
    formatSummaryLine({ runId: "r2", total: 7, pass: 6, fail: 1, ms: 12 }),
    "MP3_TEST|run=r2|summary|total=7|pass=6|fail=1|ms=12"
  );
  assert.equal(LOG_PREFIX, "MP3_TEST");
});

// ─── 断言 ──

test("createExpect：每条断言都计数，失败抛 AssertionError 并带说明", () => {
  let hits = 0;
  const expect = createExpect(() => {
    hits += 1;
  });

  expect.toBe(1, 1, "相等");
  expect.toBeTrue(true, "真");
  expect.toBeFalse(false, "假");
  assert.equal(expect.defined("x", "有值"), "x");
  expect.toContain("abcdef", "cde", "包含");
  expect.toMatch("abc", /b/, "匹配");
  assert.equal(hits, 6);

  assert.throws(() => expect.toBe(1, 2, "数值不符"), (error) => {
    assert.ok(error instanceof AssertionError);
    assert.match((error as Error).message, /数值不符/);
    return true;
  });
});

test("createExpect：对象按 JSON 比较（DP 原文与内存对象天然不同引用）", () => {
  const expect = createExpect();
  expect.toBe({ a: 1, b: [2] }, { a: 1, b: [2] }, "结构相等");
  assert.throws(() => expect.toBe({ a: 1 }, { a: 2 }, "结构不等"), AssertionError);
});

// ─── 调度 ──

function fakeCase(id: string, body: (t: Parameters<TestCase["run"]>[0]) => void): TestCase {
  return { id, desc: id, run: body };
}

test("runCases：逐条出结果行，失败不影响后续用例", async () => {
  const lines: string[] = [];
  const cases: TestCase[] = [
    fakeCase("a:ok", (t) => {
      t.expect.toBe(1, 1, "通过");
    }),
    fakeCase("b:fail", (t) => {
      t.expect.toBe(1, 2, "故意失败");
    }),
    fakeCase("c:ok", (t) => {
      t.expect.toBeTrue(true, "仍在跑");
    }),
  ];

  const summary = await runCases(cases, "run-x", (line) => lines.push(line), () => 0);

  assert.deepEqual(
    { total: summary.total, pass: summary.pass, fail: summary.fail },
    { total: 3, pass: 2, fail: 1 }
  );
  assert.equal(lines.length, 3);
  assert.match(lines[1]!, /\|case=b:fail\|ok=0\|asserts=1\|/);
});

test("runCases：零断言按失败计（没验证任何东西的用例不算通过）", async () => {
  const lines: string[] = [];
  const summary = await runCases([fakeCase("empty", () => {})], "r", (line) => lines.push(line), () => 0);
  assert.equal(summary.fail, 1);
  assert.match(lines[0]!, /零断言/);
});

test("runCases：清理 LIFO 执行，异常路径同样执行，清理抛错不改变结论", async () => {
  const order: string[] = [];
  const cases: TestCase[] = [
    fakeCase("cleanup:order", (t) => {
      t.cleanup(() => order.push("first"));
      t.cleanup(() => order.push("second"));
      t.cleanup(() => {
        throw new Error("清理失败也不影响结论");
      });
      t.expect.toBe(1, 1, "通过");
    }),
    fakeCase("cleanup:on-throw", (t) => {
      t.cleanup(() => order.push("still-runs"));
      throw new Error("用例内部异常");
    }),
  ];

  const summary = await runCases(cases, "r", () => {}, () => 0);

  assert.equal(summary.pass, 1);
  assert.equal(summary.fail, 1);
  assert.deepEqual(order, ["second", "first", "still-runs"], "后登记的先清理，异常也清理");
});

test("makeRunId：同一分钟内的批次号格式稳定", () => {
  const id = makeRunId(new Date(2026, 11, 18, 20, 5, 7));
  assert.equal(id, "20261218-200507");
});
