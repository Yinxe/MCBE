// ─── 事件播报渲染器（领域事件 → 中文广播，零逻辑） ──────────────────
// 重连抑制"离开了游戏"，"加入了游戏"不抑制；命令下线/主人离开下线无全服播报。

import { color } from "@mc-toolchain/mod-common";
import { dimensionLabel } from "../domain/Format";
import type { NotifyLevel } from "../domain/NotifyRules";
import { services } from "../Composition";
import { entityGateway } from "../engine/EntityGateway";
import { sendNotify } from "../engine/NotifyStore";

const PREFIX = `${color.muted}[${color.success}假人${color.muted}] `;
/**
 * 全服播报：**逐个真人玩家**按各自的通知设置投递，不再用 world.sendMessage 一刀切。
 * 单人世界里"全服"就是自己，关掉「接收假人通知」后必须能安静下来——这正是之前的漏洞：
 * 上下线 / 死亡 / 复活这些播报绕过了个人设置，怎么关都还在刷屏。
 * @param text - 正文（自带色码）
 * @param level - 播报档位（默认 info）
 */
function announce(text: string, level: NotifyLevel = "info"): void {
  for (const name of entityGateway.realPlayerNames()) {
    try {
      sendNotify(name, text, level);
    } catch {
      /* 单个投递失败不影响其它玩家与业务链 */
    }
  }
}

/**
 * 安装事件播报订阅（装配末尾调用一次）。
 * @returns 全量退订函数
 */
export function installNotify(): () => void {
  const offs: (() => void)[] = [];
  offs.push(
    services.events.on("botOnline", ({ name }) => {
      announce(`${PREFIX}${color.success}${name} 加入了游戏`);
    }),
  );
  offs.push(
    services.events.on("botOffline", ({ name, cause }) => {
      if (cause === "reconnect") return; // 重连中间态对外不可见
      if (cause === "death") {
        announce(`${PREFIX}${color.playerName}${name} 已死亡下线`, "warn");
        return;
      }
      if (cause === "abnormal") {
        announce(`${PREFIX}${color.playerName}${name} 离开了游戏`);
        return;
      }
    }),
  );
  offs.push(
    services.events.on("botDeath", ({ botId, name }) => {
      const record = services.runtime.record(botId);
      const pos = record?.position;
      const where = pos
        ? ` ${color.muted}@ ${color.muted}[${color.info}${Math.floor(pos.x)} ${color.info}${Math.floor(pos.y)} ${color.info}${Math.floor(pos.z)}${color.muted}] ${color.darkGray}${dimensionLabel(pos.dimensionId)}`
        : "";
      announce(`${PREFIX}${color.error}${name} 死亡了${where}`, "warn");
    }),
  );
  offs.push(
    services.events.on("botRespawn", ({ name }) => {
      announce(`${PREFIX}${color.accent}${name} 死亡后已自动复活`);
    }),
  );
  offs.push(
    services.events.on("botRespawnFailed", ({ name, stage, reason }) => {
      announce(
        `${PREFIX}${color.error}${name} ${stage === "tail" ? "自动复活失败" : "自动重生失败"}: ${reason}`,
        "error",
      );
    }),
  );
  offs.push(
    services.events.on("botToolGuardFired", ({ name, message }) => {
      announce(`${color.playerName}[${name}] ${message}`, "warn");
    }),
  );
  return () => {
    for (const off of offs) off();
  };
}
