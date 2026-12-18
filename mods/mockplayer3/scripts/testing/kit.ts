// ─── 实机测试内核：用例注册 / 断言 / 单行结果格式（零游戏依赖，Node 可测） ──
// 设计参考 FakePlayer 的 test-harness：内核不导入 @minecraft/*，游戏侧只负责
// 「注入世界能力 + 把结果行写进内容日志与聊天栏」，因此格式与调度可以离线单测。
//
// 日志用竖线分隔而非 JSON：内容日志是逐行文本，JSON 里的引号与换行会被日志系统
// 破坏。`grep '^MP3_TEST|'` 即可取全量，`cut -d'|' -f3` 取用例名。

/** 日志行前缀（检索锚点）。 */
export const LOG_PREFIX = "MP3_TEST";

/** 聊天栏最多列出的失败条数（避免刷屏）。 */
export const MAX_LISTED_FAILURES = 5;

/** 断言失败。消息里带「给人看的说明」，日志行只保留单行形式。 */
export class AssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssertionError";
  }
}

/**
 * 把多行文本压成单行，并替换会破坏日志格式的字符。
 *
 * 换行会让一条记录变多行，竖线会让字段错位——两者都会让后续 grep/cut 失效。
 *
 * @param text 原始文本
 */
export function singleLine(text: unknown): string {
  return String(text ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\|/g, "/")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 断言上下文。所有方法失败即抛 AssertionError，`note` 是失败时给人看的说明。 */
export interface Expect {
  /** 严格相等（对象用 JSON 序列化比较，便于对比 DP 原文与对象）。 */
  toBe(actual: unknown, expected: unknown, note: string): void;
  toBeTrue(actual: unknown, note: string): void;
  toBeFalse(actual: unknown, note: string): void;
  /**
   * 断言有值并把它**返回**。
   *
   * 不用 `asserts value is T`：断言签名经接口方法调用时，TS 要求调用链上每个名字都有
   * 显式类型标注（TS2775），在用例里只能靠给每处参数补类型绕过，反而更难读。
   */
  defined<T>(actual: T | undefined | null, note: string): T;
  toContain(haystack: string, needle: string, note: string): void;
  toMatch(actual: string, pattern: RegExp, note: string): void;
}

/** 一条用例。 */
export interface TestCase {
  /** 唯一标识，形如 `migrate:v1-upgrade`；不得含 `|`。 */
  id: string;
  /** 这条用例在验证什么契约。 */
  desc: string;
  /** 实现；可同步可异步。 */
  run: (t: TestContext) => void | Promise<void>;
}

/** 用例上下文。 */
export interface TestContext {
  id: string;
  expect: Expect;
  /** 登记清理动作，LIFO 执行；失败路径同样执行。 */
  cleanup(fn: () => void): void;
}

/** 单条用例的结果。 */
export interface CaseResult {
  id: string;
  ok: boolean;
  asserts: number;
  ms: number;
  /** 失败原因（单行化后的断言消息或异常文本） */
  error?: string;
}

/** 一次运行的总览。 */
export interface RunSummary {
  runId: string;
  total: number;
  pass: number;
  fail: number;
  ms: number;
}

function describeValue(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const text = JSON.stringify(value);
    return text !== undefined && text.length > 120 ? `${text.slice(0, 120)}…` : String(text);
  } catch {
    return String(value);
  }
}

/**
 * 创建一个带计数的断言上下文。
 * @param onAssert 每执行一条断言回调一次（用于统计 `asserts=` 字段）
 */
export function createExpect(onAssert?: () => void): Expect {
  const hit = onAssert ?? (() => {});

  const make = <A extends unknown[]>(check: (...args: A) => string | undefined): ((...args: unknown[]) => void) => {
    return (...args: unknown[]): void => {
      hit();
      const message = check(...(args as unknown as A));
      if (message) throw new AssertionError(message);
    };
  };

  return {
    toBe: make((actual: unknown, expected: unknown, note: string) => {
      if (actual === expected) return undefined;
      // 对象/数组按 JSON 比较：DP 原文与内存对象天然不是同一个引用
      const sameShape =
        typeof actual === "object" && typeof expected === "object" && JSON.stringify(actual) === JSON.stringify(expected);
      if (sameShape) return undefined;
      return `${note}：期望 ${describeValue(expected)}，实际 ${describeValue(actual)}`;
    }),

    toBeTrue: make((actual: unknown, note: string) =>
      actual === true ? undefined : `${note}：期望 true，实际 ${describeValue(actual)}`
    ),

    toBeFalse: make((actual: unknown, note: string) =>
      actual === false ? undefined : `${note}：期望 false，实际 ${describeValue(actual)}`
    ),

    defined: ((actual: unknown, note: string): unknown => {
      hit();
      if (actual === undefined || actual === null) {
        throw new AssertionError(`${note}：期望有值，实际 ${describeValue(actual)}`);
      }
      return actual;
    }) as Expect["defined"],

    toContain: make((haystack: unknown, needle: unknown, note: string) => {
      const text = String(haystack ?? "");
      return text.includes(String(needle)) ? undefined : `${note}：${describeValue(needle)} 不在 ${describeValue(text)} 中`;
    }),

    toMatch: make((actual: unknown, pattern: unknown, note: string) => {
      const re = pattern instanceof RegExp ? pattern : new RegExp(String(pattern));
      const text = String(actual ?? "");
      return re.test(text) ? undefined : `${note}：${describeValue(text)} 不匹配 ${String(re)}`;
    }),
  } as Expect;
}

/**
 * 单条用例的结果行。
 *
 * 形如 `MP3_TEST|run=20261218-2030|case=migrate:v1-upgrade|ok=1|asserts=9|ms=3`
 * 失败时追加 `|err=...`。
 */
export function formatCaseLine(result: CaseResult, runId: string): string {
  const parts = [
    LOG_PREFIX,
    `run=${runId}`,
    `case=${singleLine(result.id)}`,
    `ok=${result.ok ? 1 : 0}`,
    `asserts=${result.asserts}`,
    `ms=${result.ms}`,
  ];
  if (!result.ok) parts.push(`err=${singleLine(result.error ?? "未知失败")}`);
  return parts.join("|");
}

/** 总览行：`MP3_TEST|run=..|summary|total=7|pass=7|fail=0|ms=12` */
export function formatSummaryLine(summary: RunSummary): string {
  return [
    LOG_PREFIX,
    `run=${summary.runId}`,
    "summary",
    `total=${summary.total}`,
    `pass=${summary.pass}`,
    `fail=${summary.fail}`,
    `ms=${summary.ms}`,
  ].join("|");
}

/**
 * 顺序执行用例：逐条跑、逐条出结果行、清理动作 LIFO 兜底。
 *
 * 一条用例抛错不影响后续用例——实机环境里「某条用例把世界弄脏」比「整批中断」
 * 更常见，失败要能一条条看。
 *
 * @param cases 选中的用例
 * @param runId 批次标识
 * @param emit 结果行出口（游戏侧写内容日志 + 聊天栏）
 * @param now 计时源（测试注入用）
 */
export async function runCases(
  cases: readonly TestCase[],
  runId: string,
  emit: (line: string) => void,
  now: () => number = () => Date.now()
): Promise<RunSummary> {
  const startedAt = now();
  let pass = 0;
  let fail = 0;

  for (const testCase of cases) {
    const cleanups: Array<() => void> = [];
    let asserts = 0;
    const caseStartedAt = now();
    let ok = true;
    let error: string | undefined;

    const ctx: TestContext = {
      id: testCase.id,
      // 断言计数在每次调用时累加
      expect: createExpect(() => {
        asserts += 1;
      }),
      cleanup: (fn) => cleanups.push(fn),
    };

    try {
      await testCase.run(ctx);
      if (asserts === 0) {
        ok = false;
        error = "零断言：用例没有验证任何东西，按失败计";
      }
    } catch (thrown) {
      ok = false;
      error = thrown instanceof Error ? thrown.message : String(thrown);
    } finally {
      // LIFO：后登记的清理先跑，异常路径同样执行；单条清理失败不影响其它清理
      for (const cleanup of [...cleanups].reverse()) {
        try {
          cleanup();
        } catch {
          // 清理是兜底，失败不改变用例结论
        }
      }
    }

    const result: CaseResult = {
      id: testCase.id,
      ok,
      asserts,
      ms: Math.max(0, now() - caseStartedAt),
      error: ok ? undefined : error,
    };

    if (ok) pass += 1;
    else fail += 1;

    emit(formatCaseLine(result, runId));
  }

  return { runId, total: cases.length, pass, fail, ms: Math.max(0, now() - startedAt) };
}

/** 批次标识（本地时间到分钟），供日志与命令回执对齐。 */
export function makeRunId(date: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(
    date.getMinutes()
  )}${pad(date.getSeconds())}`;
}
