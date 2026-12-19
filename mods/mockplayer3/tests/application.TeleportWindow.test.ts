// ─── 传送窗口：必须有超时，否则对账整轮锁死 ──────────────────────
// 窗口只靠 finally 关闭；一旦推迟回调没跑到（暂停、异常、被中断），窗口会永久开着，
// 该假人的 ticking 对账从此全部跳过——表现是「TK 莫名不补，也不报错」。
import "./stubs/MinecraftRuntime";

import test from "node:test";
import assert from "node:assert/strict";

import {
  clearTeleportWindows,
  enterTeleportWindow,
  exitTeleportWindow,
  isInTeleportWindow,
  setTeleportWindowClock,
} from "../scripts/application/TeleportWindow";

test("登记与关闭：常规路径", () => {
  clearTeleportWindows();
  setTeleportWindowClock(() => 0);
  enterTeleportWindow(1);
  assert.equal(isInTeleportWindow(1), true);
  exitTeleportWindow(1);
  assert.equal(isInTeleportWindow(1), false);
});

test("超时后自动关闭（200 刻上限）", () => {
  clearTeleportWindows();
  let now = 1000;
  setTeleportWindowClock(() => now);

  enterTeleportWindow(2);
  now += 150;
  assert.equal(isInTeleportWindow(2), true, "未超时仍应在窗口内");

  now += 100; // 累计 250 > 200
  assert.equal(isInTeleportWindow(2), false, "超时必须视为已关闭，否则整轮锁死");
});

test("超时关闭后可以重新进入（不会残留）", () => {
  clearTeleportWindows();
  let now = 0;
  setTeleportWindowClock(() => now);
  enterTeleportWindow(3);
  now = 1000;
  assert.equal(isInTeleportWindow(3), false);
  enterTeleportWindow(3);
  assert.equal(isInTeleportWindow(3), true);
});
