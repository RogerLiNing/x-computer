import { QQAccounts, qqAvatar } from './QQAccounts';
import type { QQProfile } from '../../utils/api';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/utils/api';
import { useDesktopStore } from '@/store/desktopStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useImChatStore } from '@/store/imChatStore';
import { acknowledgeOpenedBot, isViewingBotChat } from '@/utils/imBotAttention';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Cloud,
  FolderOpen,
  FolderPlus,
  Loader2,
  Mail,
  MessageCircle,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  User,
  UserPlus,
  Users,
  X,
} from 'lucide-react';

type AgentRecord = Awaited<ReturnType<typeof api.listAgents>>['agents'][number];
type BotDraft = Awaited<ReturnType<typeof api.generateAgentDraft>>['draft'];
type WorkGroupRecord = Awaited<ReturnType<typeof api.listWorkGroups>>['groups'][number];

interface BuddyItem {
  id: string;
  name: string;
  avatar: string;
  role: string;
  signature: string;
  defaultGroupId: string;
  scene: 'normal_chat' | 'x_direct';
  channel?: 'qq';
  isBotBadge?: boolean;
  online?: boolean;
  agentId?: string;
  node?: string;
  unreadCount?: number;
  lastTime?: number;
  lastPreview?: string;
  systemPrompt?: string;
  toolNames?: string[];
  greeting?: string;
}

interface CustomGroupDef {
  id: string;
  name: string;
  builtIn?: boolean;
}

interface BuddyGroupPrefs {
  groups: CustomGroupDef[];
  assignments: Record<string, string>; // buddyId -> groupId
  signature: string;
}

const GROUPS_STORAGE_KEY = 'x-computer-im-buddy-groups-v1';

const DEFAULT_GROUPS: CustomGroupDef[] = [
  { id: 'grp-core', name: '专属助理', builtIn: true },
  { id: 'grp-friends', name: '我的好友', builtIn: true },
  { id: 'grp-channels', name: '外部渠道', builtIn: true },
];

function loadGroupPrefs(): BuddyGroupPrefs {
  try {
    const raw = localStorage.getItem(GROUPS_STORAGE_KEY);
    if (!raw) {
      return { groups: DEFAULT_GROUPS, assignments: {}, signature: '明天会更好' };
    }
    const parsed = JSON.parse(raw) as Partial<BuddyGroupPrefs>;
    const existingIds = new Set((parsed.groups ?? []).map((g) => g.id));
    const mergedGroups: CustomGroupDef[] = [
      ...DEFAULT_GROUPS.map((dg) => (parsed.groups ?? []).find((g) => g.id === dg.id) ?? dg),
      ...(parsed.groups ?? []).filter((g) => !DEFAULT_GROUPS.some((dg) => dg.id === g.id) && existingIds.has(g.id)),
    ];
    return {
      groups: mergedGroups,
      assignments: parsed.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {},
      signature: typeof parsed.signature === 'string' && parsed.signature.trim() ? parsed.signature : '明天会更好',
    };
  } catch {
    return { groups: DEFAULT_GROUPS, assignments: {}, signature: '明天会更好' };
  }
}

function saveGroupPrefs(prefs: BuddyGroupPrefs) {
  try {
    localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function formatQQTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (sameDay) return hhmm;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getFullYear() === yesterday.getFullYear() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getDate() === yesterday.getDate();
  if (isYesterday) return `昨天${hhmm}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const INSPIRATION_CHIPS = [
  '帮我建一个毒舌但靠谱的代码审查专家，帮我看代码提优化建议',
  '建一个温柔的英语口语陪练，每次纠正语法并给地道表达',
  '建一个行业情报调研员，擅长联网搜索资料并提炼要点',
];

type PresenceStatus = 'online' | 'busy' | 'dnd';
type NavTab = 'messages' | 'contacts' | 'groups';

const PRESENCE_META: Record<PresenceStatus, { label: string; dot: string }> = {
  online: { label: '在线', dot: 'bg-[#22c55e]' },
  busy: { label: '忙碌', dot: 'bg-amber-400' },
  dnd: { label: '勿扰', dot: 'bg-rose-500' },
};

export function IMApp() {
  const openApp = useDesktopStore((s) => s.openApp);
  const personalOutreachToasts = useConnectionStore((s) => s.personalOutreachToasts);
  const xProactiveMessages = useConnectionStore((s) => s.xProactiveMessages);
  const streamingByBot = useImChatStore((s) => s.streamingByBot);
  const flashingByBot = useImChatStore((s) => s.flashingByBot);
  const chatTabs = useImChatStore((s) => s.tabs);

  const [navTab, setNavTab] = useState<NavTab>('messages');
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [groups, setGroups] = useState<WorkGroupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [presence, setPresence] = useState<PresenceStatus>('online');

  // 好友分组偏好（持久化）
  const [prefs, setPrefs] = useState<BuddyGroupPrefs>(() => loadGroupPrefs());
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    'grp-core': true,
    'grp-friends': true,
    'grp-channels': true,
  });
  const [editingSignature, setEditingSignature] = useState(false);
  const [sigDraft, setSigDraft] = useState(prefs.signature);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [addingGroupName, setAddingGroupName] = useState<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);
  const [renameGroupText, setRenameGroupText] = useState('');
  const [movingBuddyId, setMovingBuddyId] = useState<string | null>(null);

  // 实时状态
  const [personalUnread, setPersonalUnread] = useState(0);
  const [personalPreview, setPersonalPreview] = useState('会主动给你发简报、催办待办、随时待命');
  const [personalLastTime, setPersonalLastTime] = useState<number>(Date.now());
  const [qqOpen,setQqOpen]=useState(false);
  const [profiles,setProfiles]=useState<QQProfile[]>([]);
  const [qqUnread,setQqUnread]=useState<Record<string,number>>({});
  const [qqRecent,setQqRecent]=useState<Record<string,{text:string;time:number}>>({});

  // AI 对话式创建好友面板
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [creatorInput, setCreatorInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const [savingBot, setSavingBot] = useState(false);
  const [draft, setDraft] = useState<BotDraft | null>(null);
  const [showManualEdit, setShowManualEdit] = useState(false);
  const [creatorMessages, setCreatorMessages] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const [creatorError, setCreatorError] = useState<string | null>(null);

  // 主管拉群面板
  const [groupCreatorOpen, setGroupCreatorOpen] = useState(false);
  const [groupGoal, setGroupGoal] = useState('');
  const [creatingGroup, setCreatingGroup] = useState(false);

  const updatePrefs = useCallback((updater: (prev: BuddyGroupPrefs) => BuddyGroupPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev);
      saveGroupPrefs(next);
      return next;
    });
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [agentsRes, groupsRes, qqRes] = await Promise.all([
        api.listAgents().catch(() => null),
        api.listWorkGroups().catch(() => ({ groups: [] })),
        api.listQQProfiles().catch(() => null),
      ]);
      if (agentsRes) setAgents(Array.isArray(agentsRes.agents) ? agentsRes.agents : []);
      setGroups(Array.isArray(groupsRes.groups) ? groupsRes.groups : []);
      if (qqRes) setProfiles(qqRes.accounts);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const onChanged = () => { void loadAll(); };
    window.addEventListener('x:im-agents-changed', onChanged);
    window.addEventListener('x:im-group-event', onChanged);
    return () => {
      window.removeEventListener('x:im-agents-changed', onChanged);
      window.removeEventListener('x:im-group-event', onChanged);
    };
  }, [loadAll]);

  useEffect(() => {
    const onOutreach = (e: Event) => {
      const detail = (e as CustomEvent<{ title?: string; content?: string; createdAt?: number }>).detail;
      if (!isViewingBotChat('builtin-personal')) setPersonalUnread((n) => n + 1);
      setPersonalLastTime(detail?.createdAt || Date.now());
      if (detail?.title || detail?.content) {
        setPersonalPreview(detail.title || String(detail.content).slice(0, 40));
      }
    };
    const onQQMsg = (e: Event) => {
      const detail = (e as CustomEvent<{qqId?:string;fromId?:string;text?:string}>).detail;
      const id=detail?.qqId?'channel-qq:'+detail.qqId:'channel-qq';
      if(detail?.fromId && detail.fromId!=='self' && !isViewingBotChat(id)){
        setQqUnread(prev=>({...prev,[id]:(prev[id]||0)+1}));
      }
      setQqRecent(prev=>({...prev,[id]:{text:detail?.text?.slice(0,40)||'',time:Date.now()}}));
    };
    const onRead = (e: Event) => {
      const botId = (e as CustomEvent<{ botId?: string }>).detail?.botId;
      if (botId === 'builtin-personal') {
        setPersonalUnread(0);
        const toasts = useConnectionStore.getState().personalOutreachToasts;
        for (const toast of toasts) useConnectionStore.getState().dismissPersonalOutreach(toast.id);
      }
      if (botId?.startsWith('channel-qq')) setQqUnread(prev=>({...prev,[botId]:0}));
      if (botId === 'builtin-x') {
        for (const msg of useConnectionStore.getState().xProactiveMessages) {
          if (!msg.read) useConnectionStore.getState().markXProactiveRead(msg.id);
        }
      }
    };
    window.addEventListener('x:personal-agent-outreach', onOutreach);
    window.addEventListener('x:qq-channel-message', onQQMsg);
    window.addEventListener('x:im-conversation-read', onRead);
    return () => {
      window.removeEventListener('x:personal-agent-outreach', onOutreach);
      window.removeEventListener('x:qq-channel-message', onQQMsg);
      window.removeEventListener('x:im-conversation-read', onRead);
    };
  }, []);

  const handlePresenceChange = async (next: PresenceStatus) => {
    setPresence(next);
    try {
      await api.personalAgentUpdateConfig({ enabled: next !== 'dnd' });
    } catch {
      // ignore
    }
  };

  const buddies = useMemo<BuddyItem[]>(() => {
    const xUnread = xProactiveMessages.filter((m) => !m.read).length;
    const latestToast = personalOutreachToasts[0];
    const core: BuddyItem[] = [
      ...profiles.map((a):BuddyItem=>{
        const id=a.id?'channel-qq:'+a.id:'channel-qq';
        const online=a.status==='connected';
        return {
          id,name:a.name,avatar:a.avatar,role:online?'QQ 已连接':a.enabled?'QQ 未连接':'QQ 已停用',
          signature:qqRecent[id]?.text||a.description||'QQ · '+a.appId,
          defaultGroupId:'grp-channels',scene:'normal_chat',channel:'qq',isBotBadge:true,
          online,unreadCount:qqUnread[id]||0,lastTime:qqRecent[id]?.time||0,
        };
      }),
      {
        id: 'builtin-personal',
        name: '个人助理',
        avatar: '✨',
        role: '主动助理',
        signature: latestToast ? latestToast.title : personalPreview,
        defaultGroupId: 'grp-core',
        scene: 'normal_chat',
        isBotBadge: true,
        online: true,
        unreadCount: personalUnread,
        lastTime: latestToast?.createdAt || personalLastTime,
      },
      {
        id: 'builtin-x',
        name: 'X 主脑',
        avatar: '🧠',
        role: '主脑主管',
        signature: '可直接操作电脑、拉群派活与调度节点',
        defaultGroupId: 'grp-core',
        scene: 'x_direct',
        isBotBadge: true,
        online: true,
        unreadCount: xUnread,
        lastTime: xProactiveMessages[0]?.createdAt,
      },
    ];

    const custom: BuddyItem[] = agents.map((a) => {
      const tab = chatTabs.find((t) => t.botId === a.id);
      return {
        id: a.id,
        name: a.name,
        avatar: a.avatar || '🤖',
        role: a.role || 'Bot 好友',
        signature: tab?.lastPreview || a.signature || a.role || a.systemPrompt.slice(0, 36),
        defaultGroupId: 'grp-friends',
        scene: 'normal_chat',
        isBotBadge: true,
        online: true,
        agentId: a.id,
        node: a.node,
        unreadCount: tab?.unreadCount,
        lastTime: tab?.lastTime ?? a.updatedAt,
        lastPreview: tab?.lastPreview,
        systemPrompt: a.systemPrompt,
        toolNames: a.toolNames,
        greeting: a.greeting,
      };
    });

    return [...core, ...custom];
  }, [
    agents,
    chatTabs,
    personalLastTime,
    personalOutreachToasts,
    personalPreview,
    personalUnread,
    profiles,
    qqRecent,
    qqUnread,
    xProactiveMessages,
  ]);

  const filteredBuddies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return buddies;
    return buddies.filter(
      (b) =>
        b.name.toLowerCase().includes(q) ||
        b.role.toLowerCase().includes(q) ||
        b.signature.toLowerCase().includes(q),
    );
  }, [buddies, search]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) => g.title.toLowerCase().includes(q) || g.goal.toLowerCase().includes(q),
    );
  }, [groups, search]);

  const totalUnread = useMemo(() => {
    const buddySum = buddies.reduce((acc, b) => acc + (b.unreadCount || 0), 0);
    const waitingGroups = groups.filter((g) => g.status === 'waiting_user').length;
    return buddySum + waitingGroups;
  }, [buddies, groups]);

  const openBuddyChat = (buddy: BuddyItem) => {
    acknowledgeOpenedBot(buddy.id);
    if (buddy.id === 'builtin-personal') setPersonalUnread(0);
    if (buddy.id?.startsWith('channel-qq')) setQqUnread(prev=>({...prev,[buddy.id]:0}));
    useImChatStore.getState().openTab({
      botId: buddy.id,
      agentId: buddy.agentId,
      channel: buddy.channel,
      botName: buddy.name,
      avatar: buddy.avatar,
      role: buddy.role,
      signature: buddy.signature,
      scene: buddy.scene,
      lastPreview: buddy.signature,
      lastTime: buddy.lastTime ?? Date.now(),
    });
    openApp('im-chat', {
      botId: buddy.id,
      agentId: buddy.agentId,
      channel: buddy.channel,
      botName: buddy.name,
      avatar: buddy.avatar,
      role: buddy.role,
      signature: buddy.signature,
      scene: buddy.scene,
      windowTitle: `${buddy.avatar.startsWith('https://')?'🐧':buddy.avatar} ${buddy.name}`,
    });
  };

  const openWorkGroup = (g: WorkGroupRecord) => {
    openApp('im-group-chat', {
      groupId: g.id,
      windowTitle: `👥 ${g.title}`,
    });
  };

  const handleDeleteBuddy = async (e: React.MouseEvent, buddy: BuddyItem) => {
    e.stopPropagation();
    if (!buddy.agentId) return;
    if (!window.confirm(`确定删除好友「${buddy.name}」吗？`)) return;
    try {
      await api.removeAgent(buddy.id);
      setAgents((prev) => prev.filter((a) => a.id !== buddy.id));
    } catch {
      // ignore
    }
  };

  // ── 分组管理 ───────────────────────────────────────────────────

  const getBuddyGroupId = useCallback(
    (buddy: BuddyItem): string => {
      const assigned = prefs.assignments[buddy.id];
      if (assigned && prefs.groups.some((g) => g.id === assigned)) return assigned;
      return buddy.defaultGroupId;
    },
    [prefs.assignments, prefs.groups],
  );

  const handleCreateCustomGroup = () => {
    const name = (addingGroupName ?? '').trim();
    if (!name) return;
    const id = `grp-custom-${Date.now()}`;
    updatePrefs((prev) => ({
      ...prev,
      groups: [...prev.groups, { id, name }],
    }));
    setExpandedGroups((prev) => ({ ...prev, [id]: true }));
    setAddingGroupName(null);
    setNavTab('contacts');
  };

  const handleRenameCustomGroup = (groupId: string) => {
    const name = renameGroupText.trim();
    if (!name) {
      setRenamingGroupId(null);
      return;
    }
    updatePrefs((prev) => ({
      ...prev,
      groups: prev.groups.map((g) => (g.id === groupId ? { ...g, name } : g)),
    }));
    setRenamingGroupId(null);
  };

  const handleDeleteCustomGroup = (groupId: string) => {
    updatePrefs((prev) => {
      const nextAssignments = { ...prev.assignments };
      for (const [bid, gid] of Object.entries(nextAssignments)) {
        if (gid === groupId) delete nextAssignments[bid];
      }
      return {
        ...prev,
        groups: prev.groups.filter((g) => g.id !== groupId),
        assignments: nextAssignments,
      };
    });
  };

  const handleMoveBuddyToGroup = (buddyId: string, groupId: string) => {
    updatePrefs((prev) => ({
      ...prev,
      assignments: { ...prev.assignments, [buddyId]: groupId },
    }));
    setMovingBuddyId(null);
  };

  // ── AI 对话式创建好友 ───────────────────────────────────────────

  const resetCreator = () => {
    setCreatorInput('');
    setDraft(null);
    setShowManualEdit(false);
    setCreatorMessages([]);
    setCreatorError(null);
  };

  const handleGenerateDraft = async (overrideText?: string) => {
    const text = (overrideText ?? creatorInput).trim();
    if (!text || generating) return;
    setCreatorError(null);
    setGenerating(true);
    setCreatorInput('');
    setCreatorMessages((prev) => [...prev, { role: 'user', content: text }]);
    try {
      const res = await api.generateAgentDraft({
        description: text,
        currentDraft: draft
          ? {
              name: draft.name,
              avatar: draft.avatar,
              role: draft.role,
              signature: draft.signature,
              systemPrompt: draft.systemPrompt,
              toolNames: draft.toolNames,
              greeting: draft.greeting,
            }
          : undefined,
      });
      setDraft(res.draft);
      setCreatorMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.draft.assistantNote || `已为你生成好友「${res.draft.name}」，可以直接添加或继续告诉我怎么改。`,
        },
      ]);
    } catch (err) {
      setCreatorError(err instanceof Error ? err.message : '生成失败，请重试');
    } finally {
      setGenerating(false);
    }
  };

  const handleConfirmCreateBot = async () => {
    if (!draft || savingBot) return;
    setSavingBot(true);
    setCreatorError(null);
    try {
      const res = await api.createAgent({
        name: draft.name.trim() || '新好友',
        system_prompt: draft.systemPrompt.trim() || `你是${draft.name}，用户的专属好友助手。`,
        role: draft.role.trim() || undefined,
        tool_names: draft.toolNames,
        avatar: draft.avatar.trim() || '🤖',
        signature: draft.signature.trim() || undefined,
        greeting: draft.greeting.trim() || undefined,
      });
      const created = res.agent;
      setAgents((prev) => [...prev, created]);
      window.dispatchEvent(new Event('x:im-agents-changed'));
      setCreatorOpen(false);
      resetCreator();
      openBuddyChat({
        id: created.id,
        name: created.name,
        avatar: created.avatar || '🤖',
        role: created.role || 'Bot 好友',
        signature: created.signature || created.role || '',
        defaultGroupId: 'grp-friends',
        scene: 'normal_chat',
        agentId: created.id,
        systemPrompt: created.systemPrompt,
        toolNames: created.toolNames,
        greeting: created.greeting,
      });
    } catch (err) {
      setCreatorError(err instanceof Error ? err.message : '创建好友失败');
    } finally {
      setSavingBot(false);
    }
  };

  const handleCreateWorkGroup = async () => {
    const goal = groupGoal.trim();
    if (!goal || creatingGroup) return;
    setCreatingGroup(true);
    try {
      const res = await api.createWorkGroup({ goal });
      setGroups((prev) => [res.group, ...prev.filter((x) => x.id !== res.group.id)]);
      setGroupGoal('');
      setGroupCreatorOpen(false);
      openWorkGroup(res.group);
    } catch {
      // ignore
    } finally {
      setCreatingGroup(false);
    }
  };

  // 统一消息列表（融合好友 + 群聊，类似 QQ NT 首页）
  const recentFeed = useMemo(() => {
    type FeedEntry =
      | { kind: 'buddy'; id: string; sortTs: number; buddy: BuddyItem }
      | { kind: 'group'; id: string; sortTs: number; group: WorkGroupRecord };
    const items: FeedEntry[] = [
      ...filteredBuddies.map((b) => ({
        kind: 'buddy' as const,
        id: b.id,
        sortTs: (b.unreadCount ? 10_000_000_000_000 : 0) + (b.lastTime ?? 0),
        buddy: b,
      })),
      ...filteredGroups.map((g) => ({
        kind: 'group' as const,
        id: g.id,
        sortTs: (g.status === 'waiting_user' ? 10_000_000_000_000 : 0) + g.updatedAt,
        group: g,
      })),
    ];
    return items.sort((a, b) => b.sortTs - a.sortTs);
  }, [filteredBuddies, filteredGroups]);

  return (
    <div className="h-full flex flex-col bg-[#19191b] text-[#e5e5e7] select-none relative overflow-hidden">
      {qqOpen && <QQAccounts accounts={profiles} refresh={loadAll} close={()=>setQqOpen(false)} />}
      {/* 顶部 macOS QQ NT 个人资料区 */}
      <div className="px-3.5 pt-3 pb-2.5 bg-[#19191b]">
        <div className="flex items-center gap-3">
          <div className="relative shrink-0">
            <div className="w-12 h-12 rounded-full bg-gradient-to-br from-sky-500/40 via-indigo-500/30 to-amber-400/30 border border-white/15 flex items-center justify-center text-2xl shadow-inner">
              🧑‍🚀
            </div>
            <button
              type="button"
              onClick={() => {
                const order: PresenceStatus[] = ['online', 'busy', 'dnd'];
                const next = order[(order.indexOf(presence) + 1) % order.length]!;
                void handlePresenceChange(next);
              }}
              title={`当前状态：${PRESENCE_META[presence].label}（点击切换，勿扰暂停主动打扰）`}
              className={`absolute bottom-0 right-0 w-3.5 h-3.5 rounded-full border-2 border-[#19191b] ${PRESENCE_META[presence].dot} cursor-pointer`}
            />
          </div>

          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[15px] font-semibold tracking-tight text-white truncate">我的桌面</span>
              <span title={presence === 'dnd' ? '勿扰模式' : '个人助理云端在线'} className="text-zinc-400">
                <Cloud size={15} className={presence === 'dnd' ? 'opacity-40' : 'text-zinc-300'} />
              </span>
            </div>

            {editingSignature ? (
              <input
                autoFocus
                type="text"
                value={sigDraft}
                onChange={(e) => setSigDraft(e.target.value)}
                onBlur={() => {
                  updatePrefs((p) => ({ ...p, signature: sigDraft.trim() || '明天会更好' }));
                  setEditingSignature(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    updatePrefs((p) => ({ ...p, signature: sigDraft.trim() || '明天会更好' }));
                    setEditingSignature(false);
                  }
                }}
                className="w-full bg-white/10 rounded px-1.5 py-0.5 text-[11px] text-zinc-200 outline-none mt-0.5"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSigDraft(prefs.signature);
                  setEditingSignature(true);
                }}
                className="text-[11px] text-zinc-400 hover:text-zinc-200 truncate block max-w-full text-left mt-0.5"
                title="点击编辑个性签名"
              >
                {presence === 'dnd' ? '勿扰中 · 已暂停非紧急提醒' : prefs.signature}
              </button>
            )}

            {/* 签名下方一排 QQ 快捷小图标 */}
            <div className="flex items-center gap-3 mt-1.5 text-zinc-400">
              <button type="button" title="邮件" onClick={() => openApp('email')} className="hover:text-white transition-colors">
                <Mail size={13} />
              </button>
              <button type="button" title="文件管理" onClick={() => openApp('file-manager')} className="hover:text-white transition-colors">
                <FolderOpen size={13} />
              </button>
              <button type="button" title="个人助理主动设置" onClick={() => openApp('settings')} className="hover:text-white transition-colors">
                <Star size={13} />
              </button>
            </div>
          </div>
        </div>

        {/* 搜索栏 + 右侧独立 '+' 按钮（完全对齐 QQ NT） */}
        <div className="mt-3 flex items-center gap-2 relative">
          <div className="flex-1 flex items-center gap-1.5 px-2.5 h-8 rounded-lg bg-[#262629] border border-white/[0.04]">
            <Search size={13} className="text-zinc-400 shrink-0" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索"
              className="flex-1 bg-transparent outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')} className="text-zinc-400 hover:text-white">
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setPlusMenuOpen((v) => !v)}
            title="添加好友 / 新建分组 / 主管拉群"
            className="w-8 h-8 rounded-lg bg-[#262629] hover:bg-[#323236] border border-white/[0.04] flex items-center justify-center text-zinc-300 shrink-0 transition-colors"
          >
            <Plus size={15} />
          </button>

          {plusMenuOpen && (
            <div
              className="absolute right-0 top-9 z-30 w-40 rounded-xl bg-[#26262a] border border-white/10 shadow-2xl py-1 text-xs"
              onMouseLeave={() => setPlusMenuOpen(false)}
            >
              <button className="w-full px-3 py-2 text-left hover:bg-white/10" onClick={()=>{setPlusMenuOpen(false);setQqOpen(true)}}>🐧 添加 / 管理 QQ 渠道</button>
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  resetCreator();
                  setCreatorOpen(true);
                }}
                className="w-full px-3 py-2 text-left hover:bg-white/10 flex items-center gap-2 text-zinc-100"
              >
                <UserPlus size={13} className="text-sky-400" />
                AI 创建 Bot 好友
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setNavTab('contacts');
                  setAddingGroupName('');
                }}
                className="w-full px-3 py-2 text-left hover:bg-white/10 flex items-center gap-2 text-zinc-100"
              >
                <FolderPlus size={13} className="text-emerald-400" />
                新建好友分组
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlusMenuOpen(false);
                  setGroupCreatorOpen(true);
                }}
                className="w-full px-3 py-2 text-left hover:bg-white/10 flex items-center gap-2 text-zinc-100"
              >
                <Users size={13} className="text-indigo-400" />
                让主管拉群干活
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 主体：左侧 44px QQ NT 竖向导航栏 + 右侧列表区 */}
      <div className="flex-1 flex min-h-0 border-t border-white/[0.06]">
        {/* 左侧竖向导航条 */}
        <div className="w-11 shrink-0 bg-[#161618] border-r border-white/[0.05] flex flex-col items-center py-2.5 gap-3">
          <button
            type="button"
            onClick={() => setNavTab('messages')}
            title="消息"
            className={`relative w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
              navTab === 'messages' ? 'text-[#0099ff] bg-[#0099ff]/12' : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/5'
            }`}
          >
            <MessageCircle size={18} />
            {totalUnread > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-[#f43f5e] text-white text-[9px] font-semibold flex items-center justify-center">
                {totalUnread > 99 ? '99+' : totalUnread}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setNavTab('contacts')}
            title="好友分组"
            className={`w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
              navTab === 'contacts' ? 'text-[#0099ff] bg-[#0099ff]/12' : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/5'
            }`}
          >
            <User size={18} />
          </button>

          <button
            type="button"
            onClick={() => setNavTab('groups')}
            title="项目群聊"
            className={`relative w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
              navTab === 'groups' ? 'text-[#0099ff] bg-[#0099ff]/12' : 'text-zinc-400 hover:text-zinc-200 hover:bg-white/5'
            }`}
          >
            <Users size={18} />
            {groups.some((g) => g.status === 'waiting_user') && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            )}
          </button>

          <div className="mt-auto flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={() => openApp('settings')}
              title="个人助理与系统设置"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-zinc-200 hover:bg-white/5"
            >
              <Settings size={17} />
            </button>
          </div>
        </div>

        {/* 右侧列表区 */}
        <div className="flex-1 overflow-y-auto bg-[#1b1b1d] px-1.5 py-1.5">
          {/* ── TAB 1：消息列表（对齐 QQ NT 主屏风格） ── */}
          {navTab === 'messages' && (
            <div className="space-y-0.5">
              {loading ? (
                <div className="py-8 text-center text-[11px] text-zinc-500">加载中…</div>
              ) : (
                recentFeed.map((entry) => {
                  if (entry.kind === 'buddy') {
                    const b = entry.buddy;
                    const botStream = streamingByBot[b.id];
                    const isStreaming = Boolean(botStream?.sending);
                    return (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => openBuddyChat(b)}
                        className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg hover:bg-white/[0.06] active:bg-white/[0.09] transition-colors text-left"
                      >
                        <div className="relative shrink-0">
                          <div
                            data-im-avatar={b.id}
                            data-flashing={flashingByBot[b.id] ? 'true' : undefined}
                            className={`w-10 h-10 rounded-full bg-[#2a2a2e] border border-white/[0.06] flex items-center justify-center text-lg ${
                              flashingByBot[b.id] ? 'im-avatar-flash' : ''
                            }`}
                          >
                            {b.channel==='qq'?qqAvatar(b.avatar):b.avatar}
                          </div>
                          <span
                            className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-[#1b1b1d] ${
                              isStreaming
                                ? 'bg-[#0099ff] animate-pulse'
                                : b.online === false
                                  ? 'bg-zinc-500'
                                  : 'bg-[#22c55e]'
                            }`}
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="text-[13px] font-medium text-zinc-100 truncate">{b.name}</span>
                              {b.isBotBadge && (
                                <Bot size={12} className="text-[#0099ff] shrink-0" />
                              )}
                            </div>
                            <span className="text-[10px] text-zinc-500 shrink-0">{formatQQTime(b.lastTime)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-0.5">
                            <span className={`text-[11px] truncate ${isStreaming ? 'text-[#38bdf8] font-medium' : 'text-zinc-400'}`}>
                              {isStreaming
                                ? botStream?.activeTool
                                  ? `${botStream.activeTool}…`
                                  : '正在输出中…'
                                : b.signature}
                            </span>
                            {isStreaming ? (
                              <Loader2 size={12} className="text-[#0099ff] animate-spin shrink-0" />
                            ) : b.unreadCount && b.unreadCount > 0 ? (
                              <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-[#f43f5e] text-white text-[10px] font-semibold flex items-center justify-center">
                                {b.unreadCount > 99 ? '99+' : b.unreadCount}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </button>
                    );
                  }

                  const g = entry.group;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => openWorkGroup(g)}
                      className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg hover:bg-white/[0.06] active:bg-white/[0.09] transition-colors text-left"
                    >
                      <div className="w-10 h-10 rounded-full bg-indigo-500/20 border border-white/[0.06] flex items-center justify-center text-lg shrink-0">
                        👥
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[13px] font-medium text-zinc-100 truncate">{g.title}</span>
                          <span className="text-[10px] text-zinc-500 shrink-0">{formatQQTime(g.updatedAt)}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-0.5">
                          <span className="text-[11px] text-zinc-400 truncate">
                            {g.pendingDecision?.question || g.goal}
                          </span>
                          {g.status === 'waiting_user' ? (
                            <span className="shrink-0 px-1.5 h-[18px] rounded-full bg-amber-500 text-black text-[10px] font-semibold flex items-center">
                              拍板
                            </span>
                          ) : g.status === 'running' ? (
                            <span className="shrink-0 px-1.5 h-[18px] rounded-full bg-zinc-700 text-zinc-200 text-[10px] flex items-center">
                              进行中
                            </span>
                          ) : null}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* ── TAB 2：好友分组（可新建、重命名、删除分组，自由移动好友） ── */}
          {navTab === 'contacts' && (
            <div className="space-y-1">
              {/* 新建分组输入框 */}
              {addingGroupName !== null ? (
                <div className="flex items-center gap-1 px-1.5 py-1 bg-[#26262a] rounded-lg">
                  <input
                    autoFocus
                    type="text"
                    value={addingGroupName}
                    onChange={(e) => setAddingGroupName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleCreateCustomGroup();
                      if (e.key === 'Escape') setAddingGroupName(null);
                    }}
                    placeholder="输入新分组名称…"
                    className="flex-1 bg-transparent outline-none text-xs text-zinc-100 px-1"
                  />
                  <button
                    type="button"
                    onClick={handleCreateCustomGroup}
                    className="px-2 py-0.5 rounded bg-[#0099ff] text-white text-[11px]"
                  >
                    创建
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddingGroupName(null)}
                    className="p-0.5 text-zinc-400 hover:text-white"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between px-2 py-1 text-[11px] text-zinc-400">
                  <span>好友分组</span>
                  <button
                    type="button"
                    onClick={() => setAddingGroupName('')}
                    className="inline-flex items-center gap-1 text-[#0099ff] hover:underline"
                  >
                    <FolderPlus size={11} />
                    新建分组
                  </button>
                </div>
              )}

              {prefs.groups.map((grp) => {
                const members = filteredBuddies.filter((b) => getBuddyGroupId(b) === grp.id);
                const onlineCount = members.filter((b) => b.online !== false).length;
                const isOpen = expandedGroups[grp.id] ?? true;

                return (
                  <div key={grp.id}>
                    <div className="flex items-center gap-1 px-1.5 py-1.5 rounded-md hover:bg-white/[0.04] group">
                      <button
                        type="button"
                        onClick={() => setExpandedGroups((prev) => ({ ...prev, [grp.id]: !isOpen }))}
                        className="flex items-center gap-1 flex-1 min-w-0 text-left"
                      >
                        {isOpen ? (
                          <ChevronDown size={13} className="text-zinc-500 shrink-0" />
                        ) : (
                          <ChevronRight size={13} className="text-zinc-500 shrink-0" />
                        )}
                        {renamingGroupId === grp.id ? (
                          <input
                            autoFocus
                            type="text"
                            value={renameGroupText}
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => setRenameGroupText(e.target.value)}
                            onBlur={() => handleRenameCustomGroup(grp.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleRenameCustomGroup(grp.id);
                            }}
                            className="bg-white/10 rounded px-1.5 py-0.5 text-xs text-white outline-none w-28"
                          />
                        ) : (
                          <span className="text-xs font-medium text-zinc-200 truncate">{grp.name}</span>
                        )}
                      </button>
                      <span className="text-[10px] text-zinc-500 shrink-0">
                        {onlineCount}/{members.length}
                      </span>
                      <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity">
                        <button
                          type="button"
                          title="重命名分组"
                          onClick={() => {
                            setRenamingGroupId(grp.id);
                            setRenameGroupText(grp.name);
                          }}
                          className="p-0.5 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
                        >
                          <Pencil size={10} />
                        </button>
                        {!grp.builtIn && (
                          <button
                            type="button"
                            title="删除分组（好友移回默认组）"
                            onClick={() => handleDeleteCustomGroup(grp.id)}
                            className="p-0.5 rounded hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
                          >
                            <Trash2 size={10} />
                          </button>
                        )}
                      </div>
                    </div>

                    {isOpen && (
                      <div className="space-y-0.5 pl-1 mt-0.5">
                        {members.length === 0 ? (
                          <div className="px-4 py-1.5 text-[10px] text-zinc-600">暂无好友</div>
                        ) : (
                          members.map((b) => (
                            <div
                              key={b.id}
                              onClick={() => openBuddyChat(b)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') openBuddyChat(b);
                              }}
                              className="relative flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-white/[0.06] transition-colors cursor-pointer group/item"
                            >
                              <div className="relative shrink-0">
                                <div
                                  data-im-avatar={b.id}
                                  data-flashing={flashingByBot[b.id] ? 'true' : undefined}
                                  className={`w-8 h-8 rounded-full bg-[#2a2a2e] border border-white/[0.06] flex items-center justify-center text-base ${
                                    flashingByBot[b.id] ? 'im-avatar-flash' : ''
                                  }`}
                                >
                                  {b.channel==='qq'?qqAvatar(b.avatar):b.avatar}
                                </div>
                                <span
                                  className={`absolute bottom-0 right-0 w-2 h-2 rounded-full border-2 border-[#1b1b1d] ${
                                    b.online === false ? 'bg-zinc-500' : 'bg-[#22c55e]'
                                  }`}
                                />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1">
                                  <span className="text-xs font-medium text-zinc-100 truncate">{b.name}</span>
                                  {b.isBotBadge && <Bot size={11} className="text-[#0099ff] shrink-0" />}
                                </div>
                                <div className="text-[10px] text-zinc-500 truncate">{b.signature}</div>
                              </div>

                              {/* 悬浮操作：移动分组 / 删除 */}
                              <div
                                className="opacity-0 group-hover/item:opacity-100 flex items-center gap-0.5 shrink-0"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  title="移动到其他分组"
                                  onClick={() => setMovingBuddyId((cur) => (cur === b.id ? null : b.id))}
                                  className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
                                >
                                  <MoreHorizontal size={12} />
                                </button>
                                {b.agentId && (
                                  <button
                                    type="button"
                                    title="删除好友"
                                    onClick={(e) => void handleDeleteBuddy(e, b)}
                                    className="p-1 rounded hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300"
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                )}
                              </div>

                              {movingBuddyId === b.id && (
                                <div
                                  className="absolute right-2 top-9 z-30 w-36 rounded-lg bg-[#26262a] border border-white/10 shadow-xl py-1 text-[11px]"
                                  onClick={(e) => e.stopPropagation()}
                                  onMouseLeave={() => setMovingBuddyId(null)}
                                >
                                  <div className="px-2.5 py-1 text-[10px] text-zinc-500">移动到分组</div>
                                  {prefs.groups.map((targetG) => (
                                    <button
                                      key={targetG.id}
                                      type="button"
                                      onClick={() => handleMoveBuddyToGroup(b.id, targetG.id)}
                                      className={`w-full px-2.5 py-1.5 text-left hover:bg-white/10 truncate ${
                                        getBuddyGroupId(b) === targetG.id ? 'text-[#0099ff] font-medium' : 'text-zinc-200'
                                      }`}
                                    >
                                      {targetG.name}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* ── TAB 3：项目群聊（主管带队） ── */}
          {navTab === 'groups' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between px-2 py-1 text-[11px] text-zinc-400">
                <span>项目群聊 ({filteredGroups.length})</span>
                <button
                  type="button"
                  onClick={() => setGroupCreatorOpen(true)}
                  className="inline-flex items-center gap-1 text-[#0099ff] hover:underline"
                >
                  <Plus size={11} />
                  主管拉群
                </button>
              </div>
              {filteredGroups.length === 0 ? (
                <div className="mx-1 my-4 p-4 rounded-xl border border-dashed border-white/10 text-center space-y-2">
                  <div className="text-[11px] text-zinc-400">还没有项目群聊</div>
                  <button
                    type="button"
                    onClick={() => setGroupCreatorOpen(true)}
                    className="px-3 py-1.5 rounded-lg bg-[#0099ff]/20 hover:bg-[#0099ff]/30 text-[#0099ff] text-[11px] font-medium"
                  >
                    让 X 主管拉群干活
                  </button>
                </div>
              ) : (
                filteredGroups.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    onClick={() => openWorkGroup(g)}
                    className="w-full flex items-center gap-2.5 px-2 py-2 rounded-lg hover:bg-white/[0.06] text-left"
                  >
                    <div className="w-9 h-9 rounded-full bg-indigo-500/20 flex items-center justify-center text-base shrink-0">
                      👥
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium text-zinc-100 truncate">{g.title}</span>
                        <span className="text-[10px] text-zinc-500 shrink-0">{formatQQTime(g.updatedAt)}</span>
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate mt-0.5">
                        {g.pendingDecision?.question || g.goal}
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* AI 对话式创建好友抽屉 */}
      {creatorOpen && (
        <div className="absolute inset-0 z-30 bg-[#19191b]/98 backdrop-blur-xl flex flex-col animate-fade-in">
          <div className="px-3 py-2.5 border-b border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <Sparkles size={14} className="text-[#0099ff]" />
              <span className="text-xs font-semibold">AI 对话创建 Bot 好友</span>
            </div>
            <button type="button" onClick={() => setCreatorOpen(false)} className="p-1 rounded hover:bg-white/10 text-zinc-400">
              <X size={14} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
            {creatorMessages.length === 0 && !draft && (
              <div className="space-y-2.5">
                <div className="text-[11px] text-zinc-400 leading-relaxed">
                  不用手动填表！直接告诉我你想要一个什么样的好友（性格、专长、说话风格），AI 会自动帮你填好昵称、头像、人设、工具和开场白。
                </div>
                <div className="space-y-1.5">
                  <div className="text-[10px] text-zinc-500">试试这样说：</div>
                  {INSPIRATION_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => void handleGenerateDraft(chip)}
                      className="w-full text-left px-2.5 py-2 rounded-lg bg-[#26262a] hover:bg-[#303036] border border-white/[0.06] text-[11px] text-zinc-200 transition-colors"
                    >
                      “{chip}”
                    </button>
                  ))}
                </div>
              </div>
            )}

            {creatorMessages.map((m, idx) => (
              <div key={idx} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`max-w-[88%] px-2.5 py-1.5 rounded-xl text-[11px] leading-relaxed ${
                    m.role === 'user' ? 'bg-[#0099ff] text-white' : 'bg-[#2a2a2e] text-zinc-200'
                  }`}
                >
                  {m.content}
                </div>
              </div>
            ))}

            {generating && (
              <div className="flex items-center gap-1.5 text-[11px] text-[#0099ff]">
                <Loader2 size={12} className="animate-spin" />
                <span>AI 正在为你设计好友档案…</span>
              </div>
            )}

            {creatorError && (
              <div className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-300 text-[11px]">{creatorError}</div>
            )}

            {draft && (
              <div className="rounded-xl border border-[#0099ff]/30 bg-[#232327] p-3 space-y-2.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-full bg-[#2f2f35] flex items-center justify-center text-xl shrink-0">
                    {draft.avatar}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-white truncate">{draft.name}</span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#0099ff]/20 text-[#38bdf8] truncate">
                        {draft.role}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate mt-0.5">{draft.signature}</div>
                  </div>
                </div>

                <div className="text-[11px] bg-black/25 rounded-lg p-2 text-zinc-300">
                  <span className="text-zinc-500">开场白：</span>
                  {draft.greeting}
                </div>

                {draft.toolNames.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {draft.toolNames.map((t) => (
                      <span key={t} className="text-[10px] px-1.5 py-0.5 rounded bg-white/10 text-zinc-300">
                        {t}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={() => setShowManualEdit((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white"
                  >
                    <SlidersHorizontal size={11} />
                    {showManualEdit ? '收起微调' : '手动微调'}
                  </button>
                  <button
                    type="button"
                    disabled={savingBot}
                    onClick={() => void handleConfirmCreateBot()}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#0099ff] hover:bg-[#0088ee] text-white text-[11px] font-medium disabled:opacity-50"
                  >
                    <MessageSquarePlus size={12} />
                    {savingBot ? '添加中…' : '加为好友并开聊'}
                  </button>
                </div>

                {showManualEdit && (
                  <div className="pt-2 border-t border-white/10 space-y-2">
                    <div className="grid grid-cols-4 gap-1.5">
                      <input
                        type="text"
                        value={draft.avatar}
                        onChange={(e) => setDraft({ ...draft, avatar: e.target.value })}
                        placeholder="头像"
                        className="col-span-1 bg-black/30 border border-white/10 rounded px-2 py-1 text-center text-xs"
                      />
                      <input
                        type="text"
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        placeholder="昵称"
                        className="col-span-3 bg-black/30 border border-white/10 rounded px-2 py-1 text-xs"
                      />
                    </div>
                    <input
                      type="text"
                      value={draft.role}
                      onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                      placeholder="角色定位"
                      className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-xs"
                    />
                    <input
                      type="text"
                      value={draft.signature}
                      onChange={(e) => setDraft({ ...draft, signature: e.target.value })}
                      placeholder="个性签名"
                      className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-xs"
                    />
                    <input
                      type="text"
                      value={draft.greeting}
                      onChange={(e) => setDraft({ ...draft, greeting: e.target.value })}
                      placeholder="首句开场白"
                      className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-xs"
                    />
                    <textarea
                      rows={4}
                      value={draft.systemPrompt}
                      onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                      placeholder="系统提示词"
                      className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] resize-none"
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="p-2.5 border-t border-white/10 bg-[#161618] flex items-center gap-1.5">
            <input
              type="text"
              value={creatorInput}
              onChange={(e) => setCreatorInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void handleGenerateDraft();
              }}
              placeholder={draft ? '告诉 AI 怎么改，如：语气更幽默一点…' : '描述你想创建的 Bot 好友…'}
              className="flex-1 bg-[#26262a] border border-white/[0.06] rounded-lg px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-zinc-500"
            />
            <button
              type="button"
              disabled={generating || !creatorInput.trim()}
              onClick={() => void handleGenerateDraft()}
              className="p-2 rounded-lg bg-[#0099ff] hover:bg-[#0088ee] text-white disabled:opacity-40"
            >
              <Send size={13} />
            </button>
          </div>
        </div>
      )}

      {/* 一句话让主管拉群抽屉 */}
      {groupCreatorOpen && (
        <div className="absolute inset-0 z-30 bg-[#19191b]/98 backdrop-blur-xl flex flex-col p-3.5 justify-between animate-fade-in">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Users size={14} className="text-[#0099ff]" />
                <span className="text-xs font-semibold">让 X 主管拉群干活</span>
              </div>
              <button
                type="button"
                onClick={() => setGroupCreatorOpen(false)}
                className="p-1 rounded hover:bg-white/10 text-zinc-400"
              >
                <X size={14} />
              </button>
            </div>
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              说一下你想完成的目标，🧠 X 主管会自动挑选合适的 Bot 好友拉进群里分工干活；Bot 有疑问由主管在群里解答，遇到需要你拍板的决策会自动暂停并通过 QQ / 邮件通知你。
            </p>
            <textarea
              rows={4}
              value={groupGoal}
              onChange={(e) => setGroupGoal(e.target.value)}
              placeholder="例如：调研 3 个竞品的定价模式，设计我们的新版订阅方案并准备上线清单…"
              className="w-full bg-[#26262a] border border-white/[0.08] rounded-xl p-2.5 text-xs text-white outline-none resize-none placeholder:text-zinc-500 focus:border-[#0099ff]/60"
            />
          </div>
          <button
            type="button"
            disabled={creatingGroup || !groupGoal.trim()}
            onClick={() => void handleCreateWorkGroup()}
            className="w-full py-2 rounded-xl bg-[#0099ff] hover:bg-[#0088ee] text-white text-xs font-medium disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
          >
            {creatingGroup ? <Loader2 size={13} className="animate-spin" /> : <Users size={13} />}
            {creatingGroup ? '正在拉群分工…' : '立即拉群并开始干活'}
          </button>
        </div>
      )}
    </div>
  );
}

export default IMApp;
