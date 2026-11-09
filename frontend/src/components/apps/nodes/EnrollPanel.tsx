import { useState } from 'react';
import { Copy, Check, KeyRound } from 'lucide-react';
import type { api } from '@/utils/api';
import { buildInstallCommand, parseLabels } from './installCommand';

interface Props {
  client: Pick<typeof api, 'createNodeEnrollToken'>;
  onClose: () => void;
}

/** Mints a one-time enrollment token and shows the install one-liner for the new server. */
export function EnrollPanel({ client, onClose }: Props) {
  const [name, setName] = useState('');
  const [labels, setLabels] = useState('');
  const [command, setCommand] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const mint = async () => {
    const trimmed = name.trim();
    if (!trimmed) { setError('给这台机器起个名字'); return; }
    setBusy(true); setError(null);
    try {
      const parsed = parseLabels(labels);
      const token = await client.createNodeEnrollToken(trimmed, parsed);
      setCommand(buildInstallCommand(window.location.origin, token.token, trimmed, parsed));
      setExpiresAt(token.expiresAt);
    } catch (reason: unknown) { setError(reason instanceof Error ? reason.message : '生成令牌失败'); }
    finally { setBusy(false); }
  };

  const copy = async () => {
    if (!command) return;
    try { await navigator.clipboard.writeText(command); setCopied(true); setTimeout(() => setCopied(false), 1500); }
    catch { setError('复制失败，请手动选中复制'); }
  };

  return (
    <section className="rounded-xl border border-blue-400/20 bg-blue-500/[0.06] p-3">
      <div className="mb-2 flex items-center gap-2"><KeyRound size={14} className="text-blue-300" /><h4 className="text-sm font-medium">接入新服务器</h4><button type="button" onClick={onClose} className="ml-auto text-[11px] text-desktop-muted hover:text-white">收起</button></div>
      {!command ? (
        <div className="flex flex-col gap-2 sm:flex-row">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="节点名，如 hk-02" className="flex-1 rounded-lg border border-white/10 bg-black/20 px-2 py-1.5 text-sm outline-none focus:border-blue-400/50" />
          <input value={labels} onChange={(event) => setLabels(event.target.value)} placeholder="标签，逗号分隔：overseas, gpu" className="flex-1 rounded-lg border border-white/10 bg-black/20 px-2 py-1.5 text-sm outline-none focus:border-blue-400/50" />
          <button type="button" disabled={busy} onClick={() => void mint()} className="rounded-lg bg-blue-500/30 px-3 py-1.5 text-sm text-blue-50 hover:bg-blue-500/40 disabled:opacity-50">{busy ? '生成中…' : '生成安装命令'}</button>
        </div>
      ) : (
        <div>
          <p className="mb-1 text-[11px] text-desktop-muted">在目标服务器上以 root（或有 sudo 的用户）执行。令牌只能用一次，{expiresAt ? `${new Date(expiresAt).toLocaleString()} 前有效` : '24 小时内有效'}。</p>
          <div className="flex items-start gap-2">
            <code className="flex-1 select-all break-all rounded-lg bg-black/40 p-2 text-[11px] leading-relaxed text-emerald-100">{command}</code>
            <button type="button" onClick={() => void copy()} title="复制" className="rounded p-1.5 text-desktop-muted hover:bg-white/10 hover:text-white">{copied ? <Check size={14} /> : <Copy size={14} />}</button>
          </div>
          <p className="mt-1 text-[11px] text-desktop-muted">脚本会下载 x-node、注册并装成 systemd 服务；装好后这里会在几秒内显示在线。</p>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-xs text-rose-300">{error}</p>}
    </section>
  );
}
