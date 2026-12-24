import {qqAvatar} from './QQAccounts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/utils/api';
import { useLLMConfigStore } from '@/store/llmConfigStore';
import { useDesktopStore } from '@/store/desktopStore';
import {
  abortBotStream,
  setBotAbortController,
  useImChatStore,
  type AttachedFileItem,
  type ChatBubble,
} from '@/store/imChatStore';
import { ExecutionProgress } from '@/components/shared/ExecutionProgress';
import { describeCall } from '@/components/shared/toolPresentation';
import { MarkdownContent, MarkdownWithThink, ToolCallBlock, UserMessageContent, formatMessageWithSkills, type SkillMetaLite } from '@/components/shared';
import { CommandPalette, type Command } from './ChatApp/CommandPalette';
import { BotCapabilitiesDrawer } from './BotCapabilitiesDrawer';
import { acknowledgeOpenedBot, clearBotFlashIfViewing, notifyIncomingBotMessage } from '@/utils/imBotAttention';
import { applyBotToolEvent, botToolCalls, finishRunningToolSteps } from '@/utils/imToolSteps';
import {
  Bot,
  Download,
  FileText,
  Film,
  ImagePlus,
  Loader2,
  MoreHorizontal,
  Music,
  Paperclip,
  Plus,
  RefreshCw,
  Search,
  Send,
  Smile,
  Square,
  Wand2,
  X,
} from 'lucide-react';

interface Props {
  windowId: string;
  metadata?: Record<string, unknown>;
}

function formatToolLabel(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('web_search') || n.includes('web.search') || n === 'search') return '联网搜索';
  if (n.includes('web.fetch') || n.includes('http.')) return '抓取网页';
  if (n.includes('memory')) return '检索长期记忆';
  if (n.includes('capability.search') || n.includes('capability.load')) return '加载扩展能力';
  if (n.startsWith('file.') || n.startsWith('fs.')) return '处理文件';
  if (n.startsWith('shell.')) return '执行终端命令';
  if (n.startsWith('node.')) return '调度远程节点';
  if (n.includes('email')) return '处理邮件';
  if (n.includes('schedule') || n.includes('reminder')) return '设置提醒/日程';
  if (n.includes('work_group')) return '拉起协作群聊';
  return '使用工具';
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v)$/i;

function resolveMediaUrl(srcOrPath: string): string {
  if (!srcOrPath) return '';
  if (/^(https?:|data:|blob:|\/api\/)/.test(srcOrPath)) return srcOrPath;
  return `/api/fs/read-binary?path=${encodeURIComponent(srcOrPath)}`;
}

function resolveDownloadUrl(path: string): string {
  if (/^(https?:|data:|blob:|\/api\/)/.test(path)) return path;
  return `/api/fs/download?path=${encodeURIComponent(path)}`;
}

function formatShortTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function BotChatWindowApp({ windowId, metadata }: Props) {
  const tabs = useImChatStore((s) => s.tabs);
  const activeBotId = useImChatStore((s) => s.activeBotId);
  const messagesByBot = useImChatStore((s) => s.messagesByBot);
  const loadedBots = useImChatStore((s) => s.loadedBots);
  const streamingByBot = useImChatStore((s) => s.streamingByBot);
  const openTab = useImChatStore((s) => s.openTab);
  const setActiveBot = useImChatStore((s) => s.setActiveBot);
  const closeTab = useImChatStore((s) => s.closeTab);
  const updateTabMeta = useImChatStore((s) => s.updateTabMeta);
  const setBotMessages = useImChatStore((s) => s.setBotMessages);
  const markBotLoaded = useImChatStore((s) => s.markBotLoaded);
  const setBotStreaming = useImChatStore((s) => s.setBotStreaming);
  const incrementTabUnreadIfInactive = useImChatStore((s) => s.incrementTabUnreadIfInactive);

  const closeWindow = useDesktopStore((s) => s.closeWindow);
  const openApp = useDesktopStore((s) => s.openApp);
  const windows = useDesktopStore((s) => s.windows);

  // 确保首次通过 metadata 打开时写入 tab 列表
  useEffect(() => {
    const metaBotId = typeof metadata?.botId === 'string' ? metadata.botId : '';
    if (!metaBotId) return;
    const exists = useImChatStore.getState().tabs.some((t) => t.botId === metaBotId);
    if (!exists) {
      openTab({
        botId: metaBotId,
        agentId: typeof metadata?.agentId === 'string' ? metadata.agentId : undefined,
        channel: metadata?.channel === 'qq' ? 'qq' : undefined,
        botName: String(metadata?.botName ?? 'Bot 好友'),
        avatar: String(metadata?.avatar ?? '🤖'),
        role: String(metadata?.role ?? 'Bot 好友'),
        signature: String(metadata?.signature ?? ''),
        scene: (metadata?.scene === 'x_direct' ? 'x_direct' : 'normal_chat') as 'normal_chat' | 'x_direct',
        sessionId: typeof metadata?.sessionId === 'string' ? metadata.sessionId : undefined,
      });
    }
  }, [metadata, openTab]);

  useEffect(() => {
    clearBotFlashIfViewing(activeBotId);
  }, [activeBotId, windows]);

  const currentTab = tabs.find((t) => t.botId === activeBotId) ?? tabs[0];
  const botId = currentTab?.botId ?? String(metadata?.botId ?? 'builtin-personal');
  const qqId = botId.startsWith('channel-qq:') ? botId.slice('channel-qq:'.length) : '';
  const channel = currentTab ? currentTab.channel : (metadata?.channel === 'qq' ? 'qq' : undefined);
  const agentId = currentTab?.agentId ?? (typeof metadata?.agentId === 'string' ? metadata.agentId : undefined);
  const botName = currentTab?.botName ?? String(metadata?.botName ?? 'Bot 好友');
  const avatar = currentTab?.avatar ?? String(metadata?.avatar ?? '🤖');
  const role = currentTab?.role ?? String(metadata?.role ?? 'Bot 好友');
  const signature = currentTab?.signature ?? String(metadata?.signature ?? '');
  const scene = currentTab?.scene ?? ((metadata?.scene === 'x_direct' ? 'x_direct' : 'normal_chat') as 'normal_chat' | 'x_direct');

  const llmConfig = useLLMConfigStore((s) => s.llmConfig);
  const [sidebarSearch, setSidebarSearch] = useState('');

  const [sessionId, setSessionId] = useState<string | null>(
    currentTab?.sessionId ?? (typeof metadata?.sessionId === 'string' ? metadata.sessionId : null),
  );
  const messages = messagesByBot[botId] ?? [];
  const streamStatus = streamingByBot[botId] ?? { sending: false, activeTool: null };
  const sending = streamStatus.sending;
  const activeTool = streamStatus.activeTool;

  const setMessages = useCallback(
    (updater: ChatBubble[] | ((prev: ChatBubble[]) => ChatBubble[])) => {
      setBotMessages(botId, updater);
    },
    [botId, setBotMessages],
  );
  const setSending = useCallback(
    (v: boolean) => setBotStreaming(botId, { sending: v }),
    [botId, setBotStreaming],
  );
  const setActiveTool = useCallback(
    (v: string | null) => setBotStreaming(botId, { activeTool: v }),
    [botId, setBotStreaming],
  );

  const [loading, setLoading] = useState(!loadedBots[botId]);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [qqTargetId, setQqTargetId] = useState('');
  const [qqConnected, setQqConnected] = useState(false);
  const [qqConnecting, setQqConnecting] = useState(false);

  // 待发送的媒体、文件与引用技能
  const [pendingImages, setPendingImages] = useState<Array<{ file: File; previewUrl: string }>>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [availableSkills, setAvailableSkills] = useState<SkillMetaLite[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<SkillMetaLite[]>([]);
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const [skillQuery, setSkillQuery] = useState('');
  const [skillMenuPos, setSkillMenuPos] = useState({ top: 0, left: 0 });

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .listSkills()
      .then((list) => {
        if (!cancelled) setAvailableSkills(list ?? []);
      })
      .catch(() => {
        if (!cancelled) setAvailableSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const skillCommands: Command[] = availableSkills.map((s) => ({
    id: `skill:${s.dirName || s.id}`,
    name: `/${s.name || s.dirName || s.id}`,
    description: s.description || s.dirName || s.name,
    icon: <Wand2 size={13} />,
    group: 'skill',
    skill: { id: s.id, name: s.name, dirName: s.dirName || s.id, description: s.description ?? '' },
  }));

  const handleBotInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setInput(val);
    if (channel === 'qq') {
      setSkillMenuOpen(false);
      return;
    }
    const m = val.match(/(?:^|\s)\/([^\s]*)$/);
    if (m && availableSkills.length > 0) {
      setSkillQuery(m[1] ?? '');
      const rect = inputRef.current?.getBoundingClientRect();
      if (rect) {
        const h = 256;
        const gap = 8;
        const top = rect.top >= h + gap ? rect.top - h - 4 : Math.min(rect.bottom + 4, window.innerHeight - h - gap);
        const left = Math.max(gap, Math.min(rect.left, window.innerWidth - 360 - gap));
        setSkillMenuPos({ top: Math.max(gap, top), left });
      }
      setSkillMenuOpen(true);
    } else {
      setSkillMenuOpen(false);
    }
  };

  const handleSkillPick = (cmd: Command) => {
    setSkillMenuOpen(false);
    setSkillQuery('');
    if (cmd.skill) {
      const picked = cmd.skill;
      setInput((prev) => prev.replace(/(^|\s)\/[^\s]*$/, '$1'));
      setSelectedSkills((prev) =>
        prev.some((s) => s.id === picked.id || (s.dirName && s.dirName === picked.dirName)) ? prev : [...prev, picked],
      );
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  };

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      const el = messagesContainerRef.current;
      if (el) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      }
    });
  }, []);

  // 清理预览 URL
  useEffect(() => {
    return () => {
      pendingImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 初始化持久化会话与历史消息（若该 Bot 已加载或正在后台流式输出，则保留实时消息与工具状态不覆盖）
  useEffect(() => {
    let cancelled = false;
    const storeState = useImChatStore.getState();
    const alreadyLoaded = Boolean(storeState.loadedBots[botId]);
    const isCurrentlyStreaming = Boolean(storeState.streamingByBot[botId]?.sending);

    if (currentTab?.sessionId) {
      setSessionId(currentTab.sessionId);
    }

    if (channel==='qq') { setQqTargetId(''); setQqConnected(false); }
    if ((alreadyLoaded && channel!=='qq') || isCurrentlyStreaming) {
      setLoading(false);
      scrollToBottom();
      return;
    }

    (async () => {
      setLoading(true);
      setError(null);
      try {
        if (channel === 'qq') {
          const [st, inbox] = await Promise.all([
            api.getQQStatus(qqId).catch(() => null),
            api.getQQInbox(50,qqId).catch(() => ({ ok: false, messages: [] })),
          ]);
          if (cancelled) return;
          setQqConnected(st?.status === 'connected');
          if (st?.selfOpenid) setQqTargetId(st.selfOpenid);
          const rows = Array.isArray(inbox.messages) ? [...inbox.messages].reverse() : [];
          setBotMessages(
            botId,
            rows.map((m) => ({
              id: m.id,
              role: m.fromId === 'self' ? 'user' : 'assistant',
              content: m.fromId === 'self' ? m.text || '' : `${m.fromName ? `[${m.fromName}] ` : ''}${m.text || ''}`,
            })),
          );
          markBotLoaded(botId);
          return;
        }

        let sid = currentTab?.sessionId ?? null;
        if (!sid && botId === 'builtin-personal') {
          try {
            const pa = await api.personalAgentGetState();
            if (pa.state.dedicatedSessionId) sid = pa.state.dedicatedSessionId;
          } catch {
            // fallback to getOrCreateBotSession
          }
        }
        if (!sid) {
          const res = await api.getOrCreateBotSession(botId);
          sid = res.sessionId;
        }
        if (cancelled) return;
        setSessionId(sid);
        updateTabMeta(botId, { sessionId: sid });

        const [list, history] = await Promise.all([
          api.getChatMessages(sid, 120),
          api.listChatRuns(sid).catch(() => ({ runs: [] })),
        ]);
        const runs = new Map(history.runs.map(run => [run.assistantMessageId, run]));
        if (cancelled) return;
        // 避免在请求期间该 Bot 已开始流式输出而被覆盖
        if (!useImChatStore.getState().streamingByBot[botId]?.sending) {
          setBotMessages(
            botId,
            list
              .filter((m) => m.role === 'user' || m.role === 'assistant')
              .map((m) => ({
                id: m.id,
                role: m.role as 'user' | 'assistant',
                content: m.content,
                executionPlan: runs.get(m.id)?.executionPlan,
                toolCalls: runs.get(m.id)?.toolCalls ?? (Array.isArray(m.toolCalls) ? m.toolCalls : undefined),
                images: Array.isArray(m.images) ? m.images : undefined,
                attachedFiles: Array.isArray(m.attachedFiles) ? m.attachedFiles : undefined,
                createdAt: m.createdAt,
              })),
          );
        }
        markBotLoaded(botId);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '加载对话失败');
      } finally {
        if (!cancelled) {
          setLoading(false);
          scrollToBottom();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [botId, channel, currentTab?.sessionId, markBotLoaded, scrollToBottom, setBotMessages, updateTabMeta]);

  // QQ 渠道实时接收手机 QQ 发来的消息
  useEffect(() => {
    if (channel !== 'qq') return;
    const onQQ = (e: Event) => {
      const m = (e as CustomEvent<{ qqId?:string; isGroup?:boolean; id: string; fromId: string; fromName?: string; text?: string; chatId?: string }>).detail;
      if (!m?.id || (m.qqId||'')!==qqId) return;
      if (!m.isGroup && m.fromId !== 'self' && m.fromId && !qqTargetId) setQqTargetId(m.fromId);
      setMessages((prev) => {
        if (prev.some((x) => x.id === m.id)) return prev;
        return [
          ...prev,
          {
            id: m.id,
            role: m.fromId === 'self' ? 'user' : 'assistant',
            content: m.fromId === 'self' ? m.text || '' : `${m.fromName ? `[${m.fromName}] ` : ''}${m.text || ''}`,
          },
        ];
      });
      scrollToBottom();
    };
    window.addEventListener('x:qq-channel-message', onQQ);
    return () => window.removeEventListener('x:qq-channel-message', onQQ);
  }, [channel, qqId, qqTargetId, scrollToBottom, setMessages]);

  // 实时接收 Personal Agent 或提醒推送到本会话的消息
  useEffect(() => {
    if (!sessionId) return;
    const onReminder = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId?: string; message?: { id: string; content: string } }>).detail;
      if (detail?.sessionId !== sessionId || !detail.message?.content) return;
      setMessages((prev) => {
        if (prev.some((m) => m.id === detail.message!.id)) return prev;
        return [...prev, { id: detail.message!.id, role: 'assistant', content: detail.message!.content }];
      });
      scrollToBottom();
      notifyIncomingBotMessage(botId);
    };
    window.addEventListener('x:reminder-arrived', onReminder);
    return () => window.removeEventListener('x:reminder-arrived', onReminder);
  }, [botId, sessionId, scrollToBottom]);

  const resolveModelSelection = (): { providerId: string; modelId: string } | null => {
    const def = llmConfig?.defaultByModality?.chat;
    if (def?.providerId && def?.modelId) return { providerId: def.providerId, modelId: def.modelId };
    const first = llmConfig?.providers?.[0];
    if (first?.id) {
      return { providerId: first.id, modelId: '__custom__' };
    }
    return null;
  };

  const addImageFiles = (files: FileList | File[]) => {
    const arr = Array.from(files).filter((f) => f.type.startsWith('image/') || IMAGE_EXT.test(f.name));
    if (!arr.length) return;
    setPendingImages((prev) => {
      const remain = Math.max(0, 3 - prev.length);
      const next = arr.slice(0, remain).map((file) => ({
        file,
        previewUrl: URL.createObjectURL(file),
      }));
      return [...prev, ...next];
    });
  };

  const addGeneralFiles = (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (!arr.length) return;
    setPendingFiles((prev) => {
      const remain = Math.max(0, 5 - prev.length);
      return [...prev, ...arr.slice(0, remain)];
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const imgs: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item && item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) imgs.push(f);
      }
    }
    if (imgs.length > 0) {
      e.preventDefault();
      addImageFiles(imgs);
    }
  };

  const uploadMediaToSandbox = async (): Promise<{
    imagePaths: string[];
    attachedFiles: AttachedFileItem[];
  }> => {
    const ts = Date.now();
    const imagePaths: string[] = [];
    const attachedFiles: AttachedFileItem[] = [];

    for (let i = 0; i < pendingImages.length; i++) {
      const file = pendingImages[i]!.file;
      const safeName = file.name.replace(/[/\\:*?"<>|\x00]/g, '_').trim() || `image-${i + 1}.png`;
      const res = await api.uploadFile(file, `图片/对话上传/${ts}-${i + 1}-${safeName}`);
      if (res?.path) imagePaths.push(res.path);
    }
    for (let i = 0; i < pendingFiles.length; i++) {
      const file = pendingFiles[i]!;
      const safeName = file.name.replace(/[/\\:*?"<>|\x00]/g, '_').trim() || `file-${i + 1}`;
      const res = await api.uploadFile(file, `文档/对话上传/${ts}-${i + 1}-${safeName}`);
      if (res?.path) attachedFiles.push({ name: file.name, path: res.path });
    }
    return { imagePaths, attachedFiles };
  };

  const handleSend = async () => {
    const text = input.trim();
    const hasSkills = channel !== 'qq' && selectedSkills.length > 0;
    const hasMedia = pendingImages.length > 0 || pendingFiles.length > 0;
    if ((!text && !hasSkills && !hasMedia) || sending) return;

    if (channel === 'qq') {
      if (!text) return;
      setError(null);
      setInput('');
      setSending(true);
      try {
        const res = await api.qqSendMessage({ qqId, text, targetId: qqTargetId.trim() || undefined });
        if (!res.ok) {
          setError(res.error || 'QQ 发送失败');
        } else if (res.message) {
          setMessages((prev) =>
            prev.some((x) => x.id === res.message!.id)
              ? prev
              : [...prev, { id: res.message!.id, role: 'user', content: res.message!.text || text }],
          );
          scrollToBottom();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'QQ 发送失败');
      } finally {
        setSending(false);
      }
      return;
    }

    if (!sessionId) return;

    const selection = resolveModelSelection();
    if (!selection) {
      setError('尚未配置默认对话大模型，请先在「设置 → 大模型配置」中配置。');
      return;
    }

    setError(null);
    setSending(true);
    setActiveTool(null);

    let imagePaths: string[] = [];
    let attachedFiles: AttachedFileItem[] = [];
    try {
      if (hasMedia) {
        const uploaded = await uploadMediaToSandbox();
        imagePaths = uploaded.imagePaths;
        attachedFiles = uploaded.attachedFiles;
        pendingImages.forEach((img) => URL.revokeObjectURL(img.previewUrl));
        setPendingImages([]);
        setPendingFiles([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '媒体文件上传失败');
      setSending(false);
      return;
    }

    const displayContent =
      (hasSkills ? formatMessageWithSkills(selectedSkills, text) : text) ||
      (imagePaths.length > 0 ? '[图片]' : `[文件] ${attachedFiles.map((f) => f.name).join('、')}`);

    setInput('');
    setSelectedSkills([]);
    setSkillMenuOpen(false);

    const targetBotId = botId;
    const userMsg: ChatBubble = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: displayContent,
      images: imagePaths.length > 0 ? imagePaths : undefined,
      attachedFiles: attachedFiles.length > 0 ? attachedFiles : undefined,
    };
    const assistantId = `a-${Date.now() + 1}`;
    const historyForApi = [...messages, userMsg].slice(-30).map((m) => ({
      role: m.role,
      content: m.content,
    }));

    setBotMessages(targetBotId, (prev) => [...prev, userMsg, { id: assistantId, role: 'assistant', content: '' }]);
    scrollToBottom();

    const controller = new AbortController();
    setBotAbortController(targetBotId, controller);
    const requestId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    try {
      const res = await api.chatAgentStream(
        {
          messages: historyForApi,
          providerId: selection.providerId,
          modelId: selection.modelId,
          scene,
          agentId,
          sessionId,
          requestId,
          referenceImagePaths: imagePaths.length > 0 ? imagePaths : undefined,
          attachedFilePaths: attachedFiles.length > 0 ? attachedFiles.map((f) => f.path) : undefined,
          userMessage: {
            content: displayContent,
            images: imagePaths.length > 0 ? imagePaths : undefined,
            attachedFiles: attachedFiles.length > 0 ? attachedFiles : undefined,
          },
        },
        (ev) => {
          if (ev.type === 'tool_start' && ev.toolName) {
            const { action, target } = describeCall({
              id: ev.id ?? '', toolName: ev.toolName, status: 'running', input: ev.input as Record<string, unknown>,
            }, formatToolLabel(ev.toolName));
            setBotStreaming(targetBotId, { activeTool: action + ' ' + target });
            setBotMessages(targetBotId, (prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, toolSteps: applyBotToolEvent(m.toolSteps ?? [], ev) } : m)),
            );
            if (useImChatStore.getState().activeBotId === targetBotId) scrollToBottom();
          } else if (ev.type === 'tool_complete' || ev.type === 'tool_end' || ev.type === 'tool_error') {
            setBotStreaming(targetBotId, { activeTool: null });
            setBotMessages(targetBotId, (prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, toolSteps: applyBotToolEvent(m.toolSteps ?? [], ev) } : m)),
            );
          }
        },
        {
          signal: controller.signal,
          onPlan: ({ executionPlan }) => {
            setBotMessages(targetBotId, prev => prev.map(m => m.id === assistantId ? { ...m, executionPlan } : m));
          },
          onContentChunk: (chunk) => {
            setBotMessages(targetBotId, (prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: m.content + chunk } : m)),
            );
            if (useImChatStore.getState().activeBotId === targetBotId) scrollToBottom();
          },
        },
      );

      setBotMessages(targetBotId, prev => prev.map(m => m.id === assistantId ? {
        ...m, content: res.content || m.content,
        executionPlan: res.executionPlan ?? m.executionPlan,
        toolCalls: res.toolCalls?.length ? res.toolCalls : undefined,
        toolSteps: res.toolCalls?.length ? undefined : m.toolSteps,
      } : m));
      if (res.content) {
        updateTabMeta(targetBotId, { lastPreview: res.content.slice(0, 36), lastTime: Date.now() });
        incrementTabUnreadIfInactive(targetBotId);
        notifyIncomingBotMessage(targetBotId);
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        const msg = err instanceof Error ? err.message : '发送失败';
        if (useImChatStore.getState().activeBotId === targetBotId) setError(msg);
        setBotMessages(targetBotId, (prev) => prev.filter((m) => !(m.id === assistantId && !m.content && !m.toolSteps?.length && !m.executionPlan?.length)));
      }
    } finally {
      setBotMessages(targetBotId, (prev) =>
        prev.map((m) =>
          m.id === assistantId && m.toolSteps
            ? { ...m, toolSteps: finishRunningToolSteps(m.toolSteps, 'error') }
            : m,
        ),
      );
      setBotAbortController(targetBotId, null);
      setBotStreaming(targetBotId, { sending: false, activeTool: null });
      if (useImChatStore.getState().activeBotId === targetBotId) scrollToBottom();
    }
  };

  const handleStop = () => {
    abortBotStream(botId);
  };

  const renderMediaAttachments = (m: ChatBubble) => {
    const hasImages = Array.isArray(m.images) && m.images.length > 0;
    const hasFiles = Array.isArray(m.attachedFiles) && m.attachedFiles.length > 0;
    if (!hasImages && !hasFiles) return null;

    return (
      <div className="mt-2 space-y-2">
        {hasImages && (
          <div className="flex flex-wrap gap-1.5">
            {m.images!.map((src, idx) => {
              const url = resolveMediaUrl(src);
              return (
                <button
                  key={`${src}-${idx}`}
                  type="button"
                  onClick={() => openApp('image-viewer', { path: src, url })}
                  className="block rounded-lg overflow-hidden border border-white/15 hover:opacity-90 transition-opacity"
                  title="点击查看大图"
                >
                  <img
                    src={url}
                    alt={`图片 ${idx + 1}`}
                    className="max-w-[200px] max-h-[160px] object-cover"
                    loading="lazy"
                  />
                </button>
              );
            })}
          </div>
        )}

        {hasFiles && (
          <div className="space-y-1.5">
            {m.attachedFiles!.map((f, idx) => {
              const mediaUrl = resolveMediaUrl(f.path);
              if (IMAGE_EXT.test(f.name)) {
                return (
                  <button
                    key={`${f.path}-${idx}`}
                    type="button"
                    onClick={() => openApp('image-viewer', { path: f.path, url: mediaUrl })}
                    className="block rounded-lg overflow-hidden border border-white/15"
                  >
                    <img src={mediaUrl} alt={f.name} className="max-w-[220px] max-h-[160px] object-cover" loading="lazy" />
                  </button>
                );
              }
              if (AUDIO_EXT.test(f.name)) {
                return (
                  <div key={`${f.path}-${idx}`} className="rounded-lg bg-black/25 border border-white/10 p-2 space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] text-desktop-muted">
                      <Music size={11} />
                      <span className="truncate">{f.name}</span>
                    </div>
                    <audio controls src={mediaUrl} className="w-full h-8" />
                  </div>
                );
              }
              if (VIDEO_EXT.test(f.name)) {
                return (
                  <div key={`${f.path}-${idx}`} className="rounded-lg bg-black/25 border border-white/10 p-1.5 space-y-1">
                    <div className="flex items-center gap-1.5 text-[10px] text-desktop-muted px-1">
                      <Film size={11} />
                      <span className="truncate">{f.name}</span>
                    </div>
                    <video controls src={mediaUrl} className="max-w-[260px] max-h-[180px] rounded" />
                  </div>
                );
              }
              return (
                <a
                  key={`${f.path}-${idx}`}
                  href={resolveDownloadUrl(f.path)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-black/25 hover:bg-black/35 border border-white/10 text-[11px] text-desktop-text/90 transition-colors"
                  title={f.path}
                >
                  <FileText size={12} className="shrink-0 opacity-80" />
                  <span className="truncate max-w-[180px]">{f.name}</span>
                  <Download size={11} className="shrink-0 opacity-60" />
                </a>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const showMultiBotSidebar = tabs.length > 1;
  const visibleTabs = sidebarSearch.trim()
    ? tabs.filter(
        (t) =>
          t.botName.toLowerCase().includes(sidebarSearch.trim().toLowerCase()) ||
          (t.lastPreview ?? '').toLowerCase().includes(sidebarSearch.trim().toLowerCase()),
      )
    : tabs;

  return (
    <div className="h-full min-h-0 flex bg-[#18181a] text-[#e5e5e7] relative overflow-hidden">
      {/* 左侧多 Bot 会话列表（打开 2 个及以上 Bot 时自动显示，对齐 macOS QQ NT 截图） */}
      {showMultiBotSidebar && (
        <div className="w-[188px] shrink-0 bg-[#151517] border-r border-white/[0.06] flex flex-col">
          <div className="p-2.5 flex items-center gap-1.5 border-b border-white/[0.05]">
            <div className="flex-1 flex items-center gap-1.5 px-2 h-7 rounded-lg bg-[#232326]">
              <Search size={12} className="text-zinc-500 shrink-0" />
              <input
                type="text"
                value={sidebarSearch}
                onChange={(e) => setSidebarSearch(e.target.value)}
                placeholder="搜索"
                className="flex-1 min-w-0 bg-transparent outline-none text-[11px] text-zinc-200 placeholder:text-zinc-500"
              />
            </div>
            <button
              type="button"
              onClick={() => openApp('im')}
              title="从好友列表添加对话"
              className="w-7 h-7 rounded-lg bg-[#232326] hover:bg-[#2f2f34] flex items-center justify-center text-zinc-400 hover:text-white shrink-0"
            >
              <Plus size={13} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
            {visibleTabs.map((t) => {
              const isActive = t.botId === botId;
              const tabStream = streamingByBot[t.botId];
              const isTabStreaming = Boolean(tabStream?.sending);
              return (
                <div
                  key={t.botId}
                  onClick={() => {
                    if (t.botId !== botId) setActiveBot(t.botId);
                    else acknowledgeOpenedBot(t.botId);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setActiveBot(t.botId);
                  }}
                  className={`group relative flex items-center gap-2 px-2 py-2 rounded-lg cursor-pointer transition-colors ${
                    isActive ? 'bg-[#2a2a2e]' : 'hover:bg-white/[0.05]'
                  }`}
                >
                  <div className="relative shrink-0">
                    <div className="w-9 h-9 rounded-full bg-[#242428] border border-white/[0.06] flex items-center justify-center text-base">
                      {t.channel==='qq'?qqAvatar(t.avatar):t.avatar}
                    </div>
                    {isTabStreaming && (
                      <span
                        title="正在输出中"
                        className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full bg-[#0099ff] border-2 border-[#151517] animate-pulse"
                      />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-1">
                      <div className="flex items-center gap-1 min-w-0">
                        <span className="text-xs font-medium text-zinc-100 truncate">{t.botName}</span>
                        <Bot size={10} className="text-[#0099ff] shrink-0" />
                      </div>
                      <span className="text-[9px] text-zinc-500 shrink-0">{formatShortTime(t.lastTime)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-1 mt-0.5">
                      <div className={`text-[10px] truncate ${isTabStreaming ? 'text-[#38bdf8] font-medium' : 'text-zinc-400'}`}>
                        {isTabStreaming
                          ? tabStream?.activeTool
                            ? `${tabStream.activeTool}…`
                            : '正在输出中…'
                          : t.lastPreview || t.signature || t.role}
                      </div>
                      {!isTabStreaming && t.unreadCount && t.unreadCount > 0 ? (
                        <span className="shrink-0 min-w-[15px] h-[15px] px-1 rounded-full bg-[#f43f5e] text-white text-[9px] font-semibold flex items-center justify-center">
                          {t.unreadCount > 99 ? '99+' : t.unreadCount}
                        </span>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    title="关闭该对话"
                    onClick={(e) => {
                      e.stopPropagation();
                      const remain = closeTab(t.botId);
                      if (remain === 0) closeWindow(windowId);
                    }}
                    className="opacity-0 group-hover:opacity-100 absolute top-1 right-1 w-4 h-4 rounded-full bg-black/60 hover:bg-black/80 text-zinc-300 flex items-center justify-center transition-opacity"
                  >
                    <X size={9} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 右侧主对话区 */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 relative overflow-hidden">
      {/* 顶栏：macOS QQ NT 极简暗色顶栏 */}
      <div className="shrink-0 px-4 py-2.5 border-b border-white/[0.06] bg-[#1a1a1d] flex items-center gap-2.5">
        <div className="relative shrink-0">
          <div className="w-8 h-8 rounded-full bg-[#2a2a2e] border border-white/10 flex items-center justify-center text-base">
            {channel==='qq'?qqAvatar(avatar):avatar}
          </div>
          <span
            className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-[#1a1a1d] ${
              channel === 'qq' && !qqConnected ? 'bg-zinc-500' : 'bg-[#22c55e]'
            }`}
          />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-semibold text-white truncate">{botName}</span>
            <Bot size={13} className="text-[#0099ff] shrink-0" />
            <span className="text-[10px] px-1.5 py-0.2 rounded bg-white/[0.06] text-zinc-400 truncate">
              {role}
            </span>
          </div>
          <div className="text-[10px] text-zinc-400 truncate mt-0.5">
            {sending ? (
              <span className="text-[#0099ff]">
                {activeTool ? `${activeTool}…` : '对方正在输入…'}
              </span>
            ) : (
              signature || '在线 · 随时可聊'
            )}
          </div>
        </div>
        {channel === 'qq' && (
          <button
            type="button"
            disabled={qqConnecting}
            onClick={async () => {
              setQqConnecting(true);
              setError(null);
              try {
                const r = await api.qqConnect(qqId);
                if (r.ok) {
                  setQqConnected(true);
                  window.dispatchEvent(new Event('x:im-agents-changed'));
                } else {
                  setError(r.error || 'QQ 连接失败');
                }
              } catch (err) {
                setError(err instanceof Error ? err.message : 'QQ 连接失败');
              } finally {
                setQqConnecting(false);
              }
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-zinc-300"
          >
            <RefreshCw size={11} className={qqConnecting ? 'animate-spin' : ''} />
            {qqConnected ? '重连' : '连接 QQ'}
          </button>
        )}
        {agentId && (
          <button
            type="button"
            title="查看/微调好友人设"
            onClick={() => setShowProfile((v) => !v)}
            className="p-1.5 rounded-lg hover:bg-white/10 text-zinc-400 hover:text-white"
          >
            <MoreHorizontal size={15} />
          </button>
        )}
      </div>

      {/* QQ 渠道目标 OpenID 配置条 */}
      {channel === 'qq' && (
        <div className="shrink-0 px-3.5 py-1.5 border-b border-white/10 bg-black/20 flex items-center gap-2 text-[11px]">
          <span className="text-desktop-muted shrink-0">接收人 OpenID：</span>
          <input
            type="text"
            value={qqTargetId}
            onChange={(e) => setQqTargetId(e.target.value)}
            placeholder="留空自动发往最近私聊 QQ 或白名单首位"
            className="flex-1 bg-black/25 border border-white/10 rounded px-2 py-0.5 text-[11px] text-desktop-text outline-none"
          />
        </div>
      )}

      {/* Bot 的 Personal Agent 能力抽屉（独立记忆 / 技能 / 插件 / MCP / 人设） */}
      {showProfile && agentId && (
        <BotCapabilitiesDrawer agentId={agentId} onClose={() => setShowProfile(false)} />
      )}

      {/* 消息气泡区 */}
      <div ref={messagesContainerRef} className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3">
        {loading ? (
          <div className="h-full flex items-center justify-center text-xs text-desktop-muted gap-1.5">
            <Loader2 size={14} className="animate-spin" />
            <span>正在连接好友对话…</span>
          </div>
        ) : (
          messages.map((m, idx) => {
            const isUser = m.role === 'user';
            const trimmedContent = m.content.trim();
            const hasMedia = Boolean(m.images?.length || m.attachedFiles?.length);
            const hasToolSteps = Boolean(m.toolSteps?.length || m.toolCalls?.length || m.executionPlan?.length);
            const isStreamingThis = !isUser && sending && idx === messages.length - 1;

            // 如果既没有正文、也没有媒体、也没有工具步骤且已不在生成中，直接不渲染空占位气泡
            if (!isUser && !trimmedContent && !hasMedia && !hasToolSteps && !isStreamingThis) {
              return null;
            }

            return (
              <div key={m.id} className={`flex items-start gap-2 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
                <div
                  className={`w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-sm border border-white/10 ${
                    isUser ? 'bg-[#0099ff]/25' : 'bg-[#2a2a2e]'
                  }`}
                >
                  {isUser ? '🧑‍🚀' : channel==='qq'?qqAvatar(avatar):avatar}
                </div>

                <div className={`max-w-[82%] flex flex-col gap-1.5 ${isUser ? 'items-end' : 'items-start'}`}>
                  {!isUser && hasToolSteps && (
                    <div className="w-full min-w-0">
                      <ExecutionProgress
                        calls={m.toolCalls ?? botToolCalls(m.toolSteps ?? [])}
                        executionPlan={m.executionPlan}
                        running={isStreamingThis}
                        render={tc => <ToolCallBlock compact key={tc.id} tc={tc} onAction={setInput} />}
                      />
                    </div>
                  )}

                  {/* 正文气泡：有内容或媒体时才渲染，避免空灰框 */}
                  {(trimmedContent || hasMedia) ? (
                    <div
                      className={`rounded-xl px-3.5 py-2 text-xs leading-relaxed break-words ${
                        isUser
                          ? 'bg-[#0099ff] text-white rounded-tr-sm'
                          : 'bg-[#2a2a2d] text-[#e5e5e7] rounded-tl-sm'
                      }`}
                    >
                      {trimmedContent && (
                        isUser ? (
                          <UserMessageContent content={trimmedContent} skills={availableSkills} variant="accent" />
                        ) : (
                          <div className="prose prose-invert prose-xs max-w-none [&_p]:my-1 [&_pre]:my-1.5 [&_ul]:my-1 [&_ol]:my-1">
                            <MarkdownWithThink content={trimmedContent} />
                          </div>
                        )
                      )}
                      {renderMediaAttachments(m)}
                    </div>
                  ) : (
                    !isUser && isStreamingThis && !hasToolSteps && (
                      <div className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl rounded-tl-sm bg-[#2a2a2d] text-[11px] text-zinc-400">
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce [animation-delay:-0.2s]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce [animation-delay:-0.1s]" />
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 animate-bounce" />
                      </div>
                    )
                  )}
                </div>
              </div>
            );
          })
        )}

        {error && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/25 text-[11px] text-rose-200 flex items-center justify-between gap-2">
            <span>{error}</span>
            {error.includes('大模型') && (
              <button
                type="button"
                onClick={() => openApp('settings')}
                className="shrink-0 underline text-rose-100"
              >
                去配置
              </button>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* 底部 QQ 风格输入区（支持图片、音频/视频/文档附件与粘贴截图） */}
      <div className="shrink-0 p-2.5 border-t border-white/10 bg-black/20 space-y-2">
        {/* 待发送媒体、文件与已选技能预览条 */}
        {(selectedSkills.length > 0 || pendingImages.length > 0 || pendingFiles.length > 0) && (
          <div className="flex flex-wrap gap-1.5">
            {selectedSkills.map((sk) => (
              <span
                key={sk.dirName || sk.id}
                title={sk.description ? `${sk.name}：${sk.description}` : sk.name}
                className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
              >
                <Wand2 size={11} className="text-amber-300 shrink-0" />
                <span>技能</span>
                <span className="opacity-50">·</span>
                <span className="max-w-[140px] truncate">{sk.name || sk.dirName || sk.id}</span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedSkills((prev) =>
                      prev.filter((item) => (item.dirName || item.id) !== (sk.dirName || sk.id)),
                    )
                  }
                  className="ml-0.5 rounded-full p-0.5 hover:bg-amber-400/20 text-amber-300 hover:text-amber-100"
                  title="移除技能"
                >
                  <X size={10} />
                </button>
              </span>
            ))}
            {pendingImages.map((img, idx) => (
              <div key={img.previewUrl} className="relative group w-12 h-12 rounded-lg overflow-hidden border border-white/15">
                <img src={img.previewUrl} alt="待发送图片" className="w-full h-full object-cover" />
                <button
                  type="button"
                  onClick={() => {
                    URL.revokeObjectURL(img.previewUrl);
                    setPendingImages((prev) => prev.filter((_, i) => i !== idx));
                  }}
                  className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/70 text-white flex items-center justify-center"
                >
                  <X size={10} />
                </button>
              </div>
            ))}
            {pendingFiles.map((file, idx) => (
              <span
                key={`${file.name}-${idx}`}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 text-[11px] text-desktop-text max-w-[160px]"
              >
                <FileText size={11} className="shrink-0" />
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                  className="text-desktop-muted hover:text-white"
                >
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}

        {/* 工具栏：表情 / 图片 / 文件（对齐 macOS QQ NT 风格） */}
        <div className="flex items-center gap-2 relative">
          <button
            type="button"
            onClick={() => setEmojiOpen((v) => !v)}
            title="表情"
            className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-zinc-100"
          >
            <Smile size={16} />
          </button>
          {emojiOpen && (
            <div
              className="absolute bottom-8 left-0 z-20 flex flex-wrap gap-1 p-2 rounded-xl bg-[#26262a] border border-white/10 shadow-xl w-52"
              onMouseLeave={() => setEmojiOpen(false)}
            >
              {['😀', '😂', '👍', '🙏', '🎉', '🔥', '❤️', '🤔', '👌', '🚀', '✨', '😎'].map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => {
                    setInput((prev) => prev + em);
                    setEmojiOpen(false);
                  }}
                  className="w-7 h-7 rounded hover:bg-white/10 text-base flex items-center justify-center"
                >
                  {em}
                </button>
              ))}
            </div>
          )}

          {channel !== 'qq' && (
            <>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) addImageFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) addGeneralFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={pendingFiles.length >= 5}
                onClick={() => fileInputRef.current?.click()}
                title="发送文档、音频、视频或其他文件"
                className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
              >
                <Paperclip size={16} />
              </button>
              <button
                type="button"
                disabled={pendingImages.length >= 3}
                onClick={() => imageInputRef.current?.click()}
                title="发送图片（也支持直接粘贴截图）"
                className="p-1 rounded hover:bg-white/10 text-zinc-400 hover:text-zinc-100 disabled:opacity-40"
              >
                <ImagePlus size={16} />
              </button>
            </>
          )}
        </div>

        <div className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            rows={2}
            value={input}
            onChange={handleBotInputChange}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if (skillMenuOpen) {
                if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
                  e.preventDefault();
                  return;
                }
              }
              if (e.key === 'Backspace' && input === '' && selectedSkills.length > 0) {
                e.preventDefault();
                setSelectedSkills((prev) => prev.slice(0, -1));
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              channel === 'qq'
                ? `给 ${botName} 发 QQ 消息… (Enter 发送)`
                : selectedSkills.length > 0
                  ? `输入具体要求，${botName} 将按上方技能执行…`
                  : `给 ${botName} 发消息，输入 / 引用技能，支持粘贴截图…`
            }
            className="flex-1 bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-desktop-text outline-none resize-none placeholder:text-desktop-muted/50 focus:border-desktop-highlight/50"
          />
          {sending ? (
            <button
              type="button"
              onClick={handleStop}
              title="停止生成"
              className="h-9 px-3 rounded-xl bg-rose-500/25 hover:bg-rose-500/35 text-rose-200 inline-flex items-center justify-center gap-1 text-xs shrink-0"
            >
              <Square size={12} />
              停止
            </button>
          ) : (
            <button
              type="button"
              disabled={(!input.trim() && selectedSkills.length === 0 && pendingImages.length === 0 && pendingFiles.length === 0) || (!sessionId && channel !== 'qq')}
              onClick={() => void handleSend()}
              className="h-9 px-3.5 rounded-xl bg-desktop-highlight hover:opacity-90 text-white disabled:opacity-40 inline-flex items-center justify-center gap-1 text-xs font-medium shrink-0"
            >
              <Send size={13} />
              发送
            </button>
          )}
        </div>
        <CommandPalette
          query={skillQuery}
          visible={skillMenuOpen}
          position={skillMenuPos}
          commands={skillCommands}
          onSelect={handleSkillPick}
          onClose={() => setSkillMenuOpen(false)}
        />
      </div>
      </div>
    </div>
  );
}

export default BotChatWindowApp;
