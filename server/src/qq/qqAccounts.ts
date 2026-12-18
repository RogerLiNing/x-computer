import type { QQConfig } from './qqService.js';
export type QQReader = (uid: string, key: string) => string | undefined | Promise<string | undefined>;
export const accountsKey = 'qq_accounts_private';
export type QQAccount = QQConfig & { appId: string; name?: string; description?: string; avatar?: string };
export async function extraAccounts(read: QQReader, uid: string): Promise<QQAccount[]> {
  const raw = await read(uid, accountsKey);
  return raw ? JSON.parse(raw) : [];
}
export function accountReader(read: QQReader, id: string): QQReader {
  if (!id) return read;
  return async (uid, key) =>
    key === 'qq_config'
      ? JSON.stringify((await extraAccounts(read, uid)).find((a) => a.appId === id))
      : read(uid, key);
}
export function qqChannel(id = '') {
  return id ? 'qq:' + id : 'qq';
}
