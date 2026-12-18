import { useCallback, useEffect, useState } from 'react';
import { api } from '@/utils/api';
import { useDesktopStore } from '@/store/desktopStore';
import { Brain, Check, Loader2, Plug, Plus, Puzzle, Sparkles, Trash2, X } from 'lucide-react';

type CapData = Awaited<ReturnType<typeof api.getAgentCapabilities>>;
type DrawerTab = 'persona' | 'memory' | 'skills' | 'plugins';

interface Props {
  agentId: string;
  onClose: () => void;
}

export function BotCapabilitiesDrawer({ agentId, onClose }: Props) {
  const openApp = useDesktopStore((s) => s.openApp);
  const [tab, setTab] = useState<DrawerTab>('memory');
  const [data, setData] = useState<CapData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [promptDraft, setPromptDraft] = useState('');
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [proactiveEnabled, setProactiveEnabled] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedPlugins, setSelectedPlugins] = useState<string[]>([]);
  const [selectedMcp, setSelectedMcp] = useState<string[]>([]);
  const [newMemory, setNewMemory] = useState('');

  const flash = (msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => setStatusMsg((cur) => (cur === msg ? null : cur)), 2500);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAgentCapabilities(agentId);
      setData(res);
      setPromptDraft(res.agent.systemPrompt);
      setMemoryEnabled(res.agent.memoryEnabled !== false);
      setProactiveEnabled(Boolean(res.agent.proactiveEnabled));
      setSelectedSkills(res.agent.skillIds ?? []);
      setSelectedPlugins(res.agent.pluginIds ?? []);
      setSelectedMcp(res.agent.mcpServerIds ?? []);
    } catch {
      flash('加载 Bot 能力档案失败');
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (patch: Parameters<typeof api.updateAgent>[1]) => {
    setSaving(true);
    try {
      await api.updateAgent(agentId, patch);
      window.dispatchEvent(new Event('x:im-agents-changed'));
      flash('已保存');
    } catch {
      flash('保存失败');
    } finally {
      setSaving(false);
    }
  };

  const toggleItem = (list: string[], id: string, setter: (next: string[]) => void, field: 'skill_ids' | 'plugin_ids' | 'mcp_server_ids') => {
    const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    setter(next);
    void handleSave({ [field]: next });
  };

  const handleAddMemory = async () => {
    const text = newMemory.trim();
    if (!text) return;
    try {
      await api.addAgentMemory(agentId, { content: text, category: 'fact' });
      setNewMemory('');
      await load();
      flash('已写入专属记忆');
    } catch {
      flash('添加记忆失败');
    }
  };

  return (
    <div className="border-b border-white/10 bg-[#141416] text-xs">
      {/* 顶部标签栏 */}
      <div className="px-3 py-2 border-b border-white/[0.06] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {(
            [
              ['memory', '记忆', Brain],
              ['skills', '技能', Sparkles],
              ['plugins', '插件 & MCP', Puzzle],
              ['persona', '人设', Plug],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] transition-colors ${
                tab === id
                  ? 'bg-[#0099ff]/20 text-[#38bdf8] font-medium'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/5'
              }`}
            >
              <Icon size={12} />
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          {saving && <Loader2 size={12} className="animate-spin text-[#0099ff]" />}
          {statusMsg && <span className="text-[10px] text-emerald-400">{statusMsg}</span>}
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white">
            <X size={13} />
          </button>
        </div>
      </div>

      {/* 内容区 */}
      <div className="p-3 max-h-[260px] overflow-y-auto space-y-2.5">
        {loading || !data ? (
          <div className="py-6 text-center text-[11px] text-zinc-500">加载能力档案中…</div>
        ) : (
          <>
            {tab === 'memory' && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-zinc-300">独立长期记忆（聊天中说“记住…”会自动沉淀）</span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !memoryEnabled;
                      setMemoryEnabled(next);
                      void handleSave({ memory_enabled: next });
                    }}
                    className={`px-2 py-0.5 rounded text-[10px] ${
                      memoryEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-zinc-400'
                    }`}
                  >
                    {memoryEnabled ? '已开启' : '已关闭'}
                  </button>
                </div>

                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={newMemory}
                    onChange={(e) => setNewMemory(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleAddMemory();
                    }}
                    placeholder="手动添加一条让这个 Bot 牢记的事…"
                    className="flex-1 bg-[#222226] border border-white/10 rounded-lg px-2.5 py-1 text-[11px] text-white outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddMemory()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#0099ff] text-white text-[11px]"
                  >
                    <Plus size={11} />
                    添加
                  </button>
                </div>

                {data.memories.length === 0 ? (
                  <div className="text-[11px] text-zinc-500 py-2">这个 Bot 还没有专属记忆条目。</div>
                ) : (
                  <div className="space-y-1">
                    {[...data.memories].reverse().map((m) => (
                      <div key={m.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.04] border border-white/[0.06]">
                        <span className="text-[11px] text-zinc-200 flex-1 break-words">{m.content}</span>
                        <button
                          type="button"
                          onClick={() => void api.deleteAgentMemory(agentId, m.id).then(load)}
                          className="p-0.5 rounded hover:bg-rose-500/20 text-zinc-500 hover:text-rose-300 shrink-0"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {tab === 'skills' && (
              <div className="space-y-2">
                <div className="text-[11px] text-zinc-400">
                  按需精简模式：仅勾选的技能（最多 6 项，单行简述）会注入上下文，未勾选不占 token（已选 {selectedSkills.length} 项）：
                </div>
                {data.availableSkills.length === 0 ? (
                  <div className="text-[11px] text-zinc-500 py-2">当前暂无已安装的 Skill。</div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {data.availableSkills.map((sk) => {
                      const active = selectedSkills.includes(sk.id);
                      return (
                        <button
                          key={sk.id}
                          type="button"
                          onClick={() => toggleItem(selectedSkills, sk.id, setSelectedSkills, 'skill_ids')}
                          className={`text-left px-2.5 py-1.5 rounded-lg border transition-colors ${
                            active
                              ? 'border-[#0099ff]/50 bg-[#0099ff]/15 text-white'
                              : 'border-white/[0.06] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-medium truncate">{sk.name}</span>
                            {active && <Check size={11} className="text-[#38bdf8] shrink-0" />}
                          </div>
                          {sk.description && (
                            <div className="text-[10px] text-zinc-400 truncate mt-0.5">{sk.description}</div>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {tab === 'plugins' && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="text-[11px] text-zinc-400">
                    按需精简模式：未勾选时仅加载基础搜索/记忆与按需发现工具（不塞全量工具）；勾选后仅注入所选插件工具：
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {data.availablePlugins.map((pl) => {
                      const active = selectedPlugins.includes(pl.id);
                      return (
                        <button
                          key={pl.id}
                          type="button"
                          onClick={() => toggleItem(selectedPlugins, pl.id, setSelectedPlugins, 'plugin_ids')}
                          className={`text-left px-2.5 py-1.5 rounded-lg border transition-colors ${
                            active
                              ? 'border-[#0099ff]/50 bg-[#0099ff]/15 text-white'
                              : 'border-white/[0.06] bg-white/[0.03] text-zinc-300 hover:bg-white/[0.06]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-medium">{pl.name}</span>
                            {active && <Check size={11} className="text-[#38bdf8]" />}
                          </div>
                          <div className="text-[10px] text-zinc-400 truncate mt-0.5">{pl.description}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between text-[11px] text-zinc-400">
                    <span>MCP 服务器绑定（严格按勾选放行，未勾选不占上下文）</span>
                    <button
                      type="button"
                      onClick={() => openApp('settings')}
                      className="text-[#0099ff] hover:underline text-[10px]"
                    >
                      去配置 MCP
                    </button>
                  </div>
                  {data.availableMcpServers.length === 0 ? (
                    <div className="text-[11px] text-zinc-500">尚未配置 MCP 服务器，可在「设置 → MCP」中添加。</div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {data.availableMcpServers.map((srv) => {
                        const active = selectedMcp.includes(srv.id);
                        return (
                          <button
                            key={srv.id}
                            type="button"
                            onClick={() => toggleItem(selectedMcp, srv.id, setSelectedMcp, 'mcp_server_ids')}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] ${
                              active
                                ? 'border-[#0099ff]/50 bg-[#0099ff]/15 text-white'
                                : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/[0.06]'
                            }`}
                          >
                            <Plug size={11} />
                            {srv.name}
                            {active && <Check size={10} className="text-[#38bdf8]" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'persona' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-zinc-300">允许该 Bot 主动跟进提醒</span>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !proactiveEnabled;
                      setProactiveEnabled(next);
                      void handleSave({ proactive_enabled: next });
                    }}
                    className={`px-2 py-0.5 rounded text-[10px] ${
                      proactiveEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-zinc-400'
                    }`}
                  >
                    {proactiveEnabled ? '已开启' : '已关闭'}
                  </button>
                </div>
                <textarea
                  rows={4}
                  value={promptDraft}
                  onChange={(e) => setPromptDraft(e.target.value)}
                  className="w-full bg-[#222226] border border-white/10 rounded-lg px-2.5 py-1.5 text-[11px] text-zinc-100 outline-none resize-none"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave({ system_prompt: promptDraft.trim() })}
                    className="px-3 py-1 rounded-md bg-[#0099ff] hover:bg-[#0088ee] text-white text-[11px] font-medium disabled:opacity-50"
                  >
                    保存人设
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
