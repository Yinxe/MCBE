// ─── 常加载档位配置表单 ────────────────────────────────────────────
// 三档重叠模型的玩家入口：一个下拉选档位，选项带一句话说明。
//
// **每项都必须有说明**（规格「配置菜单说明档位的可见影响」）：只给一个无说明的七选一，
// 玩家无法知道选了会发生什么。`none` 的说明必须点出不加载的后果——那是唯一会让假人
// 「看起来正常但什么都不做」的档位。
//
// **文案受 38 列上限约束**：原生下拉的每个选项是一行纯文本，过长会被游戏端直接截断
// （不是换行），关键结论正好被切掉。句式统一成「档位名：说明」，所有 ticking 档位共用
// 同一句式只换数字，长度天然一致。
//
// 对应规格：mockplayer3-chunk-loading「档位取值集合、持久化形状与跨重载保持」。

import { system } from "@minecraft/server";
import type { Player } from "@minecraft/server";
import {
  color,
  ModalFormBuilder,
  trySendMessage,
} from "@mc-toolchain/mod-common";
import {
  CHUNK_LOAD_HINT,
  CHUNK_LOAD_LABEL,
  CHUNK_LOAD_MODES,
  chunkLoadOf,
} from "../../domain/ChunkLoad";
import type { BotRecord } from "../../domain/Record";
import { services } from "../../Composition";
import { uiViewer } from "../Kit";

/** 下拉选项文案（`档位名：说明`） */
export function chunkLoadOptionLabel(mode: string): string {
  return `${CHUNK_LOAD_LABEL[mode] ?? mode}：${CHUNK_LOAD_HINT[mode] ?? ""}`;
}

/** 构造下拉选项列表（顺序即呈现顺序） */
export function buildChunkLoadOptions(): string[] {
  return CHUNK_LOAD_MODES.map((mode) => chunkLoadOptionLabel(mode));
}

/**
 * 打开档位配置表单。
 *
 * **提交不阻塞界面**：档位切换的三态生效与失败回滚都在 `Lifecycle.setChunkLoad` 里，
 * 本层只负责取选项与回显结果；延后生效时把原因原样转达，否则玩家会反复提交。
 */
export function showChunkLoadForm(player: Player, record: BotRecord): void {
  const say = (text: string) => trySendMessage(player, text);
  const current = chunkLoadOf(record);
  const index = Math.max(0, CHUNK_LOAD_MODES.indexOf(current));

  void ModalFormBuilder.showQuick(
    player,
    `${color.gold}常加载档位 · ${record.name}`,
    (f) => {
      f.dropdown("mode", "常加载档位", buildChunkLoadOptions(), {
        defaultValueIndex: index,
        tooltip:
          "档位决定假人周围有多大一片区块保持加载；ticking 档由随身实体携带加载，随假人走",
      });
    },
  ).then((vals) => {
    if (!vals) return;
    const picked = CHUNK_LOAD_MODES[Number(vals.mode ?? index)];
    if (!picked) {
      say(`${color.error}档位取值异常，未提交`);
      return;
    }

    void system.run(() => {
      const result = services.lifecycle.setChunkLoad(
        uiViewer(player),
        record.botId,
        picked,
      );
      if (!result.ok) {
        say(`${color.error}${result.reason}`);
        return;
      }
      const notice = result.notice ? `（${result.notice}）` : "";
      say(
        `${color.success}档位已设为 ${color.info}${CHUNK_LOAD_LABEL[picked]}${color.success}${notice}`,
      );
    });
  });
}
