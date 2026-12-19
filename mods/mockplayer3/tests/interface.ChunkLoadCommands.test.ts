// ─── 档位下拉与命令入口测试 ───────────────────────────────────────
// 两条「只在真机上才会暴露」的约束在这里先锁死：
// 1. 下拉项文案不得超过 38 列（原生下拉直接截断，关键结论会被切掉）；
// 2. 七个档位都必须有中文名与一句话说明（无说明的七选一玩家无从选择）。
import "./stubs/MinecraftRuntime"; // 必须首行：@minecraft/* 只发 d.ts

import test from "node:test";
import assert from "node:assert/strict";

import {
  CHUNK_LOAD_HINT,
  CHUNK_LOAD_ITEM_MAX_WIDTH,
  CHUNK_LOAD_LABEL,
  CHUNK_LOAD_MODES,
  FORM_DEFAULT_CHUNK_LOAD,
  chunkLoadOf,
} from "../scripts/domain/ChunkLoad";

/** 与 Panels/Config.ts 的 chunkLoadOptionLabel 同构（此处只验领域数据，不引界面层） */
function optionLabel(mode: string): string {
  return `${CHUNK_LOAD_LABEL[mode]}：${CHUNK_LOAD_HINT[mode]}`;
}

test("七个档位都有中文名与说明", () => {
  assert.equal(CHUNK_LOAD_MODES.length, 7);
  for (const mode of CHUNK_LOAD_MODES) {
    assert.ok((CHUNK_LOAD_LABEL[mode] ?? "").length > 0, `缺中文名：${mode}`);
    assert.ok((CHUNK_LOAD_HINT[mode] ?? "").length > 0, `缺说明：${mode}`);
  }
});

test("下拉项不得超过 38 列（含全角字符按 1 列计，与原生下拉截断口径一致）", () => {
  assert.equal(CHUNK_LOAD_ITEM_MAX_WIDTH, 38);
  for (const mode of CHUNK_LOAD_MODES) {
    const label = optionLabel(mode);
    assert.ok(
      label.length <= CHUNK_LOAD_ITEM_MAX_WIDTH,
      `「${label}」共 ${label.length} 列，超过上限`,
    );
  }
});

test("合并档位的文案点明「2~3」，不暴露内部取值", () => {
  assert.match(CHUNK_LOAD_LABEL["ticking-2_3"]!, /2~3/);
  for (const mode of CHUNK_LOAD_MODES) {
    assert.ok(
      !optionLabel(mode).includes("ticking-"),
      "玩家侧不得看到内部档位标识",
    );
  }
});

test("表单默认档位与记录兜底分属两个入口", () => {
  assert.equal(FORM_DEFAULT_CHUNK_LOAD, "inherit57");
  assert.equal(chunkLoadOf({}), "none");
  assert.equal(
    optionLabel(FORM_DEFAULT_CHUNK_LOAD),
    "继承 57 区块：覆盖更大范围，随假人移动",
  );
});
