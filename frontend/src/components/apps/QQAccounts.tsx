import { useState } from 'react';
import { api, type QQProfile } from '../../utils/api';

export function qqAvatar(value: string) {
  return /^https:\/\//.test(value) ? (
    <img src={value} alt="" referrerPolicy="no-referrer" className="w-full h-full rounded-full object-cover" />
  ) : (
    value
  );
}
const blank = { appId: '', name: '', description: '', avatar: '', secret: '', enabled: true, sandbox: false };
export function QQAccounts({
  accounts,
  refresh,
  close,
}: {
  accounts: QQProfile[];
  refresh: () => Promise<void>;
  close: () => void;
}) {
  const [draft, set] = useState(blank);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function choose(a?: QQProfile) {
    setEdit(!!a);
    set({ ...blank, ...a });
    setError('');
  }
  return (
    <div className="absolute inset-0 z-50 bg-[#19191b] overflow-auto p-4 text-xs">
      <header className="flex items-center justify-between mb-4">
        <strong className="text-sm">QQ 渠道管理</strong>
        <button onClick={close}>关闭 ✕</button>
      </header>
      <div className="grid gap-1 mb-4">
        {accounts.map((a) => (
          <button
            key={a.appId}
            disabled={busy}
            onClick={() => choose(a)}
            className="flex gap-2 items-center text-left bg-white/5 rounded-lg p-2 hover:bg-white/10"
          >
            <span className="w-8 h-8 flex items-center justify-center text-lg shrink-0">{qqAvatar(a.avatar)}</span>
            <span className="flex-1 truncate">
              {a.name}
              {!a.id ? ' · 默认' : ''}
              <small className="block text-zinc-400">
                {a.appId} · {!a.enabled ? '已停用' : a.status === 'connected' ? '已连接' : '未连接'}
              </small>
            </span>
            编辑
          </button>
        ))}
      </div>
      <div className="flex justify-between mb-3">
        <strong>{edit ? '编辑渠道' : '添加 QQ 渠道'}</strong>
        {edit && (
          <button disabled={busy} onClick={() => choose()} className="text-sky-400">
            ＋ 添加新渠道
          </button>
        )}
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          let saved = false;
          try {
            const { id } = await api.saveQQProfile({ ...draft, edit });
            saved = true;
            choose();
            await refresh();
            if (draft.enabled) {
              await api.qqConnect(id);
              await refresh();
            }
          } catch (err) {
            setError(
              (saved ? '配置已保存，连接失败，可在聊天窗口重试。' : '') +
                (err instanceof Error ? err.message : '操作失败'),
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy} className="grid gap-3 min-w-0">
          {(
            [
              ['name', '名称', '例如 工作助手', 40],
              ['appId', 'AppID', 'QQ 开放平台数字 ID', 32],
              ['secret', 'AppSecret', edit ? '留空保留原密钥' : '请输入应用密钥', 512],
              ['description', '描述', '选填，说明渠道用途', 200],
              ['avatar', '头像', '表情或 HTTPS 图片链接', 512],
            ] as const
          ).map(([key, label, placeholder, max]) => (
            <label key={key}>
              {label}
              <input
                className="mt-1 block rounded-lg bg-[#29292d] border border-white/10 p-2 w-full focus:border-sky-500 outline-none disabled:opacity-60"
                autoComplete={key === 'secret' ? 'new-password' : 'off'}
                disabled={edit && key === 'appId'}
                type={key === 'secret' ? 'password' : 'text'}
                pattern={key === 'appId' ? '[0-9]+' : undefined}
                required={key === 'appId' || key === 'name' || (key === 'secret' && !edit)}
                maxLength={max}
                placeholder={placeholder}
                value={draft[key]}
                onChange={(e) => set({ ...draft, [key]: e.target.value })}
              />
            </label>
          ))}
          <div className="flex gap-4">
            <label>
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => set({ ...draft, enabled: e.target.checked })}
              />{' '}
              启用渠道
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.sandbox}
                onChange={(e) => set({ ...draft, sandbox: e.target.checked })}
              />{' '}
              沙箱模式
            </label>
          </div>
          {!edit && <p className="text-zinc-400">新渠道允许所有私聊，默认关闭群聊。</p>}
          {error && (
            <p role="alert" className="text-red-400 break-words">
              {error}
            </p>
          )}
          <button className="rounded-lg bg-sky-600 py-2 text-white disabled:opacity-50">
            {busy ? '处理中…' : draft.enabled ? '保存并连接' : '保存'}
          </button>
        </fieldset>
      </form>
    </div>
  );
}
