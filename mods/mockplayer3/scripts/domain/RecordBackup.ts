// ─── 记录迁移备份键的命名与保留策略（纯函数，零游戏依赖，Node 可测） ────
// 备份键形如 `mp:backup:<botId>:v<来源版本>`：版本号放在键名末端，使「同一假人、不同
// 来源版本」的备份互不覆盖；按前缀枚举即可在删除假人时成套清理。
//
// 备份是「迁移是破坏性操作」的保险：迁移前存原文，迁移失败时原文仍留在记录键里，备份
// 提供第二份可回取的副本。

/** 备份键前缀（不属于记录键域，也不属于名字票据/绑定表）。 */
export const BACKUP_PREFIX = "mp:backup:";

/** 同一假人保留的备份代数：迁移是一次性的，留两代足够对比上一份。 */
export const BACKUP_KEEP = 2;

/** 某个假人的备份键前缀（含末尾冒号，避免 botId=1 误匹配 botId=10）。 */
export function botBackupPrefix(botId: number): string {
  return `${BACKUP_PREFIX}${botId}:`;
}

/**
 * 备份键名。
 * @param botId 假人身份
 * @param fromVersion 迁移来源版本
 */
export function recordBackupKey(botId: number, fromVersion: number): string {
  return `${botBackupPrefix(botId)}v${fromVersion}`;
}

/** 解析备份键；不是备份键或格式非法时返回 undefined。 */
export function parseBackupKey(key: string): { botId: number; fromVersion: number } | undefined {
  if (typeof key !== "string" || !key.startsWith(BACKUP_PREFIX)) return undefined;
  const match = /^mp:backup:(\d+):v(\d+)$/.exec(key);
  if (!match) return undefined;
  const botId = Number(match[1]);
  const fromVersion = Number(match[2]);
  if (!Number.isInteger(botId) || botId < 1) return undefined;
  if (!Number.isInteger(fromVersion) || fromVersion < 1) return undefined;
  return { botId, fromVersion };
}

/**
 * 从同一假人的备份键里挑出该删除的那些：按来源版本升序保留版本号最大的 `keep` 个。
 *
 * 传入混杂的键（不同假人、非备份键）不影响结果——非本假人前缀的键会被忽略。
 *
 * @param keys 备份键集合（通常是某假人的全部 `mp:backup:<botId>:*`）
 * @param botId 目标假人
 * @param keep 保留代数
 */
export function selectBackupsToPrune(keys: readonly string[], botId: number, keep = BACKUP_KEEP): string[] {
  const own: Array<{ key: string; version: number }> = [];
  const prefix = botBackupPrefix(botId);

  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const parsed = parseBackupKey(key);
    if (!parsed || parsed.botId !== botId) continue;
    own.push({ key, version: parsed.fromVersion });
  }

  if (own.length <= keep) return [];

  own.sort((a, b) => a.version - b.version);
  return own.slice(0, own.length - keep).map((entry) => entry.key);
}

/** 某个假人的全部备份键（按前缀过滤，供删除与清理使用）。 */
export function filterBackupKeys(keys: readonly string[], botId: number): string[] {
  const prefix = botBackupPrefix(botId);
  return keys.filter((key) => key.startsWith(prefix) && parseBackupKey(key)?.botId === botId);
}
