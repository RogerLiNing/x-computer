import { ExecutionProgress } from '@/components/shared/ExecutionProgress';
import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {returnedExpertId,openReturnedExpert} from '@/utils/openNotificationLink';

declare global {
  interface Window {
    _voiceRecognition?: { stop: () => void };
  }
}
import { useTranslation } from 'react-i18next';
import { Send, Bot, User, Sparkles, Loader2, Clock, CheckCircle2, XCircle, ArrowRight, ChevronDown, ChevronRight, ChevronUp, Wrench, Copy, RotateCcw, Trash2, MessageSquarePlus, MessageSquare, PanelLeftClose, PanelLeft, Pencil, X, Download, ImagePlus, Square, Paperclip, FileText, FileSpreadsheet, Presentation, Image as ImageIcon, PackageCheck, Eye, Code, Search, Volume2, VolumeX, Calculator, Pin, Mic, MicOff, Bell, BarChart2, ThumbsUp, ThumbsDown, Edit2, Star, GitBranch, Archive, ArchiveRestore, Link, Wand2, GitCompare, Columns, Ellipsis, CircleHelp, Shield, ShieldAlert } from 'lucide-react';
import { useDesktopStore } from '@/store/desktopStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useConfigStore, type ApprovalMode } from '@/store/configStore';
import { useTaskStore } from '@/store/taskStore';
import { useLLMConfigStore } from '@/store/llmConfigStore';
import { useAiDocumentStore } from '@/store/aiDocumentStore';
import { getSystemLogStore } from '@/store/systemLogStore';
import { api, ApiError, type ChatRunSnapshot } from '@/utils/api';
import { buildComputerContext, formatComputerContextForPrompt, formatTaskSummaryForPrompt } from '@/utils/computerContext';
import type { TaskDomain } from '@shared/index';
import { useImageHandling } from './ChatApp/useImageHandling';
import { useChatSessions, WELCOME_FALLBACK, type ChatSessionItem } from './ChatApp/useChatSessions';
import { useFormatChatError } from './ChatApp/useFormatChatError';
import { getMessagesForChat, shouldSubmitChat } from './ChatApp/chatHelpers';
import { useChatDraft } from '@/hooks/useChatDraft';
import { useIntentStore } from '@/store/intentStore';
import { decideIntentDelivery } from '@/utils/assistantIntent';
import {useReminderMessages,mergeConcurrentReminders,type ReminderMessage} from '@/hooks/useReminderMessages';
import { appendChatExample } from '@/utils/appendChatExample';
import { CommandPalette, getDefaultCommands } from './ChatApp/CommandPalette';
import { NotificationCenter } from './ChatApp/NotificationCenter';
import { ToastContainer } from '@/components/shared/ToastContainer';
import { ContextTreemap } from './ChatApp/ContextTreemap';
import { useChatRun } from './ChatApp/useChatRun';
import { ChatRunPanel } from './ChatApp/ChatRunPanel';
import { InlineDecisionCard, hasPendingDecision } from './ChatApp/InlineDecisionCard';
import { QuickActions } from './ChatApp/components/QuickActions';
import type { Message } from './ChatApp/Message';
import { DEFAULT_MAX_CHAT_ROUNDS, type AgentOption } from './ChatApp/chatConstants';
import { ToolCallBlock, MarkdownContent, MarkdownWithThink, MultiRenderer, UserMessageContent, formatMessageWithSkills, type SkillMetaLite, type ToolCallRecord } from '@/components/shared';

interface Props {
  windowId: string;
  metadata?: Record<string, unknown>;
  /** 嵌入手机模式布局时使用，隐藏完整 header 仅保留会话切换 */
  embeddedInMobile?: boolean;
}

interface SessionGroup {
  label: string;
  sessions: ChatSessionItem[];
}

type DeliverableKind = 'document' | 'spreadsheet' | 'presentation' | 'image' | 'code' | 'file';

interface SessionDeliverable {
  id: string;
  kind: DeliverableKind;
  name: string;
  path: string;
  sourceMessageId: string;
  source: 'tool' | 'message' | 'image';
  createdAt: number;
  remote: boolean;
}

const DELIVERABLE_PATH_PATTERN =
  /(?:^|[\s"'“”‘’`：:（(【\[])\/*((?:文档|图片|桌面|下载|代码|数据|音频|视频|输出|output|outputs|documents|images)\/[^\\:*?"<>|\n]+?\.[a-z0-9]{1,10})(?=$|[\s"'“”‘’`，。；;！？!?)）\]】])/giu;

const DELIVERABLE_TOOL_PATTERN =
  /^(?:file\.write|file_write|file\.replace|office\.create_|(?:image|media)\.(?:create|generate)|.*\.(?:export|render))/i;

function normalizeDeliverablePath(path: string): string {
  return path
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`，。；;！？!?]+$/g, '')
    .replace(/^\/+/, '');
}

function getDeliverableKind(path: string): DeliverableKind {
  const extension = path.split(/[?#]/)[0]?.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'].includes(extension)) return 'image';
  if (extension === 'xlsx' || extension === 'xls' || extension === 'csv') return 'spreadsheet';
  if (extension === 'pptx' || extension === 'ppt') return 'presentation';
  if (['md', 'txt', 'docx', 'doc', 'pdf', 'rtf'].includes(extension)) return 'document';
  if (['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'java', 'json', 'yaml', 'yml', 'toml', 'html', 'css'].includes(extension)) return 'code';
  return 'file';
}

function getDeliverableName(path: string, fallback: string): string {
  const rawName = path.split(/[?#]/)[0]?.split('/').pop() || fallback;
  try {
    return decodeURIComponent(rawName);
  } catch {
    return rawName;
  }
}

function getDeliverableTypeLabel(kind: DeliverableKind): string {
  return {
    document: '文档',
    spreadsheet: '表格',
    presentation: '演示文稿',
    image: '图片',
    code: '代码',
    file: '文件',
  }[kind];
}

function DeliverableIcon({ kind, size = 16 }: { kind: DeliverableKind; size?: number }) {
  if (kind === 'spreadsheet') return <FileSpreadsheet size={size} />;
  if (kind === 'presentation') return <Presentation size={size} />;
  if (kind === 'image') return <ImageIcon size={size} />;
  if (kind === 'code') return <Code size={size} />;
  return <FileText size={size} />;
}

function collectPathFields(value: unknown, depth = 0): string[] {
  if (depth > 4 || value == null) return [];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        return collectPathFields(JSON.parse(trimmed), depth + 1);
      } catch {
        return [];
      }
    }
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => collectPathFields(item, depth + 1));
  }
  if (typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  if (record.ok === false || record.success === false) return [];
  const paths: string[] = [];
  for (const [key, fieldValue] of Object.entries(record)) {
    if (
      typeof fieldValue === 'string' &&
      ['path', 'filePath', 'savedTo', 'outputPath', 'targetPath', 'artifactPath'].includes(key)
    ) {
      paths.push(fieldValue);
      continue;
    }
    if (typeof fieldValue === 'object' && fieldValue !== null) {
      paths.push(...collectPathFields(fieldValue, depth + 1));
    }
  }
  return paths;
}

function extractSavedPaths(content: string): string[] {
  const paths: string[] = [];
  for (const line of content.split('\n')) {
    if (
      !/(?:保存|写入|创建|生成|导出|输出).{0,24}(?:到|至|为|文件|路径|：|:)/.test(line) &&
      !/(?:文件|交付物|输出)(?:保存)?路径\s*[：:]/.test(line)
    ) continue;
    DELIVERABLE_PATH_PATTERN.lastIndex = 0;
    for (const match of line.matchAll(DELIVERABLE_PATH_PATTERN)) {
      if (match[1]) paths.push(match[1]);
    }
  }
  return paths;
}

function collectSessionDeliverables(messages: Message[]): SessionDeliverable[] {
  const deliverables = new Map<string, SessionDeliverable>();
  const upsert = (deliverable: SessionDeliverable) => {
    const key = `${deliverable.remote ? 'remote' : 'local'}:${deliverable.path}`;
    const existing = deliverables.get(key);
    if (!existing || deliverable.createdAt > existing.createdAt || (deliverable.createdAt === existing.createdAt && existing.source === 'message')) {
      deliverables.set(key, deliverable);
    }
  };

  for (const message of messages) {
    if (message.role !== 'assistant') continue;

    message.images?.forEach((path, index) => {
      const remote = /^(?:https?:|data:|blob:)/i.test(path);
      const normalizedPath = remote ? path : normalizeDeliverablePath(path);
      upsert({
        id: `${message.id}-image-${index}`,
        kind: 'image',
        name: getDeliverableName(normalizedPath, `生成图片 ${index + 1}`),
        path: normalizedPath,
        sourceMessageId: message.id,
        source: 'image',
        createdAt: message.timestamp,
        remote,
      });
    });

    message.toolCalls
      ?.filter((toolCall) => toolCall.status === 'completed' && !toolCall.error && DELIVERABLE_TOOL_PATTERN.test(toolCall.toolName))
      .forEach((toolCall, toolIndex) => {
        const outputPaths = collectPathFields(toolCall.output);
        const inputPath = typeof toolCall.input?.path === 'string' ? toolCall.input.path : '';
        const paths = outputPaths.length > 0 ? outputPaths : inputPath ? [inputPath] : [];
        paths.forEach((path, pathIndex) => {
          const normalizedPath = normalizeDeliverablePath(path);
          if (!normalizedPath) return;
          upsert({
            id: `${message.id}-tool-${toolIndex}-${pathIndex}`,
            kind: getDeliverableKind(normalizedPath),
            name: getDeliverableName(normalizedPath, '交付文件'),
            path: normalizedPath,
            sourceMessageId: message.id,
            source: 'tool',
            createdAt: message.timestamp,
            remote: false,
          });
        });
      });

    extractSavedPaths(message.content).forEach((path, index) => {
      const normalizedPath = normalizeDeliverablePath(path);
      if (!normalizedPath) return;
      upsert({
        id: `${message.id}-message-${index}`,
        kind: getDeliverableKind(normalizedPath),
        name: getDeliverableName(normalizedPath, '交付文件'),
        path: normalizedPath,
        sourceMessageId: message.id,
        source: 'message',
        createdAt: message.timestamp,
        remote: false,
      });
    });
  }

  return [...deliverables.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function getSessionDate(session: ChatSessionItem): Date {
  return new Date(session.updatedAt || session.createdAt);
}

function formatContextLimit(limit: number): string {
  if (!Number.isFinite(limit) || limit <= 0) return '?';
  return limit >= 1000 ? `${Math.round(limit / 1000)}K` : String(limit);
}

function formatSessionTime(session: ChatSessionItem): string {
  return getSessionDate(session).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getSessionDisplayTitle(session: ChatSessionItem): string {
  const title = session.title?.trim();
  if (title) return title;
  const summary = session.summary?.trim().replace(/\s+/g, ' ');
  if (summary) return summary.slice(0, 30);
  const preview = session.preview?.trim().replace(/\s+/g, ' ');
  if (preview) return preview.slice(0, 30);
  if (session.tags.length > 0) return `${session.tags[0]}相关对话`;
  const date = getSessionDate(session);
  const dateLabel = date.toLocaleDateString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
  });
  return `${dateLabel} ${formatSessionTime(session)} 的对话`;
}

function groupSessionsByRecency(sessions: ChatSessionItem[]): SessionGroup[] {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const weekStart = todayStart - 7 * 24 * 60 * 60 * 1000;
  const buckets = new Map<string, ChatSessionItem[]>([
    ['置顶', []],
    ['今天', []],
    ['昨天', []],
    ['最近 7 天', []],
    ['更早', []],
  ]);
  const sorted = [...sessions].sort((a, b) => getSessionDate(b).getTime() - getSessionDate(a).getTime());
  for (const session of sorted) {
    const timestamp = getSessionDate(session).getTime();
    const label = session.isPinned
      ? '置顶'
      : timestamp >= todayStart
        ? '今天'
        : timestamp >= yesterdayStart
          ? '昨天'
          : timestamp >= weekStart
            ? '最近 7 天'
            : '更早';
    buckets.get(label)?.push(session);
  }
  return [...buckets.entries()]
    .filter(([, groupedSessions]) => groupedSessions.length > 0)
    .map(([label, groupedSessions]) => ({ label, sessions: groupedSessions }));
}

export function ChatApp({ windowId, metadata, embeddedInMobile = false }: Props) {
  const { t } = useTranslation();
  const formatChatError = useFormatChatError();
  const [messages, setMessages] = useState<Message[]>([
    {
      id: 'welcome',
      role: 'system',
      content: WELCOME_FALLBACK,
      timestamp: Date.now(),
    },
  ]);
  const renderMode = useConfigStore(state=>state.renderMode);
  const approvalMode = useConfigStore((state) => state.approvalMode);
  const setApprovalMode = useConfigStore((state) => state.setApprovalMode);
  const [approvalMenuOpen, setApprovalMenuOpen] = useState(false);
  const [showAdvancedTools, setShowAdvancedTools] = useState(false);
  const [inputHistoryIndex, setInputHistoryIndex] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [chatSyncFailed, setChatSyncFailed] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  /** 对话框中上传的参考图（data URL），最多 3 张，发送时会上传到沙箱并作为 referenceImagePaths 传给后端 */
  const [attachedImages, setAttachedImages] = useState<string[]>([]);
  /** 对话框中附加的文档文件（发送时会上传到沙箱并作为 attachedFilePaths 传给后端） */
  const [attachedFiles, setAttachedFiles] = useState<{ name: string; file: File }[]>([]);
  const [snippetPickerOpen, setSnippetPickerOpen] = useState(false);
  /** 当前打开下拉菜单的会话 ID */
  const [sessionDropdownId, setSessionDropdownId] = useState<string | null>(null);
  const [messageSearch, setMessageSearch] = useState('');
  const [messageSearchResults, setMessageSearchResults] = useState<string[]>([]);
  const [messageSearchIndex, setMessageSearchIndex] = useState(0);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  /** 当前正在朗读的消息ID，null 表示未在朗读 */
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [snippets, setSnippets] = useState<Array<{ id: string; title: string; code: string; language: string; description?: string }>>([]);
  const [snippetFilter, setSnippetFilter] = useState('');
  /** Prompt templates */
  const [promptTemplates, setPromptTemplates] = useState<Array<{ id: string; title: string; prompt: string; category?: string }>>([]);
  const [templateFilter, setTemplateFilter] = useState('');
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcExpr, setCalcExpr] = useState('');
  /** 提醒浮层 */
  const [reminderOpen, setReminderOpen] = useState(false);
  const [reminderMsg, setReminderMsg] = useState('');
  const [reminderDate, setReminderDate] = useState('');
  /** 会话统计浮层 */
  const [statsOpen, setStatsOpen] = useState(false);
  /** 当前会话交付物统一管理浮层 */
  const [deliverablesOpen, setDeliverablesOpen] = useState(false);
  /** 当前正在编辑的消息 ID（仅限 user 角色），null 表示未在编辑 */
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  /** 编辑中的消息内容 */
  const [editingContent, setEditingContent] = useState('');
  const [reminderTime, setReminderTime] = useState('');
  /** 当前正在录音的语音识别 ID，null 表示未在录音 */
  const [recordingId, setRecordingId] = useState<string | null>(null);
  const [showStarred, setShowStarred] = useState(false);
  /** 是否显示已归档会话 */
  const [showArchived, setShowArchived] = useState(false);
  /** 已归档会话列表 */
  const [archivedSessions, setArchivedSessions] = useState<Array<{ id: string; title: string; createdAt: string; updatedAt: string; tags: string[]; isPinned: boolean; isArchived: boolean }>>([]);
  /** 命令面板与已选技能引用 */
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [selectedSkills, setSelectedSkills] = useState<SkillMetaLite[]>([]);
  const [availableSkills, setAvailableSkills] = useState<
    Array<{ id: string; name: string; description: string; dirName: string; requiresApiKey?: boolean }>
  >([]);

  /** 拉取当前用户可用的 Skill 列表（失败静默，不影响命令面板基本功能） */
  useEffect(() => {
    let cancelled = false;
    api
      .listSkills()
      .then((skills) => {
        if (!cancelled) setAvailableSkills(skills ?? []);
      })
      .catch(() => {
        if (!cancelled) setAvailableSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const [commandPalettePosition, setCommandPalettePosition] = useState({ top: 0, left: 0 });
  /** 会话已过时间（秒），每分钟更新 */
  const [sessionElapsed, setSessionElapsed] = useState(0);
  /** 跨会话收藏消息列表 */
  const [allBookmarks, setAllBookmarks] = useState<Array<{ id: string; sessionId: string; role: string; content: string; createdAt: string }>>([]);
  const [globalSearchQuery, setGlobalSearchQuery] = useState('');
  const [globalSearchResults, setGlobalSearchResults] = useState<Array<{ id: string; sessionId: string; sessionTitle: string | null; role: string; content: string; snippet: string; createdAt: string }>>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [sessionSearch, setSessionSearch] = useState('');
  const [contextStats, setContextStats] = useState<{
    messageCount: number;
    estimatedTokens: number;
    modelContextLimit: number;
    usagePercent: number;
    treemapData: Array<{ name: string; value: number; chars: number; children: unknown[] }>;
    breakdown: {
      system: { tokens: number; chars: number };
      user: { tokens: number; chars: number };
      assistant: { tokens: number; chars: number };
      toolCalls: { tokens: number; chars: number };
    };
  } | null>(null);
  /** 上下文 treemap 浮层 */
  const [contextTreemapOpen, setContextTreemapOpen] = useState(false);
  /** 模型对比浮层 */
  const [compareOpen, setCompareOpen] = useState(false);
  /** 面向普通用户的能力说明浮层 */
  const [capabilityHelpOpen, setCapabilityHelpOpen] = useState(false);
  const [comparePrompt, setComparePrompt] = useState('');
  const [compareSelectedModels, setCompareSelectedModels] = useState<Array<{ providerId: string; modelId: string }>>([]);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareResults, setCompareResults] = useState<{
    results: Array<{ providerId: string; modelId: string; response: string; error?: string; elapsedMs: number }>;
    synthesis?: string;
  } | null>(null);
  /** 按需加载模式下本会话已加载的工具名，跨消息持久化 */
  const loadedToolNamesRef = useRef<string[]>([]);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const inputHistoryDraftRef = useRef('');
  const globalSearchInputRef = useRef<HTMLInputElement>(null);
  const messageSearchInputRef = useRef<HTMLInputElement>(null);
  const attachInputRef = useRef<HTMLInputElement>(null);
  const attachFileInputRef = useRef<HTMLInputElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  /** 已追加过「任务完成」跟帖的 taskId，避免重复 */
  const completedTaskFollowUpsRef = useRef<Set<string>>(new Set());
  const { imageUrlToBlob, blobToBase64, saveImageToSandbox, getImageExtension } = useImageHandling();

  const {
    sessions,
    currentSessionId,
    isSessionLoading,
    sessionLoadError,
    sidebarOpen,
    setSidebarOpen,
    loadSessions,
    selectSession,
    startNewChat,
    ensureSessionId,
    deleteSession,
    updateSessionTitle,
    updateSessionTags,
    togglePin,
    toggleArchive,
    refreshSessions,
    generateSummary,
    autoTag,
    forkSession,
  } = useChatSessions(setMessages, isLoading);
  useEffect(() => {
    if (typeof metadata?.sessionId === 'string' && metadata.sessionId) selectSession(metadata.sessionId);
  }, [metadata?.sessionId, selectSession]);
  const [input, setInput, draftSaveFailed] = useChatDraft(currentSessionId, 'chat');

  const activeSessionRef = useRef(currentSessionId);
  activeSessionRef.current = currentSessionId;
  const activeRunIdRef = useRef<string | null>(null);
  const pendingRunRequestRef = useRef<{ sessionId: string; requestId: string } | null>(null);
  const sendEpochRef = useRef(0);
  const reminderArrivals=useRef(new Map<string,number>());
  const restoreRunMessages = useCallback(async (run: ChatRunSnapshot) => {
    const epoch = sendEpochRef.current;
    const requestedAt=Date.now();
    if (activeSessionRef.current !== run.sessionId) return;
    try {
      const saved = await api.getChatMessages(run.sessionId);
      if (activeSessionRef.current !== run.sessionId || epoch !== sendEpochRef.current) return;
      setMessages(previous => mergeConcurrentReminders(previous,[
        { id: 'welcome', role: 'system', content: WELCOME_FALLBACK, timestamp: Date.now() },
        ...saved.map((message) => ({ ...message, role: message.role as Message['role'], timestamp: new Date(message.createdAt).getTime(), toolCalls: message.toolCalls as ToolCallRecord[] | undefined, runId: message.id === run.assistantMessageId ? run.id : undefined })),
      ],reminderArrivals.current,requestedAt));
      refreshSessions();
      setChatSyncFailed(false);
      if (activeRunIdRef.current === run.id) setIsLoading(false);
    } catch {
      if (activeSessionRef.current === run.sessionId && epoch === sendEpochRef.current) setChatSyncFailed(true);
    }
  }, [refreshSessions]);
  const chatRun = useChatRun(currentSessionId, restoreRunMessages);
  const receiveReminder=useCallback((message:ReminderMessage)=>setMessages(previous=>previous.some(item=>item.id===message.id)?previous:[...previous,{...message,role:'assistant'}]),[setMessages]);
  useReminderMessages(currentSessionId,isLoading||isSessionLoading||chatRun.isRunning,receiveReminder,reminderArrivals);
  const stopGenerating = useCallback(async () => {
    if (activeRunIdRef.current || chatRun.isRunning) { await chatRun.stop(); return; }
    try {
      const pending = pendingRunRequestRef.current;
      if (pending) await api.stopChatRunRequest(pending.sessionId, pending.requestId);
      abortControllerRef.current?.abort();
    } catch (reason) {
      useConnectionStore.getState().addNotification({ type: 'error', title: '停止未确认', message: reason instanceof Error ? reason.message : String(reason) });
      void chatRun.refresh();
    }
  }, [chatRun.stop, chatRun.isRunning, chatRun.refresh]);

  // Sync sessions to shared store for SearchLauncher
  useEffect(() => {
    useConfigStore.getState().setSearchSessions(
      sessions.map((s) => ({ id: s.id, title: s.title, summary: s.summary, tags: s.tags })),
    );
  }, [sessions]);

  const llmConfig = useLLMConfigStore.getState().llmConfig;
  const chatSel = llmConfig?.defaultByModality?.chat;
  const chatProviderId = chatSel?.providerId ?? llmConfig?.providers?.[0]?.id;
  const chatProvider = llmConfig?.providers?.find((p: { id: string }) => p.id === chatProviderId);
  const chatModelId = chatSel?.modelId ?? '__custom__';
  const chatBaseUrl = chatProvider?.baseUrl ?? '';

  const filteredSessions = sessionSearch.trim()
    ? sessions.filter((s) => {
        const q = sessionSearch.toLowerCase();
        if (q.startsWith('#')) {
          return s.tags.map((t) => t.toLowerCase()).includes(q.slice(1));
        }
        return (s.title ?? '').toLowerCase().includes(q);
      })
    : sessions;
  const groupedSessions = groupSessionsByRecency(filteredSessions);
  const starredMessages = messages.filter((m) => m.bookmarked && m.content && m.id !== 'welcome');
  const sessionDeliverables = useMemo(() => {
    const managedMessageIds = new Set(chatRun.runs.map((run) => run.assistantMessageId));
    const legacy = collectSessionDeliverables(messages.filter((message) => !message.runId && !managedMessageIds.has(message.id)));
    const verified = chatRun.runs.flatMap((run) => run.artifacts.map((artifact) => ({ id: `${run.id}:${artifact.path}`, kind: getDeliverableKind(artifact.path), name: artifact.name, path: artifact.path, sourceMessageId: run.assistantMessageId ?? '', source: 'tool' as const, createdAt: run.updatedAt, remote: false })));
    return [...verified, ...legacy];
  }, [messages, chatRun.runs]);
  const tasks = useTaskStore((s) => s.tasks);

  /** 加载跨会话收藏消息 */
  const loadBookmarks = useCallback(() => {
    api.getBookmarkedMessages(100).then((b) => setAllBookmarks(b)).catch(() => {});
  }, []);

  /** 加载已归档会话 */
  const loadArchivedSessions = useCallback(() => {
    api.getArchivedSessions(100).then((s) => setArchivedSessions(s)).catch(() => {});
  }, []);

  /** 打开/关闭归档面板时加载/清空已归档会话 */
  useEffect(() => {
    if (showArchived) loadArchivedSessions();
    else setArchivedSessions([]);
  }, [showArchived, loadArchivedSessions]);

  /** 监听全局快捷键的 sidebar 切换事件 */
  useEffect(() => {
    const handler = () => setSidebarOpen((v) => !v);
    window.addEventListener('x:toggle-sidebar', handler);
    return () => window.removeEventListener('x:toggle-sidebar', handler);
  }, []);

  /** 更新会话已过时间（每分钟刷新） */
  useEffect(() => {
    if (!currentSessionId) return;
    const session = sessions.find((s) => s.id === currentSessionId);
    if (!session) return;
    const start = new Date(session.createdAt).getTime();
    const tick = () => setSessionElapsed(Math.floor((Date.now() - start) / 60000));
    tick();
    const id = setInterval(tick, 60000);
    return () => clearInterval(id);
  }, [currentSessionId, sessions]);

  /** 全局消息搜索（防抖 400ms） */
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (!globalSearchQuery.trim()) { setGlobalSearchResults([]); return; }
    searchTimerRef.current = setTimeout(() => {
      api.searchMessages(globalSearchQuery.trim(), 30)
        .then((r) => setGlobalSearchResults(r))
        .catch(() => setGlobalSearchResults([]));
    }, 400);
    return () => { if (searchTimerRef.current) clearTimeout(searchTimerRef.current); };
  }, [globalSearchQuery]);

  const { openApp, setWindowTitle } = useDesktopStore();
  const addNotification = useConnectionStore((s) => s.addNotification);
  const aiDoc = useAiDocumentStore();

  const openDeliverable = (deliverable: SessionDeliverable) => {
    if (deliverable.kind === 'image' && deliverable.remote) {
      setDeliverablesOpen(false);
      setImagePreviewUrl(deliverable.path);
      return;
    }
    const extension = deliverable.name.split('.').pop()?.toLowerCase() || '';
    if (deliverable.kind === 'image') {
      openApp('image-viewer', { filePath: deliverable.path, fileName: deliverable.name });
    } else if (['docx', 'xlsx', 'pptx', 'pdf'].includes(extension)) {
      openApp('office-viewer', { filePath: deliverable.path, fileName: deliverable.name });
    } else if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].includes(extension)) {
      openApp('media-viewer', { filePath: deliverable.path, fileName: deliverable.name, mediaType: 'audio' });
    } else if (['mp4', 'webm', 'mov'].includes(extension)) {
      openApp('media-viewer', { filePath: deliverable.path, fileName: deliverable.name, mediaType: 'video' });
    } else if (deliverable.kind === 'file' || ['pdf', 'doc', 'xls', 'ppt'].includes(extension)) {
      void downloadDeliverable(deliverable);
    } else if (deliverable.kind === 'code') {
      openApp('code-editor', { filePath: deliverable.path, fileName: deliverable.name });
    } else {
      openApp('text-editor', { filePath: deliverable.path, fileName: deliverable.name });
    }
    setDeliverablesOpen(false);
  };

  const downloadDeliverable = async (deliverable: SessionDeliverable) => {
    if (deliverable.remote) return;
    try {
      await api.downloadFile(deliverable.path, deliverable.name);
      addNotification({ type: 'info', title: '开始下载', message: deliverable.name });
    } catch (error) {
      addNotification({
        type: 'error',
        title: '下载失败',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  // Stop TTS on component unmount
  useEffect(() => {
    return () => { stopSpeaking(); };
  }, []);

  useEffect(() => {
    loadedToolNamesRef.current = [];
    setInputHistoryIndex(null);
    inputHistoryDraftRef.current = '';
    setDeliverablesOpen(false);
  }, [currentSessionId]);

  // Load context stats when session changes or messages update
  useEffect(() => {
    if (!currentSessionId) { setContextStats(null); return; }
    api.getSessionContextStats(currentSessionId)
      .then((stats) => setContextStats(stats))
      .catch(() => setContextStats(null));
  }, [currentSessionId, messages.length]);

  // Close session dropdown when clicking outside
  useEffect(() => {
    const handler = () => setSessionDropdownId(null);
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  // Listen for x:select-session events from SearchLauncher
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ sessionId: string }>).detail;
      if (detail?.sessionId) selectSession(detail.sessionId);
    };
    window.addEventListener('x:select-session', handler);
    return () => window.removeEventListener('x:select-session', handler);
  }, [selectSession]);

  useEffect(() => {
    api.getWelcomeMessage().then((r) => {
      if (r?.content?.trim())
        setMessages((prev) => prev.map((m) => (m.id === 'welcome' ? { ...m, content: r.content!.trim() } : m)));
    }).catch(() => {});
  }, []);

  // Load code snippets from user config, prompt templates from API
  useEffect(() => {
    api.getUserConfig().then((cfg) => {
      const raw = cfg['snippets'];
      if (Array.isArray(raw)) setSnippets(raw as typeof snippets);
    }).catch(() => {});
    api.promptTemplatesList().then((list) => {
      setPromptTemplates(list.map((t) => ({
        id: t.id, title: t.name, prompt: t.content, category: t.category ?? undefined,
      })));
    }).catch(() => {});
  }, []);

  // Message search: filter messages by search query
  useEffect(() => {
    if (!messageSearch.trim() || !currentSessionId) {
      setMessageSearchResults([]);
      return;
    }
    const q = messageSearch.toLowerCase();
    const ids = messages
      .filter((m) => m.content && m.content.toLowerCase().includes(q) && m.id !== 'welcome')
      .map((m) => m.id);
    setMessageSearchResults(ids);
    setMessageSearchIndex(0);
  }, [messageSearch, messages, currentSessionId]);

  // Navigate search results
  const navigateSearch = (dir: 1 | -1) => {
    if (messageSearchResults.length === 0) return;
    const next = (messageSearchIndex + dir + messageSearchResults.length) % messageSearchResults.length;
    setMessageSearchIndex(next);
    const el = document.getElementById(`msg-${messageSearchResults[next]}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const closeMessageSearch = () => {
    setMessageSearchOpen(false);
    setMessageSearch('');
  };

  // Text-to-speech for AI messages
  const speakText = (msgId: string, text: string) => {
    if (speakingMsgId) {
      window.speechSynthesis.cancel();
      if (speakingMsgId === msgId) {
        setSpeakingMsgId(null);
        return;
      }
    }
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = /[一-鿿]/.test(text) ? 'zh-CN' : 'en-US';
    utter.rate = 1.0;
    utter.pitch = 1.0;
    utter.onend = () => setSpeakingMsgId(null);
    utter.onerror = () => setSpeakingMsgId(null);
    window.speechSynthesis.speak(utter);
    setSpeakingMsgId(msgId);
  };

  const stopSpeaking = () => {
    window.speechSynthesis.cancel();
    setSpeakingMsgId(null);
  };

  /** 启动/停止语音输入（Web Speech API） */
  const toggleVoiceInput = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { addNotification({ type: 'error', title: '不支持语音', message: '当前浏览器不支持语音识别' }); return; }

    if (recordingId) {
      // 停止录音
      window._voiceRecognition?.stop();
      setRecordingId(null);
      return;
    }

    const recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = 'zh-CN';

    const id = `vr-${Date.now()}`;
    setRecordingId(id);

    recognition.onresult = (event: any) => {
      let transcript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      if (transcript.trim()) {
        setInput((prev) => {
          const joined = prev ? `${prev} ${transcript}` : transcript;
          return joined;
        });
      }
    };

    recognition.onend = () => {
      if (recordingId === id) setRecordingId(null);
    };
    recognition.onerror = (event: any) => {
      if (recordingId === id) setRecordingId(null);
      if (event.error !== 'aborted') {
        addNotification({ type: 'error', title: '语音识别失败', message: event.error });
      }
    };

    (window as any)._voiceRecognition = recognition;
    recognition.start();
  };

  // Calculator: 受限表达式求值（仅数字与 + - * / ( ) .），不用 new Function/eval
  const evalCalc = (expr: string): string => {
    try {
      const input = expr.replace(/\s+/g, '');
      if (!input || !/^[0-9+\-*/().]+$/.test(input)) return '';
      let i = 0;
      const peek = () => input[i];
      const consume = () => input[i++];
      const parseExpr = (): number => {
        let v = parseTerm();
        while (peek() === '+' || peek() === '-') {
          const op = consume();
          const r = parseTerm();
          v = op === '+' ? v + r : v - r;
        }
        return v;
      };
      const parseTerm = (): number => {
        let v = parseFactor();
        while (peek() === '*' || peek() === '/') {
          const op = consume();
          const r = parseFactor();
          if (op === '*') v *= r;
          else {
            if (r === 0) throw new Error('div0');
            v /= r;
          }
        }
        return v;
      };
      const parseFactor = (): number => {
        if (peek() === '+') { consume(); return parseFactor(); }
        if (peek() === '-') { consume(); return -parseFactor(); }
        if (peek() === '(') {
          consume();
          const v = parseExpr();
          if (consume() !== ')') throw new Error('paren');
          return v;
        }
        const start = i;
        while (peek() && /[0-9.]/.test(peek())) consume();
        if (start === i) throw new Error('num');
        const n = Number(input.slice(start, i));
        if (!Number.isFinite(n)) throw new Error('num');
        return n;
      };
      const result = parseExpr();
      if (i !== input.length || typeof result !== 'number' || !Number.isFinite(result)) return '';
      return Number.isInteger(result) ? String(result) : result.toFixed(6).replace(/\.?0+$/, '');
    } catch {
      return '';
    }
  };

  const handleCalcInput = (val: string) => {
    setCalcExpr(val);
  };

  const handleCalcKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      const result = evalCalc(calcExpr);
      if (result !== '') {
        setInput((prev) => prev + (prev ? '\n' : '') + `${calcExpr} = ${result}`);
        setCalcExpr('');
        setCalcOpen(false);
      }
    }
  };

  const insertCalcResult = () => {
    const result = evalCalc(calcExpr);
    if (result !== '') {
      setInput((prev) => prev + (prev ? '\n' : '') + `${calcExpr} = ${result}`);
      setCalcExpr('');
      setCalcOpen(false);
    }
  };

  const submitReminder = async () => {
    if (!reminderMsg.trim()) return;
    if (!reminderDate || !reminderTime) {
      addNotification({ type: 'error', title: '请填写日期和时间', message: '' }); return;
    }
    const at = new Date(`${reminderDate}T${reminderTime}`).getTime();
    if (isNaN(at) || at <= Date.now()) {
      addNotification({ type: 'error', title: '时间必须是将来的时间', message: '' }); return;
    }
    try {
      await api.createReminder(reminderMsg.trim(), at, currentSessionId ?? undefined);
      addNotification({ type: 'info', title: '提醒已设置', message: `${reminderDate} ${reminderTime}` });
      setReminderMsg('');
      setReminderDate('');
      setReminderTime('');
      setReminderOpen(false);
    } catch {
      addNotification({ type: 'error', title: '设置提醒失败', message: '' });
    }
  };

  // 会话列表：挂载时加载；上次会话由 useChatSessions 内从云端/本地恢复
  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  // 智能体列表：用于「选择智能体对话」
  useEffect(() => {
    api.listAgents().then((r) => setAgents(r?.agents?.map((a) => ({ id: a.id, name: a.name })) ?? [])).catch(() => setAgents([]));
  }, []);

  // 任务完成后自动追加 AI 助手「任务完成了，根据结果xxxx」跟帖
  useEffect(() => {
    for (const msg of messages) {
      if (msg.role !== 'assistant' || !msg.taskId) continue;
      const task = tasks.find((t) => t.id === msg.taskId);
      if (!task || (task.status !== 'completed' && task.status !== 'failed')) continue;
      if (completedTaskFollowUpsRef.current.has(msg.taskId)) continue;
      completedTaskFollowUpsRef.current.add(msg.taskId);
      const idx = messages.indexOf(msg);
      const userMsg = idx > 0 ? messages[idx - 1] : undefined;
      const userContent = userMsg?.role === 'user' ? userMsg.content : undefined;
      api
        .taskCompletionReply({
          taskId: msg.taskId,
          sessionId: currentSessionId ?? undefined,
          userMessage: userContent,
          task: {
            title: task.title,
            description: task.description,
            status: task.status,
            result: task.result,
            steps: task.steps?.map((s) => ({ action: s.action, output: s.output, error: s.error })),
          },
        })
        .then((r) => {
          const reply: Message = {
            id: `msg-${Date.now()}`,
            role: 'assistant',
            content: r.content ?? (task.status === 'completed' ? '任务完成了。' : '任务执行失败。'),
            timestamp: Date.now(),
          };
          setMessages((prev) => {
            const i = prev.findIndex((m) => m.id === msg.id);
            if (i < 0) return prev;
            const next = [...prev];
            next.splice(i + 1, 0, reply);
            return next;
          });
          if (currentSessionId) {
            api
              .addChatMessage(currentSessionId, 'assistant', reply.content)
              .then(() => refreshSessions())
              .catch(() => {});
          }
        })
        .catch(() => {
          if (msg.taskId) completedTaskFollowUpsRef.current.delete(msg.taskId);
          addNotification({ type: 'error', title: '任务完成摘要', message: '生成 AI 回复失败，可继续对话' });
        });
      break; // 一次只处理一个，避免竞态
    }
  }, [messages, tasks, currentSessionId, refreshSessions]);

  // Auto-resize textarea
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value;
    if (inputHistoryIndex !== null) {
      setInputHistoryIndex(null);
      inputHistoryDraftRef.current = '';
    }
    setInput(value);
    e.target.style.height = 'auto';
    e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px';

    // Detect "/" at start or after space to open command palette (supports letters, digits, hyphens, underscores, Chinese)
    const slashMatch = value.match(/(?:^|\s)\/([^\s]*)$/);
    if (slashMatch) {
      setCommandQuery(slashMatch[1] ?? '');
      // Prefer opening above the input so the palette remains inside the desktop viewport.
      const rect = inputRef.current?.getBoundingClientRect();
      if (rect) {
        const paletteHeight = 256;
        const viewportGap = 8;
        const top =
          rect.top >= paletteHeight + viewportGap
            ? rect.top - paletteHeight - 4
            : Math.min(rect.bottom + 4, window.innerHeight - paletteHeight - viewportGap);
        const left = Math.max(
          viewportGap,
          Math.min(rect.left, window.innerWidth - 360 - viewportGap),
        );
        setCommandPalettePosition({
          top: Math.max(viewportGap, top),
          left,
        });
      }
      setCommandPaletteOpen(true);
    } else {
      setCommandPaletteOpen(false);
    }
  };

  const navigateInputHistory = (
    direction: -1 | 1,
    textarea: HTMLTextAreaElement,
  ): boolean => {
    const history = messages
      .filter((message) => message.role === 'user' && message.content.trim())
      .map((message) => message.content);
    if (history.length === 0 || (direction === 1 && inputHistoryIndex === null)) {
      return false;
    }

    let nextIndex: number | null;
    if (direction === -1) {
      if (inputHistoryIndex === null) {
        inputHistoryDraftRef.current = input;
        nextIndex = history.length - 1;
      } else {
        nextIndex = Math.max(0, inputHistoryIndex - 1);
      }
    } else {
      const currentIndex = inputHistoryIndex;
      nextIndex = currentIndex !== null && currentIndex < history.length - 1
        ? currentIndex + 1
        : null;
    }

    const nextValue = nextIndex === null
      ? inputHistoryDraftRef.current
      : history[nextIndex] ?? '';
    setInputHistoryIndex(nextIndex);
    setInput(nextValue);
    requestAnimationFrame(() => {
      textarea.style.height = 'auto';
      textarea.style.height = Math.min(textarea.scrollHeight, 120) + 'px';
      textarea.setSelectionRange(nextValue.length, nextValue.length);
    });
    return true;
  };

  const insertSnippet = (code: string) => {
    setInput((prev) => prev + (prev ? '\n' : '') + code);
    setSnippetPickerOpen(false);
    setSnippetFilter('');
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  const insertTemplate = (prompt: string) => {
    setInput((prev) => prev + (prev ? '\n\n' : '') + prompt);
    setTemplatePickerOpen(false);
    setTemplateFilter('');
    setTimeout(() => inputRef.current?.focus(), 0);
  };

  /** Handle command palette selection */
  const handleCommandSelect = (command: {
    id?: string;
    insertText?: string;
    action?: () => void;
    group?: 'command' | 'skill';
    skill?: { id: string; name: string; dirName: string; description: string };
  }) => {
    setCommandPaletteOpen(false);
    setCommandQuery('');
    if (command.group === 'skill' && command.skill) {
      const picked = command.skill;
      setInput((prev) => prev.replace(/(^|\s)\/[^\s]*$/, '$1'));
      setSelectedSkills((prev) =>
        prev.some((s) => s.id === picked.id || (s.dirName && s.dirName === picked.dirName))
          ? prev
          : [...prev, picked],
      );
      setTimeout(() => inputRef.current?.focus(), 0);
      return;
    }
    setInput((prev) => prev.replace(/(^|\s)\/[^\s]*$/, (_, sp: string) => `${sp}${command.insertText ?? ''}`));
    if (command.action) {
      command.action();
    }
    setTimeout(() => {
      if (command.id === 'search') {
        globalSearchInputRef.current?.focus();
        return;
      }
      inputRef.current?.focus();
    }, 0);
  };

  /** Build default commands with current app actions */
  const defaultCommands = getDefaultCommands({
    onSearch: () => { setGlobalSearchQuery(''); setSidebarOpen(true); },
    onReminder: () => { setReminderOpen(true); },
    onVoice: () => { toggleVoiceInput(); },
    onExport: () => {
      if (!currentSessionId) {
        addNotification({ type: 'info', title: '导出会话', message: '请先发送消息创建会话' });
        return;
      }
      setSidebarOpen(true);
      setTimeout(() => setSessionDropdownId(currentSessionId), 0);
    },
    onNewChat: () => { startNewChat(); },
    onBookmarks: () => { setShowStarred(true); setSidebarOpen(true); },
    onArchive: () => { setShowArchived(true); setSidebarOpen(true); },
    onCalculator: () => { setCalcOpen(true); },
    onPromptTemplate: () => { setTemplatePickerOpen(true); },
  });

  /** 把已发现的 Skill 转成面板项：选中后挂载为输入框技能徽章（发送时以 /skill:<dirName> 规范传递给后端） */
  const skillCommands: Array<{
    id: string;
    name: string;
    description: string;
    icon: React.ReactNode;
    insertText: string;
    group: 'skill';
    skill: { id: string; name: string; dirName: string; description: string };
  }> = availableSkills.map((s) => ({
    id: `skill:${s.dirName || s.id}`,
    name: `/${s.name || s.dirName || s.id}`,
    description: s.description || s.dirName || s.name,
    icon: <Wand2 size={13} />,
    insertText: `/skill:${s.dirName || s.id} `,
    group: 'skill',
    skill: { id: s.id, name: s.name, dirName: s.dirName || s.id, description: s.description },
  }));

  const allCommands = [...defaultCommands, ...skillCommands];

  /** 将附带的文档文件上传到沙箱 文档/对话上传/，返回沙箱路径列表（失败则跳过该个） */
  const uploadAttachedFilesToSandbox = useCallback(async (files: { name: string; file: File }[]): Promise<string[]> => {
    const paths: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const { name, file } = files[i]!;
      try {
        const base = `文档/对话上传`;
        // 仅替换文件系统非法字符，保留中文等 Unicode
        const safeName = (name.replace(/[/\\:*?"<>|\x00]/g, '_').trim() || 'file');
        const targetPath = `${base}/${Date.now()}-${i + 1}-${safeName}`;
        const result = await api.uploadFile(file, targetPath);
        if (result?.path) paths.push(result.path);
      } catch {
        /* 单个失败跳过 */
      }
    }
    return paths;
  }, []);

  /** 将附带的图片上传到沙箱 图片/对话上传/，返回沙箱路径列表 */
  const uploadAttachedImagesToSandbox = useCallback(async (dataUrls: string[]): Promise<string[]> => {
    const ts = Date.now();
    const paths: string[] = [];
    let total = 0;
    for (let i = 0; i < dataUrls.length; i++) {
      const dataUrl = dataUrls[i]!;
      const blob = await imageUrlToBlob(dataUrl);
      total += blob.size;
      if (blob.size > 5 * 1024 * 1024 || total > 10 * 1024 * 1024) throw new Error('每张图片最多5 MiB，本轮图片合计最多10 MiB');
      const ext = getImageExtension(dataUrl, blob);
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1]! : await blobToBase64(blob);
      const path = `图片/对话上传/${ts}-${i + 1}${ext}`;
      await api.writeFileBinary(path, base64);
      paths.push(path);
    }
    return paths;
  }, []);

  const sendMessage = useCallback(async (overrideText?: string) => {
    const text = (overrideText ?? input.trim()).trim();
    const activeSkills = !overrideText ? selectedSkills : [];
    const hasSkills = activeSkills.length > 0;
    const hasText = text.length > 0;
    const hasImages = !overrideText && attachedImages.length > 0;
    const hasFiles = !overrideText && attachedFiles.length > 0;
    if ((!hasText && !hasSkills && !hasImages && !hasFiles) || isLoading || isSessionLoading || chatRun.isRunning || chatRun.restoring) return;
    const sendEpoch = ++sendEpochRef.current;
    activeRunIdRef.current = null;
    setIsLoading(true);
    abortControllerRef.current = new AbortController();
    const signal = abortControllerRef.current.signal;

    const parts: string[] = [];
    if (hasImages) parts.push('图片');
    if (hasFiles) parts.push('文件');
    const attachHint = parts.length ? `（附带了${parts.join('和')}，请根据内容处理）` : '';
    const displayContent = (hasSkills ? formatMessageWithSkills(activeSkills, text) : text) || attachHint;

    /** 先上传附件，拿到路径后再展示消息（确保对话中能看到附件） */
    let referenceImagePaths: string[] = [];
    let attachedFilePaths: string[] = [];
    if (hasImages) {
      try {
        referenceImagePaths = await uploadAttachedImagesToSandbox(attachedImages);
      } catch (error) {
        setIsLoading(false);
        addNotification({ type: 'error', title: '图片尚未发送', message: error instanceof Error ? error.message : '图片上传失败，请重试' });
        return;
      }
    }
    if (hasFiles && !signal.aborted) {
      try {
        attachedFilePaths = await uploadAttachedFilesToSandbox(attachedFiles);
      } catch {
        /* 上传失败继续发消息，仅无附加文件路径 */
      }
    }
    if (signal.aborted) {
      setIsLoading(false);
      return;
    }

    const userMsg: Message = {
      id: `msg-${Date.now()}`,
      role: 'user',
      content: displayContent,
      timestamp: Date.now(),
      images: referenceImagePaths.length > 0 ? referenceImagePaths : undefined,
      attachedFiles:
        attachedFiles.length > 0
          ? attachedFiles.map((f, i) => ({ name: f.name, path: attachedFilePaths[i] ?? '' }))
          : undefined,
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!overrideText) {
      setInput('');
      setSelectedSkills([]);
      setCommandPaletteOpen(false);
      setInputHistoryIndex(null);
      inputHistoryDraftRef.current = '';
      setAttachedImages([]);
      setAttachedFiles([]);
    }
    if (inputRef.current) inputRef.current.style.height = 'auto';
    // D.2: 先拿到会话 id，后续所有分支统一持久化到云端
    const llmConfig = useLLMConfigStore.getState().llmConfig;
    const chatSel = llmConfig?.defaultByModality?.chat;
    const chatProviderId = chatSel?.providerId ?? llmConfig?.providers?.[0]?.id;
    const chatProvider = llmConfig?.providers?.find((p: { id: string }) => p.id === chatProviderId);
    const chatModelId = chatSel?.modelId ?? '__custom__';
    const chatBaseUrl = chatProvider?.baseUrl ?? '';
    let sid: string = '';
    let shouldGenerateSessionTitle = false;
    try {
      const res = await ensureSessionId();
      sid = res.id;
      shouldGenerateSessionTitle = res.isNew;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        setIsLoading(false);
        return;
      }
      setChatSyncFailed(true);
    }

    const userAttachmentsForPersist = {
      images: referenceImagePaths,
      files: attachedFiles.map((f, i) => ({ name: f.name, path: attachedFilePaths[i] ?? '' })),
    };
    /** 将本轮用户+助手消息写入当前会话（云端持久化） */
    const persistRound = (assistantContent: string, images?: string[], toolCalls?: ToolCallRecord[]) => {
      if (!sid) return;
      api
        .addChatMessage(
          sid,
          'user',
          displayContent,
          undefined,
          userAttachmentsForPersist.images.length ? userAttachmentsForPersist.images : undefined,
          userAttachmentsForPersist.files.length ? userAttachmentsForPersist.files : undefined,
        )
        .then(() => Promise.all([
          api.addChatMessage(sid, 'assistant', assistantContent, toolCalls, images),
          shouldGenerateSessionTitle
            ? api.generateSessionTitle(sid, chatProviderId ?? '', chatModelId, chatBaseUrl).catch(() => ({ title: '' }))
            : Promise.resolve({ title: '' }),
        ]))
        .then(() => {
          setChatSyncFailed(false);
          refreshSessions();
        })
        .catch(() => setChatSyncFailed(true));
    };

    const activeAiWindowId = useAiDocumentStore.getState().activeAiDocumentWindowId;
    const activeAiContent = activeAiWindowId ? useAiDocumentStore.getState().get(activeAiWindowId)?.content : undefined;
    const hasOpenAiDocument = !!(activeAiWindowId && (activeAiContent != null && activeAiContent.length > 0));

    const desktopState = useDesktopStore.getState();
    const configState = useConfigStore.getState();
    const connectionState = useConnectionStore.getState();
    const computerContextStr = formatComputerContextForPrompt(
      buildComputerContext({
        windows: desktopState.windows,
        activeWindowId: desktopState.activeWindowId,
        tasks: useTaskStore.getState().tasks,
        taskbarPinned: configState.taskbarPinned,
        notifications: connectionState.notifications,
      }),
    );
    const taskSummaryStr = formatTaskSummaryForPrompt(useTaskStore.getState().tasks);

    const vectorSel = llmConfig?.defaultByModality?.vector;
    const vectorConfig =
      vectorSel?.providerId && vectorSel?.modelId
        ? {
            providerId: vectorSel.providerId,
            modelId: vectorSel.modelId,
            baseUrl: llmConfig?.providers?.find((p: { id: string }) => p.id === vectorSel.providerId)?.baseUrl ?? '',
            apiKey: '', // API Key 由服务器端统一管理，前端不存储
          }
        : undefined;

    if (/^记住：?/.test(text)) {
      const content = text.replace(/^记住：?/, '').trim();
      if (content) {
        try {
          await api.memoryCapture({ content, vectorConfig });
          const reply = `已记住：${content}`;
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: reply, timestamp: Date.now() },
          ]);
          persistRound(reply);
        } catch {
          const reply = '记忆写入失败，请稍后再试。';
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: reply, timestamp: Date.now() },
          ]);
          persistRound(reply);
        }
        setIsLoading(false);
        return;
      }
    }

    let memoryStr = '';
    if (vectorConfig) {
      try {
        const recallRes = await api.memoryRecall({ query: text, days: 30, vectorConfig });
        memoryStr = recallRes?.content ?? '';
      } catch {
        /* 召回失败则继续，由服务端补召回 */
      }
    }
    if(signal.aborted){setIsLoading(false);return;}

    try {
      const sel = llmConfig?.defaultByModality?.chat;
      const providerId = sel?.providerId ?? llmConfig?.providers?.[0]?.id;
      const provider = llmConfig?.providers?.find((p: { id: string }) => p.id === providerId);
      if (!providerId || !provider) {
        const reply = '请先在「系统设置 → 大模型配置」中配置聊天模型。';
        setMessages((prev) => [
          ...prev,
          { id: `msg-${Date.now()}`, role: 'assistant', content: reply, timestamp: Date.now() },
        ]);
        persistRound(reply);
        setIsLoading(false);
        return;
      }

      // 显式引用技能时直接走主 Agent 流（确保后端 expandSkillCommand 加载 SKILL.md 并执行工具），避免意图分类误截胡
      const explicitSkillInvocation = hasSkills || /^\/skill:/i.test(displayContent);
      const classification = explicitSkillInvocation
        ? { intent: 'normal_chat' as const }
        : await api.classifyWritingIntent({
            userMessage: text,
            hasOpenAiDocument,
            providerId,
            modelId: sel?.modelId ?? '__custom__',
          },{signal});
      if(signal.aborted){setIsLoading(false);return;}
      // “保存到具体文件”必须走主 Agent 的 file.write 工具并真正落盘；
      // 旧编辑器助手只把内容写入临时编辑器状态，且在核心模式下不会挂载。
      const intent =
        classification.intent === 'generate_and_save_to_editor'
          ? 'normal_chat'
          : classification.intent;

      // 图片生成：仅当用户未附带参考图时走直接文生图；附带了图片则必须走 Agent 流程，以便主脑使用 llm.edit_image 等工具基于参考图修改
      if (intent === 'generate_image' && referenceImagePaths.length === 0) {
        const imageSel = llmConfig?.defaultByModality?.image;
        const imgProviderId = imageSel?.providerId ?? llmConfig?.providers?.[0]?.id;
        const imgProvider = llmConfig?.providers?.find((p: { id: string }) => p.id === imgProviderId);
        if (!imageSel || !imgProviderId || !imgProvider) {
          const reply = '请先在「系统设置 → 大模型配置」中为「图片」模态选择并保存一个模型（如 OpenRouter 的 bytedance-seed/seedream-4.5）。';
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: reply, timestamp: Date.now() },
          ]);
          persistRound(reply);
          setIsLoading(false);
          return;
        }
        try {
          const result = await api.generateImage({
            prompt: text,
            providerId: imgProviderId,
            modelId: imageSel.modelId ?? '__custom__',
          });
          const assistantContent = result.content?.trim() || (result.images?.length ? '已根据你的描述生成以下图片。' : '未生成到图片。');
          const images = result.images ?? [];
          setMessages((prev) => [
            ...prev,
            {
              id: `msg-${Date.now()}`,
              role: 'assistant',
              content: assistantContent,
              timestamp: Date.now(),
              images,
            },
          ]);
          persistRound(assistantContent, images.length ? images : undefined);
        } catch (err: any) {
          const errContent = `图片生成失败：${err?.message ?? String(err)}`;
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: errContent, timestamp: Date.now() },
          ]);
          persistRound(errContent);
        }
        setIsLoading(false);
        return;
      }

      // 0) 写入编辑器：主脑 write_to_editor 场景 + function call
      if (intent === 'save_to_editor') {
        const log = getSystemLogStore();
        log.addLog({ level: 'info', category: 'application', source: 'save_to_editor', message: `意图识别为 save_to_editor，开始调用 chatWithTools`, detail: `providerId=${providerId}, modelId=${sel?.modelId ?? '__custom__'}` });

        const chatMessages = getMessagesForChat(messages, userMsg, DEFAULT_MAX_CHAT_ROUNDS);
        const writeToEditorTool = {
          name: 'write_to_editor',
          description: '将指定正文写入编辑器。content 为要出现在文档中的完整正文；suggestedPath 为建议的保存路径（含文件名与格式），用于编辑器标题与默认保存位置。',
          parameters: {
            type: 'object',
            properties: {
              content: { type: 'string', description: '要写入编辑器的完整正文' },
              suggestedPath: { type: 'string', description: '建议路径，如 文档/文章标题.md、文档/会议纪要.txt；不填则显示未命名.txt' },
            },
            required: ['content'],
          },
        };
        try {
          const result = await api.chatWithTools({
            messages: chatMessages,
            tools: [writeToEditorTool],
            providerId,
            modelId: sel?.modelId ?? '__custom__',
            scene: 'write_to_editor',
            computerContext: computerContextStr,
            taskSummary: taskSummaryStr,
            memory: memoryStr,
          });

          // 记录完整返回结果
          const tcCount = result?.toolCalls?.length ?? 0;
          const tcNames = (result?.toolCalls ?? []).map((tc: { name: string }) => tc.name).join(', ') || '(无)';
          log.addLog({
            level: tcCount > 0 ? 'info' : 'warning',
            category: 'application',
            source: 'save_to_editor',
            message: `chatWithTools 返回 toolCalls=${tcCount} [${tcNames}]`,
            detail: `content: ${(result?.content ?? '').slice(0, 300)}\ntoolCalls: ${JSON.stringify(result?.toolCalls ?? [], null, 2)}`,
          });

          const writeCall = result?.toolCalls?.find((tc: { name: string }) => tc.name === 'write_to_editor');
          const contentToWrite = writeCall?.arguments?.content != null ? String(writeCall.arguments.content).trim() : '';
          const rawPath = writeCall?.arguments?.suggestedPath != null ? String(writeCall.arguments.suggestedPath).trim() : '';
          const suggestedPath = rawPath
            ? (rawPath.startsWith('文档/') ? rawPath : `文档/${rawPath}`)
            : '文档/未命名.txt';
          const toolCallRecords: ToolCallRecord[] = (result?.toolCallHistory ?? []).map((h) => ({
            id: h.id,
            toolName: h.name,
            status: (h.error ? 'failed' : 'completed') as 'running' | 'completed' | 'failed',
            input: h.input,
            output: h.output,
            error: h.error,
            duration: h.duration,
          }));
          if (contentToWrite) {
            const fileName = suggestedPath.split('/').pop() || '未命名.txt';
            log.addLog({ level: 'info', category: 'application', source: 'save_to_editor', message: `成功获取写入内容，长度=${contentToWrite.length}，正在打开编辑器`, detail: `suggestedPath=${suggestedPath}` });
            const editorWindowId = openApp('text-editor', { aiDocument: true, suggestedPath });
            aiDoc.init(editorWindowId, suggestedPath);
            aiDoc.setContent(editorWindowId, contentToWrite);
            aiDoc.setStreaming(editorWindowId, false);
            setWindowTitle(editorWindowId, `文本编辑器 — ${fileName} ●`);
            const replyContent = result?.content?.trim() || '已写入编辑器，请确认后点击保存并可为文件命名。';
            setMessages((prev) => [
              ...prev,
              {
                id: `msg-${Date.now()}`,
                role: 'assistant',
                content: replyContent,
                timestamp: Date.now(),
                toolCalls: toolCallRecords.length ? toolCallRecords : undefined,
              },
            ]);
            persistRound(replyContent, undefined, toolCallRecords);
          } else {
            log.addLog({
              level: 'warning',
              category: 'application',
              source: 'save_to_editor',
              message: '模型未调用 write_to_editor 工具，写入内容为空',
              detail: `模型回复: ${(result?.content ?? '').slice(0, 500)}`,
            });
            const replyContent = (result?.content ?? '').trim() || '请说明要把哪段内容写入编辑器。';
            setMessages((prev) => [
              ...prev,
              {
                id: `msg-${Date.now()}`,
                role: 'assistant',
                content: replyContent,
                timestamp: Date.now(),
                toolCalls: toolCallRecords.length ? toolCallRecords : undefined,
              },
            ]);
            persistRound(replyContent);
          }
        } catch (err: any) {
          const msg = err?.message ?? String(err);
          log.addLog({
            level: 'error',
            category: 'application',
            source: 'save_to_editor',
            message: `调用失败: ${msg}`,
            detail: err?.stack,
            url: '/api/chat/with-tools',
            method: 'POST',
          });
          const replyContent = `写入编辑器时出错：${msg}`;
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: replyContent, timestamp: Date.now() },
          ]);
          persistRound(replyContent);
        }
        setIsLoading(false);
        return;
      }

      // 后续对话：修改当前 AI 文档内容（主脑 edit_current_document 场景）
      if (intent === 'edit_current_document' && activeAiWindowId && activeAiContent != null) {
          const editMessages = [
            { role: 'user' as const, content: `【当前文档内容】\n${activeAiContent}\n\n【用户要求】\n${text}` },
          ];
          aiDoc.setContent(activeAiWindowId, '');
          aiDoc.setStreaming(activeAiWindowId, true);
          let fullContent = '';
          await api.chatStream(
            {
              messages: editMessages,
              providerId,
              modelId: sel?.modelId ?? '__custom__',
              scene: 'edit_current_document',
              computerContext: computerContextStr,
              taskSummary: taskSummaryStr,
              memory: memoryStr,
            },
            (chunk) => {
              fullContent += chunk;
              aiDoc.appendContent(activeAiWindowId, chunk);
            },
            signal,
          );
          aiDoc.setStreaming(activeAiWindowId, false);
          const replyContent = '已按你的要求更新编辑器中的内容，请确认后保存。';
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: replyContent, timestamp: Date.now() },
          ]);
          persistRound(replyContent);
          if (fullContent.trim()) {
            api.memoryConsiderCapture({
              userMessage: text,
              assistantReply: fullContent.trim(),
              providerId,
              modelId: sel?.modelId ?? '__custom__',
              vectorConfig,
            }).catch(() => {});
          }
          setIsLoading(false);
          return;
      }

      {
        // 普通对话：走设置中的大模型（P2）
        const llmConfig = useLLMConfigStore.getState().llmConfig;
        const sel = llmConfig.defaultByModality?.chat;
        const providerId = sel?.providerId ?? llmConfig.providers[0]?.id;
        const modelId = sel?.modelId ?? '__custom__';
        const provider = llmConfig.providers.find((p) => p.id === providerId);

        if (!providerId || !provider) {
          const replyContent = '请先在「系统设置 → 大模型配置」中添加提供商并选择聊天默认模型。';
          setMessages((prev) => [
            ...prev,
            { id: `msg-${Date.now()}`, role: 'assistant', content: replyContent, timestamp: Date.now() },
          ]);
          persistRound(replyContent);
        } else {
          // 普通对话走 Agent 流式：展示工具调用进度，支持 Cursor 风格可展开操作
          const replyId = `msg-${Date.now()}`;
          const replyTimestamp = Date.now();
          setMessages((prev) => [
            ...prev,
            {
              id: replyId,
              role: 'assistant',
              content: '',
              timestamp: replyTimestamp,
              toolCalls: [],
            },
          ]);
          const streamedToolCalls: ToolCallRecord[] = [];
          try {
            const chatMessages = getMessagesForChat(messages, userMsg, DEFAULT_MAX_CHAT_ROUNDS);
            const requestId = crypto.randomUUID();
            pendingRunRequestRef.current = sid ? { sessionId: sid, requestId } : null;
            const fullReply = await api.chatAgentStream(
              {
                messages: chatMessages,
                providerId,
                modelId,
                scene: 'normal_chat',
                sessionId: sid || undefined,
                requestId,
                userMessage: { content: displayContent, images: referenceImagePaths, attachedFiles: attachedFiles.map((file, index) => ({ name: file.name, path: attachedFilePaths[index] ?? '' })) },
                computerContext: computerContextStr,
                taskSummary: taskSummaryStr,
                memory: memoryStr,
                agentId: selectedAgentId ?? undefined,
                referenceImagePaths: referenceImagePaths.length > 0 ? referenceImagePaths : undefined,
                attachedFilePaths: attachedFilePaths.length > 0 ? attachedFilePaths : undefined,
                loadedToolNames: loadedToolNamesRef.current.length > 0 ? loadedToolNamesRef.current : undefined,
              },
              (ev) => {
                if (ev.type === 'tool_start' && ev.id && ev.toolName) {
                  const existing = streamedToolCalls.findIndex((toolCall) => toolCall.id === ev.id);
                  const nextToolCall: ToolCallRecord = {
                    id: ev.id,
                    toolName: ev.toolName,
                    status: 'running',
                    input: ev.input as Record<string, unknown>,
                  };
                  if (existing >= 0) streamedToolCalls[existing] = nextToolCall;
                  else streamedToolCalls.push(nextToolCall);
                } else if (ev.type === 'tool_complete' && ev.id) {
                  const existing = streamedToolCalls.findIndex((toolCall) => toolCall.id === ev.id);
                  if (existing >= 0) {
                    streamedToolCalls[existing] = {
                      ...streamedToolCalls[existing],
                      status: ev.error ? 'failed' : 'completed',
                      output: ev.output,
                      error: ev.error,
                      duration: ev.duration,
                    };
                  }
                }
                setMessages((prev) => {
                  const idx = prev.findIndex((m) => m.id === replyId);
                  if (idx < 0) return prev;
                  const tcList = [...(prev[idx].toolCalls ?? [])];
                  if (ev.type === 'tool_start' && ev.id && ev.toolName) {
                    const existing = tcList.findIndex((t) => t.id === ev.id);
                    if (existing >= 0) {
                      tcList[existing] = { ...tcList[existing], status: 'running' };
                    } else {
                      tcList.push({
                        id: ev.id,
                        toolName: ev.toolName,
                        status: 'running',
                        input: ev.input as Record<string, unknown>,
                      });
                    }
                  } else if (ev.type === 'tool_complete' && ev.id) {
                    const i = tcList.findIndex((t) => t.id === ev.id);
                    if (i >= 0) {
                      tcList[i] = {
                        ...tcList[i],
                        status: ev.error ? 'failed' : 'completed',
                        output: ev.output,
                        error: ev.error,
                        duration: ev.duration,
                      };
                    }
                  }
                  const next = [...prev];
                  next[idx] = { ...next[idx], toolCalls: tcList };
                  return next;
                });
              },
              {
                signal,
                onPlan: chatRun.onPlan,
                onRunStarted: (run) => {
                  if (sendEpoch !== sendEpochRef.current) return;
                  activeRunIdRef.current = run.runId;
                  chatRun.track(run);
                  setMessages((previous) => previous.map((message) => message.id === replyId ? { ...message, runId: run.runId } : message));
                },
                onContentChunk: (chunk) => {
                  setMessages((prev) => {
                    const idx = prev.findIndex((m) => m.id === replyId);
                    if (idx < 0) return prev;
                    const next = [...prev];
                    next[idx] = { ...next[idx], content: (next[idx].content || '') + chunk };
                    return next;
                  });
                },
              },
            );
            if (sendEpoch !== sendEpochRef.current) return;
            const content = typeof fullReply === 'string' ? fullReply : fullReply?.content ?? '';
            if (fullReply && typeof fullReply === 'object' && Array.isArray(fullReply.loadedToolNames)) {
              loadedToolNamesRef.current = fullReply.loadedToolNames;
            }
            const trimmed = (content ?? '').trim();
            setMessages((prev) => {
              const idx = prev.findIndex((m) => m.id === replyId);
              if (idx < 0) return prev;
              const next = [...prev];
              next[idx] = { ...next[idx], content: trimmed || '（无回复内容）' };
              return next;
            });
            if (trimmed && (!fullReply.status || fullReply.status === 'completed')) {
              api
                .suggestFollowUps({
                  userMessage: text,
                  assistantReply: trimmed,
                  providerId,
                  modelId,
                })
                .then((r) => {
                  if (r?.suggestions?.length) {
                    setMessages((prev) => {
                      const idx = prev.findIndex((m) => m.id === replyId);
                      if (idx < 0) return prev;
                      const next = [...prev];
                      next[idx] = { ...next[idx], suggestedFollowUps: r.suggestions };
                      return next;
                    });
                  }
                })
                .catch(() => {});
            }
            if (fullReply.serverPersisted && fullReply.runId) {
              void api.getChatRun(fullReply.runId).then(chatRun.accept).catch(() => {});
            } else persistRound(trimmed || '（无回复内容）', undefined, streamedToolCalls);
          } catch (err: any) {
            if (err?.name === 'AbortError') {
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === replyId);
                if (idx < 0) return prev;
                const next = [...prev];
                next[idx] = { ...next[idx], content: '（已停止）' };
                return next;
              });
              if (!sid) persistRound('（已停止）');
              else void chatRun.refresh();
            } else {
              const { content: errContent, quotaError } = formatChatError(err);
              const fallback = quotaError ? errContent : `对话请求失败：${errContent}\n\n请检查设置中的 Base URL、模型与 API Key 是否正确。`;
              setMessages((prev) => {
                const idx = prev.findIndex((m) => m.id === replyId);
                if (idx < 0) return prev;
                const next = [...prev];
                next[idx] = { ...next[idx], content: fallback, quotaError };
                return next;
              });
              if (!sid) persistRound(fallback);
              else void chatRun.refresh();
            }
          }
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setMessages((prev) => [
          ...prev,
          { id: `msg-${Date.now()}`, role: 'assistant', content: '（已停止）', timestamp: Date.now() },
        ]);
        persistRound('（已停止）');
      } else {
        const { content: errContent, quotaError } = formatChatError(err);
        const fallback = quotaError ? errContent : `操作失败: ${errContent}\n\n请检查后端服务是否正常运行。`;
        setMessages((prev) => [
          ...prev,
          { id: `msg-${Date.now()}`, role: 'assistant', content: fallback, timestamp: Date.now(), quotaError },
        ]);
        persistRound(fallback);
      }
    } finally {
      if (sendEpoch === sendEpochRef.current) {
        pendingRunRequestRef.current = null;
        setIsLoading(false);
      }
    }
  }, [messages, input, selectedSkills, attachedImages, attachedFiles, isLoading, isSessionLoading, addNotification, ensureSessionId, refreshSessions, selectedAgentId, uploadAttachedImagesToSandbox, uploadAttachedFilesToSandbox, formatChatError, chatRun.isRunning, chatRun.restoring, chatRun.track, chatRun.accept, chatRun.refresh]);

  // 桌面端打开对话时直接把光标放进输入框；触屏设备不自动弹出键盘。
  useEffect(() => {
    if (isSessionLoading || embeddedInMobile) return;
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [isSessionLoading, currentSessionId, embeddedInMobile]);

  // 意图入口（启动器）交来的一句话：接着当前对话开始；助手正忙时只留成草稿。
  const pendingIntent = useIntentStore((s) => s.pending);
  useEffect(() => {
    if (!pendingIntent) return;
    const delivery = decideIntentDelivery({
      sessionLoading: isSessionLoading,
      busy: isLoading || chatRun.isRunning || chatRun.restoring,
      hasSession: currentSessionId !== null,
    });
    if (delivery === 'wait') return;
    const intent = useIntentStore.getState().take(pendingIntent.id);
    if (!intent) return;
    if (delivery === 'draft') {
      setInput((current) => appendChatExample(current, intent.text));
      addNotification({ type: 'info', title: '助手正在忙', message: '这件事已放进输入框，当前任务结束后可直接发送。' });
      return;
    }
    void sendMessage(intent.text);
  }, [pendingIntent, isSessionLoading, isLoading, chatRun.isRunning, chatRun.restoring, currentSessionId, setInput, addNotification, sendMessage]);

  /** 复制消息正文到剪贴板 */
  const copyMessage = useCallback((msg: Message) => {
    const text = typeof msg.content === 'string' ? msg.content : String(msg.content ?? '');
    if (!text) {
      addNotification({ type: 'error', title: '复制失败', message: '消息内容为空' });
      return;
    }

    // 优先使用 navigator.clipboard，不可用时使用 fallback
    const doCopy = () => {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(
          () => addNotification({ type: 'info', title: '已复制', message: '消息已复制到剪贴板' }),
          () => fallbackCopy(text),
        );
      } else {
        fallbackCopy(text);
      }
    };

    const fallbackCopy = (copyText: string) => {
      const textarea = document.createElement('textarea');
      textarea.value = copyText;
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      textarea.style.top = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      try {
        const ok = document.execCommand('copy');
        if (ok) {
          addNotification({ type: 'info', title: '已复制', message: '消息已复制到剪贴板' });
        } else {
          addNotification({ type: 'error', title: '复制失败', message: '无法写入剪贴板' });
        }
      } catch {
        addNotification({ type: 'error', title: '复制失败', message: '无法写入剪贴板' });
      } finally {
        document.body.removeChild(textarea);
      }
    };

    doCopy();
  }, [addNotification]);

  /** 删除一条消息（不删欢迎语）；若有当前会话则同步删除云端 */
  const deleteMessage = useCallback(
    (msgId: string) => {
      if (msgId === 'welcome') return;
      if (currentSessionId) {
        api.deleteChatMessage(currentSessionId, msgId).catch(() => {});
      }
      setMessages((prev) => prev.filter((m) => m.id !== msgId));
    },
    [currentSessionId],
  );

  /** 编辑消息并重新生成：更新内容 → 删除后续消息 → 触发重新发送 */
  const handleEditSubmit = useCallback(async () => {
    if (!editingMessageId || !editingContent.trim() || isLoading || isSessionLoading) return;
    const trimmed = editingContent.trim();
    const idx = messages.findIndex((m) => m.id === editingMessageId);
    if (idx < 0) return;
    // 更新消息内容
    setMessages((prev) => prev.map((m) => (m.id === editingMessageId ? { ...m, content: trimmed } : m)));
    if (currentSessionId) await api.updateChatMessage(editingMessageId, trimmed).catch(() => {});
    // 删除后续所有消息（包括后续的 AI 回复和用户消息）
    const subsequent = messages.slice(idx + 1);
    const removal = subsequent.map((m) => {
      if (currentSessionId && m.id !== 'welcome') api.deleteChatMessage(currentSessionId, m.id).catch(() => {});
      return m.id;
    });
    setMessages((prev) => prev.filter((m) => !removal.includes(m.id)));
    setEditingMessageId(null);
    setEditingContent('');
    // 触发重新发送
    await sendMessage(trimmed);
  }, [editingMessageId, editingContent, messages, currentSessionId, isLoading, isSessionLoading, sendMessage]);

  /** 重试：删除当前 AI 消息并用上一条用户消息重新请求 */
  const retryAssistantMessage = useCallback(async (assistantMsg: Message) => {
    if (assistantMsg.role !== 'assistant' || isLoading || isSessionLoading || chatRun.isRunning || chatRun.restoring) return;
    const sendEpoch = ++sendEpochRef.current;
    activeRunIdRef.current = null;
    pendingRunRequestRef.current = null;
    const idx = messages.findIndex((m) => m.id === assistantMsg.id);
    if (idx <= 0) return;
    const prevMsg = messages[idx - 1];
    if (prevMsg.role !== 'user') return;
    const messagesAfterRemoval = messages.filter((m) => m.id !== assistantMsg.id);
    const replyId = `msg-${Date.now()}`;
    setMessages((prev) => [
      ...prev.filter((m) => m.id !== assistantMsg.id),
      { id: replyId, role: 'assistant' as const, content: '', timestamp: Date.now(), toolCalls: [] },
    ]);
    setIsLoading(true);
    abortControllerRef.current = new AbortController();
    const signal = abortControllerRef.current.signal;
    const desktopState = useDesktopStore.getState();
    const configState = useConfigStore.getState();
    const connectionState = useConnectionStore.getState();
    const computerContextStr = formatComputerContextForPrompt(
      buildComputerContext({
        windows: desktopState.windows,
        activeWindowId: desktopState.activeWindowId,
        tasks: useTaskStore.getState().tasks,
        taskbarPinned: configState.taskbarPinned,
        notifications: connectionState.notifications,
      }),
    );
    const taskSummaryStr = formatTaskSummaryForPrompt(useTaskStore.getState().tasks);
    const llmConfig = useLLMConfigStore.getState().llmConfig;
    const vectorSel = llmConfig?.defaultByModality?.vector;
    const vectorConfig =
      vectorSel?.providerId && vectorSel?.modelId
        ? {
            providerId: vectorSel.providerId,
            modelId: vectorSel.modelId,
            baseUrl: llmConfig?.providers?.find((p: { id: string }) => p.id === vectorSel.providerId)?.baseUrl ?? '',
            apiKey: '', // API Key 由服务器端统一管理，前端不存储
          }
        : undefined;
    let memoryStr = '';
    if (vectorConfig) {
      try {
        const recallRes = await api.memoryRecall({ query: prevMsg.content, days: 30, vectorConfig });
        memoryStr = recallRes?.content ?? '';
      } catch {
        /* 召回失败则继续，由服务端补召回 */
      }
    }
    const sel = llmConfig?.defaultByModality?.chat;
    const providerId = sel?.providerId ?? llmConfig?.providers?.[0]?.id;
    const provider = llmConfig?.providers?.find((p: { id: string }) => p.id === providerId);
    if (!providerId || !provider) {
      setMessages((prev) => {
        const i = prev.findIndex((m) => m.id === replyId);
        if (i < 0) return prev;
        const next = [...prev];
        next[i] = { ...next[i], content: '请先在「系统设置 → 大模型配置」中配置聊天模型。' };
        return next;
      });
      setIsLoading(false);
      return;
    }
    try {
      const chatMessages = getMessagesForChat(messagesAfterRemoval, prevMsg, DEFAULT_MAX_CHAT_ROUNDS);
      const requestId = crypto.randomUUID();
      pendingRunRequestRef.current = currentSessionId ? { sessionId: currentSessionId, requestId } : null;
      const fullReply = await api.chatAgentStream(
        {
          messages: chatMessages,
          providerId,
          modelId: sel?.modelId ?? '__custom__',
          scene: 'normal_chat',
          sessionId: currentSessionId ?? undefined,
          requestId,
          userMessage: { content: prevMsg.content, images: prevMsg.images, attachedFiles: prevMsg.attachedFiles },
          computerContext: computerContextStr,
          taskSummary: taskSummaryStr,
          memory: memoryStr,
          agentId: selectedAgentId ?? undefined,
          loadedToolNames: loadedToolNamesRef.current.length > 0 ? loadedToolNamesRef.current : undefined,
        },
        (ev) => {
          setMessages((prev) => {
            const i = prev.findIndex((m) => m.id === replyId);
            if (i < 0) return prev;
            const tcList = [...(prev[i].toolCalls ?? [])];
            if (ev.type === 'tool_start' && ev.id && ev.toolName) {
              const existing = tcList.findIndex((t) => t.id === ev.id);
              if (existing >= 0) tcList[existing] = { ...tcList[existing], status: 'running' };
              else tcList.push({ id: ev.id, toolName: ev.toolName, status: 'running', input: ev.input as Record<string, unknown> });
            } else if (ev.type === 'tool_complete' && ev.id) {
              const j = tcList.findIndex((t) => t.id === ev.id);
              if (j >= 0) tcList[j] = { ...tcList[j], status: ev.error ? 'failed' : 'completed', output: ev.output, error: ev.error, duration: ev.duration };
            }
            const next = [...prev];
            next[i] = { ...next[i], toolCalls: tcList };
            return next;
          });
        },
        {
          signal,
          onPlan: chatRun.onPlan,
          onRunStarted: (run) => {
            if (sendEpoch !== sendEpochRef.current) return;
            activeRunIdRef.current = run.runId;
            chatRun.track(run);
            setMessages((previous) => previous.map((message) => message.id === replyId ? { ...message, runId: run.runId } : message));
          },
          onContentChunk: (chunk) => {
            setMessages((prev) => {
              const i = prev.findIndex((m) => m.id === replyId);
              if (i < 0) return prev;
              const next = [...prev];
              next[i] = { ...next[i], content: (next[i].content || '') + chunk };
              return next;
            });
          },
        },
      );
      if (sendEpoch !== sendEpochRef.current) return;
      const content = typeof fullReply === 'string' ? fullReply : fullReply?.content ?? '';
      if (fullReply && typeof fullReply === 'object' && Array.isArray(fullReply.loadedToolNames)) {
        loadedToolNamesRef.current = fullReply.loadedToolNames;
      }
      const trimmed = (content ?? '').trim();
      setMessages((prev) => {
        const i = prev.findIndex((m) => m.id === replyId);
        if (i < 0) return prev;
        const next = [...prev];
        next[i] = { ...next[i], content: trimmed || '（无回复内容）' };
        return next;
      });
      if (trimmed && (!fullReply.status || fullReply.status === 'completed')) {
        api
          .suggestFollowUps({
            userMessage: prevMsg.content,
            assistantReply: trimmed,
            providerId,
            modelId: sel?.modelId ?? '__custom__',
          })
          .then((r) => {
            if (r?.suggestions?.length) {
              setMessages((prev) => {
                const i = prev.findIndex((m) => m.id === replyId);
                if (i < 0) return prev;
                const next = [...prev];
                next[i] = { ...next[i], suggestedFollowUps: r.suggestions };
                return next;
              });
            }
          })
          .catch(() => {});
      }
    } catch (err: any) {
      if (currentSessionId) void chatRun.refresh();
      if (err?.name === 'AbortError') {
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === replyId);
          if (i < 0) return prev;
          const next = [...prev];
          next[i] = { ...next[i], content: '（已停止）' };
          return next;
        });
      } else {
        const { content: errContent, quotaError } = formatChatError(err);
        const fallback = quotaError ? errContent : `对话请求失败：${errContent}\n\n请检查设置中的 Base URL、模型与 API Key 是否正确。`;
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === replyId);
          if (i < 0) return prev;
          const next = [...prev];
          next[i] = { ...next[i], content: fallback, quotaError };
          return next;
        });
      }
    } finally {
      if (sendEpoch === sendEpochRef.current) {
        pendingRunRequestRef.current = null;
        setIsLoading(false);
      }
    }
  }, [messages, isLoading, isSessionLoading, addNotification, ensureSessionId, refreshSessions, selectedAgentId, formatChatError, currentSessionId, chatRun.isRunning, chatRun.restoring, chatRun.track, chatRun.refresh]);

  const progressPanel=(<ChatRunPanel run={chatRun.run} error={chatRun.error} onStop={() => void chatRun.stop()} onResume={() => void chatRun.resume()} onRefresh={chatRun.refresh} onRunChanged={chatRun.follow} sessionId={currentSessionId} onOpen={(artifact) => openDeliverable({ id: artifact.path, kind: getDeliverableKind(artifact.path), name: artifact.name, path: artifact.path, sourceMessageId: '', source: 'tool', createdAt: Date.now(), remote: false })} />);

  // Available models for comparison
  const availableModelsForCompare = (() => {
    const llmState = useLLMConfigStore.getState();
    const allModels: Array<{ providerId: string; modelId: string; label: string }> = [];
    for (const provider of llmState.llmConfig.providers ?? []) {
      const imported = llmState.importedModelsByProvider[provider.id] ?? [];
      for (const model of imported) {
        allModels.push({ providerId: provider.id, modelId: model.id, label: `${provider.name ?? provider.id}/${model.id}` });
      }
    }
    return allModels.slice(0, 20);
  })();

  return (
    <div className="h-full flex chat-theme relative" data-simple={!showAdvancedTools}>
      {/* 会话列表侧边栏 */}
      {sidebarOpen && (
        <div className="w-full sm:w-64 sm:h-full shrink-0 border-r border-white/[0.07] bg-gradient-to-b from-[#10131A]/98 to-[#090B10]/98 backdrop-blur-xl flex flex-col absolute sm:relative inset-x-0 top-12 sm:top-0 bottom-0 sm:bottom-auto z-30">
          <div className="px-3 pt-3 pb-2 border-b border-white/[0.06]">
            <div className="flex items-center justify-between mb-2.5">
              <div>
                <div className="text-xs font-semibold text-gray-100">会话</div>
                <div className="text-[9px] text-gray-500 mt-0.5">{sessions.length} 个对话</div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  className="relative w-7 h-7 rounded-lg flex items-center justify-center text-gray-500 hover:text-gray-200 hover:bg-white/[0.06] transition-colors"
                  onClick={() => setStatsOpen(true)}
                  title="会话统计"
                >
                  <BarChart2 size={13} />
                </button>
                <button
                  type="button"
                  className={`relative w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${showStarred ? 'bg-amber-500/15 text-amber-300' : 'text-gray-500 hover:text-gray-200 hover:bg-white/[0.06]'}`}
                  onClick={() => setShowStarred((value) => !value)}
                  title="收藏消息"
                >
                  <Star size={13} />
                  {allBookmarks.length > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-3 h-3 px-0.5 rounded-full bg-amber-400 text-[8px] leading-3 text-[#17120A] text-center font-bold">
                      {allBookmarks.length > 9 ? '9+' : allBookmarks.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  className={`relative w-7 h-7 rounded-lg flex items-center justify-center transition-colors ${showArchived ? 'bg-amber-500/15 text-amber-300' : 'text-gray-500 hover:text-gray-200 hover:bg-white/[0.06]'}`}
                  onClick={() => setShowArchived((value) => !value)}
                  title="已归档会话"
                >
                  <Archive size={13} />
                </button>
              </div>
            </div>
            <button
              type="button"
              className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-gradient-to-r from-amber-500/25 to-orange-500/15 border border-amber-400/15 hover:border-amber-400/30 hover:from-amber-500/30 hover:to-orange-500/20 text-amber-50 text-xs font-medium shadow-[0_8px_30px_rgba(245,158,11,0.08)] transition-all"
              onClick={startNewChat}
            >
              <MessageSquarePlus size={14} />
              开始新对话
            </button>
          </div>
          <div className="px-3 pt-2.5 pb-1 space-y-1.5">
            <div className="relative">
              <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-600 pointer-events-none" />
            <input
              type="text"
              placeholder="搜索会话..."
                className="w-full bg-white/[0.035] border border-white/[0.06] rounded-lg pl-7 pr-2 py-2 text-[11px] text-gray-200 placeholder:text-gray-600 outline-none focus:border-amber-500/30 focus:bg-white/[0.05] transition-colors"
              value={sessionSearch}
              onChange={(e) => setSessionSearch(e.target.value)}
            />
            </div>
            <div className="relative">
              <Sparkles size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-600 pointer-events-none" />
            <input
              ref={globalSearchInputRef}
              type="text"
                placeholder="搜索全部消息内容..."
                className="w-full bg-white/[0.025] border border-white/[0.05] rounded-lg pl-7 pr-2 py-2 text-[11px] text-gray-200 placeholder:text-gray-600 outline-none focus:border-amber-500/30 focus:bg-white/[0.05] transition-colors"
              value={globalSearchQuery}
              onChange={(e) => setGlobalSearchQuery(e.target.value)}
            />
            </div>
          </div>
          {globalSearchQuery.trim() && (
            <div className="px-2 mb-1 max-h-48 overflow-auto">
              {globalSearchResults.length === 0 ? (
                <div className="text-[10px] text-gray-400/60 px-3 py-2">无结果</div>
              ) : (
                globalSearchResults.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/[0.03] text-gray-400 text-[10px] leading-snug mb-0.5"
                    onClick={() => {
                      if (currentSessionId !== r.sessionId) selectSession(r.sessionId);
                      setTimeout(() => {
                        document.getElementById(`msg-${r.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        document.getElementById(`msg-${r.id}`)?.classList.add('highlight-flash');
                      }, 300);
                      setGlobalSearchQuery('');
                    }}
                  >
                    <div className="text-[9px] text-amber-400/70 truncate mb-0.5">
                      {r.sessionTitle || '会话'} · {r.role === 'user' ? '用户' : '助手'}
                    </div>
                    <div className="truncate opacity-80">{r.snippet}</div>
                  </button>
                ))
              )}
            </div>
          )}
          {/* Tag filter chips */}
          {(() => {
            const allTags = [...new Set(sessions.flatMap((s) => s.tags))].sort();
            if (allTags.length === 0) return null;
            return (
              <div className="px-2 mb-1 flex flex-wrap gap-1">
                {allTags.map((tag) => (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setSessionSearch((prev) => prev === `#${tag}` ? '' : `#${tag}`)}
                    className={`text-[10px] px-1.5 py-0.5 rounded-full border transition-colors ${
                      sessionSearch === `#${tag}`
                        ? 'bg-amber-500/30 border-amber-500/30 text-amber-400'
                        : 'bg-[#161616] border-white/5 text-gray-400 hover:border-gray-500'
                    }`}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            );
          })()}
          {showStarred && (
            <div className="flex-1 overflow-auto px-2 pb-2 space-y-0.5">
              <div className="text-[10px] text-gray-400 px-3 py-1 flex items-center gap-1">
                <Star size={10} /> 全部收藏 ({allBookmarks.length})
              </div>
              {allBookmarks.length === 0 ? (
                <div className="text-[10px] text-gray-400/60 px-3 py-2">暂无收藏</div>
              ) : (
                allBookmarks.map((msg) => {
                  const session = sessions.find((s) => s.id === msg.sessionId);
                  const isCurrentSession = currentSessionId === msg.sessionId;
                  return (
                    <button
                      key={msg.id}
                      type="button"
                      className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/5 text-gray-400 text-[10px] leading-snug"
                      onClick={() => {
                        if (isCurrentSession) {
                          document.getElementById(`msg-${msg.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          document.getElementById(`msg-${msg.id}`)?.classList.add('highlight-flash');
                        } else {
                          selectSession(msg.sessionId);
                        }
                      }}
                    >
                      <div className="flex items-center gap-1 text-amber-400 mb-0.5">
                        <Star size={9} />
                        <span className="text-gray-400/70 truncate flex-1">
                          {session?.title?.trim() || '会话'} {isCurrentSession ? '' : '→'}
                        </span>
                      </div>
                      <div className="truncate opacity-80">{msg.content?.slice(0, 60)}</div>
                      <div className="text-[9px] text-gray-400/50 mt-0.5">
                        {new Date(msg.createdAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
          {showArchived && (
            <div className="flex-1 overflow-auto px-2 pb-2 space-y-0.5">
              <div className="text-[10px] text-yellow-400/70 px-3 py-1 flex items-center gap-1">
                <Archive size={10} /> 已归档会话 ({archivedSessions.length})
              </div>
              {archivedSessions.length === 0 ? (
                <div className="text-[10px] text-gray-400/60 px-3 py-2">暂无归档会话</div>
              ) : (
                archivedSessions.map((s) => (
                  <div
                    key={s.id}
                    className={`group flex items-center gap-0.5 rounded-lg ${currentSessionId === s.id ? 'bg-yellow-500/20' : 'hover:bg-white/5'}`}
                  >
                    <button
                      type="button"
                      className={`flex-1 min-w-0 text-left px-3 py-1.5 rounded-lg text-xs transition-colors truncate flex flex-col gap-0.5 ${
                        currentSessionId === s.id ? 'text-yellow-400' : 'text-gray-400 hover:text-gray-200'
                      }`}
                      onClick={() => selectSession(s.id)}
                    >
                      <span className="truncate">{s.title?.trim() || '新对话'}</span>
                      {s.tags.length > 0 && (
                        <span className="flex gap-0.5 flex-wrap">
                          {s.tags.slice(0, 3).map((tag) => (
                            <span key={tag} className="text-[9px] px-1 py-0 rounded-full bg-yellow-500/20 text-yellow-400">#{tag}</span>
                          ))}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className="shrink-0 p-1.5 rounded text-gray-400 hover:bg-white/10 hover:text-green-400 opacity-0 group-hover:opacity-100 transition-opacity"
                      title="取消归档"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.unarchiveSession(s.id).then(() => loadArchivedSessions()).catch(() => {});
                      }}
                    >
                      <ArchiveRestore size={12} />
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
          {!showStarred && !showArchived && (
            <div className="flex-1 overflow-auto px-2.5 pb-3">
            {groupedSessions.length === 0 && (
              <div className="mx-1 mt-6 rounded-xl border border-dashed border-white/[0.08] px-4 py-6 text-center">
                <MessageSquare size={20} className="mx-auto mb-2 text-gray-600" />
                <div className="text-[11px] text-gray-400">没有找到相关会话</div>
                <div className="mt-1 text-[9px] text-gray-600">换个关键词，或开始一段新对话</div>
              </div>
            )}
            {groupedSessions.map((sessionGroup) => (
              <section key={sessionGroup.label} className="mb-2.5">
                <div className="sticky top-0 z-10 flex items-center justify-between bg-[#0B0D12]/95 px-1.5 py-1.5 backdrop-blur">
                  <span className="text-[9px] font-medium uppercase tracking-[0.12em] text-gray-600">
                    {sessionGroup.label}
                  </span>
                  <span className="text-[9px] text-gray-700">{sessionGroup.sessions.length}</span>
                </div>
                <div className="space-y-1">
                  {sessionGroup.sessions.map((s) => (
              <div
                key={s.id}
                className={`group relative flex items-center rounded-xl border transition-all ${
                  currentSessionId === s.id
                    ? 'border-amber-400/20 bg-gradient-to-r from-amber-500/15 to-amber-500/[0.04] shadow-[inset_2px_0_0_rgba(251,191,36,0.55)]'
                    : 'border-transparent bg-white/[0.018] hover:border-white/[0.07] hover:bg-white/[0.045]'
                }`}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-start gap-2.5 px-2.5 py-2 text-left"
                  onClick={() => selectSession(s.id)}
                >
                  <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${
                    currentSessionId === s.id ? 'bg-amber-400/15 text-amber-300' : 'bg-white/[0.045] text-gray-600'
                  }`}>
                    {s.isPinned ? <Pin size={11} /> : <MessageSquare size={11} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`flex items-center gap-1.5 text-[11px] font-medium leading-4 ${
                      currentSessionId === s.id ? 'text-amber-100' : 'text-gray-300'
                    }`}>
                      <span className="truncate" title={s.title?.trim() || getSessionDisplayTitle(s)}>
                        {getSessionDisplayTitle(s)}
                      </span>
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[9px] leading-3 text-gray-600">
                      <span className="shrink-0">{formatSessionTime(s)}</span>
                      {s.summary && s.title?.trim() && (
                        <>
                          <span className="text-gray-700">·</span>
                          <span className="truncate" title={s.summary}>{s.summary}</span>
                        </>
                      )}
                    </span>
                    {s.tags.length > 0 && (
                      <span className="mt-1 flex gap-1 overflow-hidden">
                        {s.tags.slice(0, 2).map((tag) => (
                          <span key={tag} className="max-w-[72px] truncate rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[8px] text-amber-400/80">#{tag}</span>
                        ))}
                        {s.tags.length > 2 && <span className="text-[8px] leading-4 text-gray-600">+{s.tags.length - 2}</span>}
                      </span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  className={`mr-1.5 shrink-0 rounded-lg p-1.5 text-gray-600 transition-all hover:bg-white/10 hover:text-gray-200 ${
                    sessionDropdownId === s.id ? 'bg-white/10 text-gray-200' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                  }`}
                  title="更多操作"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSessionDropdownId(sessionDropdownId === s.id ? null : s.id);
                  }}
                >
                  <Ellipsis size={12} />
                </button>
                {sessionDropdownId === s.id && (
                <div className="absolute right-0 top-full mt-1 bg-[#161616] border border-white/10 rounded-lg shadow-xl z-50 py-1 min-w-[150px]">
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      title="重命名"
                      onClick={(e) => {
                        e.stopPropagation();
                        const newTitle = window.prompt('会话标题', s.title?.trim() || '新对话');
                        if (newTitle !== null && newTitle.trim()) updateSessionTitle(s.id, newTitle.trim());
                      }}
                    >
                      <Pencil size={12} /> 重命名
                    </button>
                    <button
                      type="button"
                      className={`w-full text-left px-3 py-1.5 text-xs flex items-center gap-2 ${
                        s.isPinned ? 'text-amber-400' : 'text-gray-200 hover:bg-white/10'
                      }`}
                      title={s.isPinned ? '取消置顶' : '置顶会话'}
                      onClick={(e) => { e.stopPropagation(); togglePin(s.id); }}
                    >
                      <Pin size={12} /> {s.isPinned ? '取消置顶' : '置顶'}
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      title="标签"
                      onClick={(e) => {
                        e.stopPropagation();
                        const tagInput = window.prompt('添加标签（多个用逗号分隔）', s.tags.join(', '));
                        if (tagInput !== null) {
                          const tags = tagInput.split(',').map((t) => t.trim()).filter(Boolean);
                          updateSessionTags(s.id, tags);
                        }
                      }}
                    >
                      <span className="text-[10px] font-bold w-3 text-center">#</span> 标签
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      title="AI 自动标签"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!chatProviderId) { addNotification({ type: 'warning', title: '请先配置 AI 模型', message: '' }); return; }
                        try {
                          await autoTag(s.id, chatProviderId, chatModelId, chatBaseUrl);
                          addNotification({ type: 'info', title: '标签已更新', message: '' });
                        } catch {
                          addNotification({ type: 'error', title: '自动标签失败', message: '' });
                        }
                      }}
                    >
                      <Wand2 size={12} /> AI 自动标签
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      title="归档会话"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleArchive(s.id);
                      }}
                    >
                      <Archive size={12} /> 归档
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      title="生成摘要"
                      onClick={async (e) => {
                        e.stopPropagation();
                        if (!chatProviderId) { addNotification({ type: 'warning', title: '请先配置 AI 模型', message: '' }); return; }
                        try {
                          await generateSummary(s.id, chatProviderId, chatModelId, chatBaseUrl);
                          addNotification({ type: 'info', title: '摘要已生成', message: '' });
                        } catch {
                          addNotification({ type: 'error', title: '摘要生成失败', message: '' });
                        }
                      }}
                    >
                      <Sparkles size={12} /> 生成摘要
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      title="分享链接"
                      onClick={async (e) => {
                        e.stopPropagation();
                        try {
                          const { token } = await api.shareChatSession(s.id);
                          const url = window.location.origin + '/shared/' + token;
                          await navigator.clipboard.writeText(url);
                          addNotification({ type: 'info', title: '已复制', message: '分享链接已复制到剪贴板（7天有效）' });
                        } catch {
                          addNotification({ type: 'error', title: '分享失败', message: '请重试' });
                        }
                      }}
                    >
                      <Link size={12} /> 分享链接
                    </button>
                    <div className="border-t border-white/10 my-1" />
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={(e) => { e.stopPropagation(); window.open(api.exportChatSessionMarkdown(s.id), '_blank'); }}
                    >
                      <FileText size={12} /> 导出 Markdown
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={(e) => { e.stopPropagation(); window.open(api.exportChatSessionHtml(s.id), '_blank'); }}
                    >
                      <FileText size={12} /> 导出 HTML
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.exportChatSessionPdf(s.id).catch(console.error);
                      }}
                    >
                      <FileText size={12} /> 导出 PDF
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.exportChatSessionDocx(s.id).catch(console.error);
                      }}
                    >
                      <FileText size={12} /> 导出 Word (DOCX)
                    </button>
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-gray-200 hover:bg-white/10 flex items-center gap-2"
                      onClick={(e) => { e.stopPropagation(); window.open(api.exportChatSessionJson(s.id), '_blank'); }}
                    >
                      <FileText size={12} /> 导出 JSON
                    </button>
                    <div className="border-t border-white/10 my-1" />
                    <button
                      type="button"
                      className="w-full text-left px-3 py-1.5 text-xs text-red-400 hover:bg-red-500/10 flex items-center gap-2"
                      title="删除会话"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (window.confirm('确定删除该会话？')) deleteSession(s.id);
                      }}
                    >
                      <Trash2 size={12} /> 删除会话
                    </button>
                  </div>
                )}
              </div>
                  ))}
                </div>
              </section>
            ))}
            </div>
          )}
        </div>
      )}

      <div className={`flex-1 flex flex-col min-h-0 min-w-0 ${sidebarOpen ? 'hidden sm:flex' : 'flex'}`}>
      {/* Header：手机嵌入模式仅保留会话切换；否则显示完整 header */}
      {embeddedInMobile ? (
        <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b border-white/5 bg-transparent">
          <button
            className="p-2 rounded-lg hover:bg-white/10 text-gray-400 hover:text-gray-200 transition-colors touch-manipulation"
            onClick={() => setSidebarOpen((o) => !o)}
            title={sidebarOpen ? '收起会话列表' : '展开会话列表'}
          >
            {sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeft size={18} />}
          </button>
          <button
            className="text-xs text-gray-400 hover:text-gray-200 px-2 py-1 rounded hover:bg-white/5"
            onClick={startNewChat}
            title="新建对话 (⌘⇧N)"
          >
            开个新话题
          </button>
          <button type="button" aria-expanded={showAdvancedTools} onClick={()=>setShowAdvancedTools(value=>!value)} className="rounded-lg px-3 py-2 text-sm">{showAdvancedTools?'收起更多':'更多功能'}</button>
          {progressPanel}
          <div className="ml-auto"><NotificationCenter /></div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 px-4 py-2.5 border-b border-white/5 bg-[#161616]/50">
          <button
            className="p-1 rounded hover:bg-white/5 text-gray-400 hover:text-gray-200 transition-colors"
            onClick={() => setSidebarOpen((o) => !o)}
            title={sidebarOpen ? '收起会话列表 (⌘B)' : '展开会话列表 (⌘B)'}
          >
            {sidebarOpen ? <PanelLeftClose size={14} /> : <PanelLeft size={14} />}
          </button>
          <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-[#C8A96E] to-amber-600 flex items-center justify-center">
            <Sparkles size={14} className="text-white" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-medium text-gray-200">AI 助手</span>
              {showAdvancedTools && <select
                className="text-[10px] bg-white/5 border border-white/10 rounded px-2 py-1 text-gray-200 focus:ring-1 focus:ring-amber-400 outline-none max-w-[140px] truncate"
                value={selectedAgentId ?? ''}
                onChange={(e) => setSelectedAgentId(e.target.value ? e.target.value : null)}
                title="选择对话对象：默认 AI 助手，或与某智能体对话"
              >
                <option value="">默认 AI 助手</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>}
            </div>
            <div hidden={!showAdvancedTools} className="text-[10px] text-gray-400 mt-0.5 flex items-center gap-1.5 flex-wrap">
              <span>{tasks.length} 个任务</span>
              {sessionElapsed > 0 && (
                <span className="flex items-center gap-0.5 text-amber-400/70">
                  <Clock size={9} />
                  {sessionElapsed < 60
                    ? `${sessionElapsed} 分钟`
                    : `${Math.floor(sessionElapsed / 60)} 小时 ${sessionElapsed % 60 > 0 ? (sessionElapsed % 60) + ' 分钟' : ''}`}
                </span>
              )}
              {contextStats && (
                <button
                  type="button"
                  className={`text-[9px] ml-1 hover:underline ${
                    contextStats.usagePercent > 80 ? 'text-red-400' :
                    contextStats.usagePercent > 60 ? 'text-yellow-400' :
                    'text-green-400/70'
                  }`}
                  title={`约 ${contextStats.estimatedTokens.toLocaleString()} tokens（基于字符数估算）`}
                  onClick={() => setContextTreemapOpen(true)}
                >
                  · {contextStats.estimatedTokens >= 1000
                    ? `~${Math.round(contextStats.estimatedTokens / 1000)}K / ${formatContextLimit(contextStats.modelContextLimit)}`
                    : `~${contextStats.estimatedTokens} / ${formatContextLimit(contextStats.modelContextLimit)}`}
                </button>
              )}
              {selectedAgentId && agents.find((a) => a.id === selectedAgentId) && (
                <span className="ml-1">· 与「{agents.find((a) => a.id === selectedAgentId)!.name}」对话</span>
              )}
              {(sessions.find((s) => s.id === currentSessionId))?.summary && (
                <span className="text-[9px] text-purple-400/70 truncate max-w-[200px] ml-1" title={(sessions.find((s) => s.id === currentSessionId))?.summary ?? ''}>
                  · {(sessions.find((s) => s.id === currentSessionId))?.summary}
                </span>
              )}
            </div>
          </div>
          {showAdvancedTools && currentSessionId && (
            <button
              className="flex items-center gap-1 text-[10px] text-gray-400 hover:text-purple-400 px-2 py-1 rounded hover:bg-white/5 transition-colors"
              onClick={async () => {
                try {
                  const newId = await forkSession(currentSessionId);
                  selectSession(newId);
                  addNotification({ type: 'info', title: '分支已创建', message: '' });
                } catch {
                  addNotification({ type: 'error', title: '分支创建失败', message: '' });
                }
              }}
              title="复制当前会话为新会话"
            >
              <GitBranch size={11} />
              分支
            </button>
          )}
          <button
            type="button"
            className={`flex items-center gap-1 text-[10px] px-2 py-1 rounded transition-colors ${
              sessionDeliverables.length > 0
                ? 'text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20'
                : 'text-gray-500 hover:text-gray-300 hover:bg-white/5'
            }`}
            onClick={() => setDeliverablesOpen(true)}
            title={`查看当前会话交付物（${sessionDeliverables.length}）`}
          >
            <PackageCheck size={11} />
            我的作品
            <span className="min-w-[16px] rounded-full bg-black/20 px-1 text-center text-[9px]">
              {sessionDeliverables.length}
            </span>
          </button>
          {showAdvancedTools && <button
            className="flex items-center gap-1 text-[10px] text-gray-400 hover:text-amber-400 px-2 py-1 rounded hover:bg-white/5 transition-colors"
            onClick={() => setCompareOpen(true)}
            title="多模型对比"
          >
            <GitCompare size={11} />
            对比
          </button>}
          <button
            type="button"
            className="flex items-center gap-1 text-[10px] text-gray-400 hover:text-amber-400 px-2 py-1 rounded hover:bg-white/5 transition-colors"
            onClick={() => setCapabilityHelpOpen(true)}
            title={t('chat.whatCanYouDo')}
          >
            <CircleHelp size={11} />
            {t('chat.whatCanYouDo')}
          </button>
          {progressPanel}
          <button type="button" aria-expanded={showAdvancedTools} onClick={()=>setShowAdvancedTools(value=>!value)} className="rounded-lg px-3 py-2 text-sm text-gray-300 hover:bg-white/10">{showAdvancedTools?'收起更多':'更多功能'}</button>
          <NotificationCenter />
        </div>
      )}

      {/* Messages */}
      <div role="region" aria-label="对话消息" className="flex-1 min-h-0 overflow-auto px-2 sm:px-6 py-4 space-y-5 sm:space-y-6 relative">
        {(isSessionLoading || sessionLoadError) && (
          <div role="status" className="rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs px-3 py-2">
            {isSessionLoading ? '正在同步对话记录，请稍候…' : sessionLoadError}
          </div>
        )}
        {chatSyncFailed && (
          <div className="rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs px-3 py-2">
            部分消息未同步到云端，请检查网络。恢复后可继续发送，新消息将正常同步。
          </div>
        )}
        {messages.map((msg) => (
          <div
            key={msg.id}
            id={`msg-${msg.id}`}
            className={`flex gap-2 sm:gap-2.5 ${msg.role === 'user' ? 'flex-row-reverse' : ''} ${
              messageSearchResults.length > 0 && messageSearchResults[messageSearchIndex] === msg.id
                ? 'ring-2 ring-amber-400 rounded-xl'
                : ''
            }`}
          >
            {msg.role !== 'user' && (
              <div className="w-7 h-7 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0 mt-0.5">
                <Bot size={13} className="text-amber-400" />
              </div>
            )}
            <div
              className={`max-w-[90%] sm:max-w-[85%] text-base leading-relaxed msg-enter ${
                msg.role === 'user'
                  ? 'bg-[#1A1A1A] border border-white/5 rounded-2xl px-4 py-3 text-gray-200'
                  : msg.role === 'system'
                    ? 'text-gray-500 text-[11px] italic px-1'
                    : 'border-l-2 border-amber-500/30 pl-4 text-gray-200'
              }`}
            >
              {/* 工具调用列表：可展开查看详情 */}
              {msg.role === 'assistant' && (
                <ExecutionProgress calls={msg.toolCalls}
                  run={chatRun.runs.find(run => run.id === msg.runId || run.assistantMessageId === msg.id)}
                  running={Boolean((isLoading || chatRun.isRunning) && messages[messages.length - 1]?.id === msg.id)}
                  render={tc => <ToolCallBlock compact key={tc.id} tc={tc} onAction={(text) => setInput(text)} />} />
              )}
              {(msg.content || (msg.role === 'assistant' && isLoading && messages[messages.length - 1]?.id === msg.id)) && (
                <div className={msg.toolCalls?.length ? 'mt-2' : ''}>
                  {msg.role === 'assistant' ? (
                    <div className="relative group">
                      <div className="absolute -top-1 right-0 flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          type="button"
                          title="复制"
                          onClick={() => copyMessage(msg)}
                          className="p-1 rounded text-gray-400 hover:text-gray-200 transition-colors"
                        >
                          <Copy size={13} />
                        </button>
                      </div>
                      <div className="chat-markdown text-xs text-gray-200/90 leading-relaxed [&_p]:my-1 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:space-y-1 [&_li]:block [&_li]:my-0.5 [&_li]:leading-relaxed [&_code]:bg-white/10 [&_code]:px-1 [&_code]:rounded [&_code]:text-[11px] [&_pre]:bg-white/10 [&_pre]:p-2 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre]:my-1.5 [&_strong]:font-semibold [&_a]:text-[#C8A96E] [&_a]:underline [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_table]:border-collapse [&_th]:border [&_th]:border-white/20 [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-white/20 [&_td]:px-2 [&_td]:py-1">
                        {renderMode!=='markdown' && (renderMode==='react'?/```(?:jsx|tsx|react)|^\s*(?:export\s+default|function\s+Message)\b/.test(msg.content):/```html|^\s*<(?:!doctype|html|div|section|svg)/i.test(msg.content))
                          ? isLoading&&msg.id===messages.at(-1)?.id?<p>正在准备内容…</p>:<MultiRenderer content={msg.content} mode={renderMode}/>
                          : <MarkdownWithThink content={msg.content} />}
                      </div>
                      <InlineDecisionCard
                        run={chatRun.runs.find((run) => run.id === msg.runId || run.assistantMessageId === msg.id)}
                        onRunChanged={chatRun.follow}
                        onRefresh={chatRun.refresh}
                      />
                    </div>
                  ) : msg.role === 'system' ? (
                    <div className="chat-markdown text-xs text-gray-200/90 leading-relaxed [&_p]:my-1 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_ol]:space-y-1 [&_li]:block [&_li]:my-0.5 [&_li]:leading-relaxed [&_code]:bg-white/10 [&_code]:px-1 [&_code]:rounded [&_code]:text-[11px] [&_pre]:bg-white/10 [&_pre]:p-2 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_pre]:my-1.5 [&_strong]:font-semibold [&_a]:text-[#C8A96E] [&_a]:underline [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_table]:border-collapse [&_th]:border [&_th]:border-white/20 [&_th]:px-2 [&_th]:py-1 [&_td]:border [&_td]:border-white/20 [&_td]:px-2 [&_td]:py-1">
                      <MarkdownContent content={msg.id === 'welcome' && !showAdvancedTools ? '你好，我是 X。告诉我想做什么，我们一起试试！' : msg.content} />
                    </div>
                  ) : editingMessageId === msg.id ? (
                    <div className="space-y-2">
                      <textarea
                        autoFocus
                        rows={Math.max(2, editingContent.split('\n').length)}
                        className="w-full bg-white/10 border border-amber-500/40 rounded-lg px-3 py-2 text-xs text-gray-200 resize-none focus:outline-none focus:border-amber-500/30"
                        value={editingContent}
                        onChange={(e) => setEditingContent(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); handleEditSubmit(); }
                          if (e.key === 'Escape') { setEditingMessageId(null); }
                        }}
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="px-3 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/80 text-[#C8A96E] text-[11px] font-medium transition-colors disabled:opacity-40"
                          onClick={handleEditSubmit}
                          disabled={!editingContent.trim() || isLoading}
                        >
                          重新生成
                        </button>
                        <button
                          type="button"
                          className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-gray-200/70 text-[11px] transition-colors"
                          onClick={() => setEditingMessageId(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <UserMessageContent content={msg.content} skills={availableSkills} />
                  )}
                  {msg.quotaError && (
                    <div className="mt-2">
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded-lg bg-amber-500/40 hover:bg-amber-500/60 text-gray-200 text-[11px] font-medium transition-colors"
                        onClick={() => openApp('subscription')}
                      >
                        {t('errors.quotaUpgradeLink')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 用户附带图片 / 助手生成图：用户为沙箱路径用 API 加载，助手为 URL */}
              {msg.images && msg.images.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {msg.images.map((srcOrPath, i) => {
                    const imgSrc =
                      msg.role === 'user' && !srcOrPath.startsWith('data:') && !srcOrPath.startsWith('http')
                        ? `/api/fs/read-binary?path=${encodeURIComponent(srcOrPath)}`
                        : srcOrPath;
                    return (
                    <div key={i} className="rounded-lg border border-white/10 overflow-hidden max-w-[200px] bg-white/5">
                      <button
                        type="button"
                        className="w-full max-h-[180px] block focus:outline-none focus:ring-2 focus:ring-amber-400/50 rounded-t-lg overflow-hidden"
                        onClick={() => setImagePreviewUrl(imgSrc)}
                      >
                        <img src={imgSrc} alt={msg.role === 'user' ? `附带图片 ${i + 1}` : `生成图 ${i + 1}`} className="w-full h-full object-cover block" />
                      </button>
                      <button
                        type="button"
                        className="w-full flex items-center justify-center gap-1 py-1.5 text-[10px] text-gray-400 hover:text-gray-200 hover:bg-white/10 transition-colors"
                        onClick={async () => {
                          const path = await saveImageToSandbox(imgSrc, `生成图-${i + 1}.png`);
                          if (path) addNotification({ type: 'info', title: '已保存到沙箱', message: path });
                          else addNotification({ type: 'error', title: '保存失败', message: '请重试' });
                        }}
                        title="保存到沙箱"
                      >
                        <Download size={12} />
                        保存
                      </button>
                    </div>
                    );
                  })}
                </div>
              )}

              {msg.role === 'assistant' && (() => {
                const deliverables = sessionDeliverables.filter(
                  (deliverable) => deliverable.sourceMessageId === msg.id && deliverable.source !== 'image',
                );
                if (deliverables.length === 0) return null;
                return (
                  <div className="mt-2 space-y-1.5">
                    <div className="flex items-center gap-1 text-[10px] font-medium text-emerald-300/80">
                      <PackageCheck size={12} />
                      本次交付 {deliverables.length} 项
                    </div>
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {deliverables.map((deliverable) => (
                        <button
                          key={deliverable.id}
                          type="button"
                          onClick={() => openDeliverable(deliverable)}
                          className="group flex min-w-0 items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/[0.07] px-2.5 py-2 text-left transition-colors hover:border-emerald-400/40 hover:bg-emerald-500/10"
                          title={`打开 ${deliverable.path}`}
                        >
                          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-emerald-500/10 text-emerald-300">
                            <DeliverableIcon kind={deliverable.kind} size={14} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[11px] font-medium text-gray-200">
                              {deliverable.name}
                            </span>
                            <span className="block truncate text-[9px] text-gray-500">
                              {getDeliverableTypeLabel(deliverable.kind)} · 点击查看
                            </span>
                          </span>
                          <Eye size={12} className="shrink-0 text-gray-500 transition-colors group-hover:text-emerald-300" />
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}

              {msg.role==='assistant'&&returnedExpertId(msg.id)&&<button type="button" onClick={()=>void openReturnedExpert(msg.id).catch(error=>addNotification({type:'error',title:'暂时打不开作品',message:error instanceof Error?error.message:String(error)}))} className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-sm text-emerald-200">查看专家作品，决定是否满意</button>}
              {/* 用户附带文档：在对话中单独展示 */}
              {msg.role === 'user' && msg.attachedFiles && msg.attachedFiles.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {msg.attachedFiles.map((f, i) => (
                    <span
                      key={i}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/10 text-[10px] text-gray-400"
                      title={f.path}
                    >
                      <FileText size={12} />
                      {f.name}
                    </span>
                  ))}
                </div>
              )}

              {/* Task link：状态以桌面 store 为准，任务完成后 WebSocket 会更新 store，此处自动从旋转变为已完成 */}
              {msg.taskId && (() => {
                const task = tasks.find((t) => t.id === msg.taskId);
                const displayStatus = task?.status ?? msg.taskStatus;
                return (
                  <button
                    className="mt-2 flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/30 hover:bg-amber-500/50 text-[10px] text-gray-400 hover:text-gray-200 transition-colors"
                    onClick={() => openApp('task-timeline')}
                  >
                    {displayStatus === 'awaiting_approval' ? (
                      <Clock size={10} className="text-yellow-400" />
                    ) : displayStatus === 'completed' ? (
                      <CheckCircle2 size={10} className="text-green-400" />
                    ) : displayStatus === 'failed' ? (
                      <XCircle size={10} className="text-red-400" />
                    ) : (
                      <Loader2 size={10} className="text-blue-400 animate-spin" />
                    )}
                    {displayStatus === 'completed' ? '任务已完成 · 查看详情' : displayStatus === 'failed' ? '任务失败 · 查看详情' : '查看任务详情'}
                    <ArrowRight size={10} />
                  </button>
                );
              })()}

              <div className="flex items-center justify-end gap-0.5 mt-1.5">
                <span className="text-[9px] text-gray-400/40 mr-1">
                  {new Date(msg.timestamp).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })}
                </span>
                <button
                  type="button"
                  className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-gray-200 transition-colors"
                  onClick={() => copyMessage(msg)}
                  title="复制"
                  disabled={!msg.content}
                >
                  <Copy size={10} />
                </button>
                {msg.role === 'assistant' && (
                  <button
                    type="button"
                    className={`p-1 rounded hover:bg-white/10 transition-colors disabled:opacity-40 ${
                      speakingMsgId === msg.id ? 'text-amber-400' : 'text-gray-400 hover:text-gray-200'
                    }`}
                    onClick={() => speakText(msg.id, msg.content)}
                    title={speakingMsgId === msg.id ? '停止朗读' : '朗读'}
                    aria-label={speakingMsgId === msg.id ? '停止朗读' : '朗读'}
                    aria-pressed={speakingMsgId === msg.id}
                    disabled={!msg.content}
                  >
                    {speakingMsgId === msg.id ? <VolumeX size={10} /> : <Volume2 size={10} />}
                  </button>
                )}
                {msg.role === 'assistant' && (
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-gray-200 transition-colors"
                    onClick={() => retryAssistantMessage(msg)}
                    title="重试"
                    disabled={isLoading}
                  >
                    <RotateCcw size={10} />
                  </button>
                )}
                {msg.role === 'user' && !isLoading && (
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-gray-200 transition-colors"
                    onClick={() => {
                      setEditingMessageId(msg.id);
                      setEditingContent(msg.content);
                    }}
                    title="编辑"
                  >
                    <Edit2 size={10} />
                  </button>
                )}
                {msg.id !== 'welcome' && (
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-red-400 transition-colors"
                    onClick={() => deleteMessage(msg.id)}
                    title="删除"
                  >
                    <Trash2 size={10} />
                  </button>
                )}
                {msg.id !== 'welcome' && (
                  <button
                    type="button"
                    className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-amber-400 transition-colors"
                    onClick={async () => {
                      try {
                        const newSession = await api.branchSession(msg.id);
                        if (newSession) {
                          selectSession(newSession.id);
                          addNotification({ type: 'info', title: '已创建分支会话', message: newSession.title });
                        }
                      } catch {
                        addNotification({ type: 'error', title: '分支失败', message: '请重试' });
                      }
                    }}
                    title="以此消息为起点分支新会话"
                  >
                    <GitBranch size={10} />
                  </button>
                )}
                {msg.id !== 'welcome' && (
                  <button
                    type="button"
                    className={`p-1 rounded transition-colors ${msg.bookmarked ? 'text-amber-400' : 'text-gray-400 hover:text-amber-400 hover:bg-white/10'}`}
                    onClick={async () => {
                      const next = !msg.bookmarked;
                      setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, bookmarked: next } : m)));
                      try { await api.setMessageBookmark(msg.id, next); } catch { /* revert */ }
                    }}
                    title={msg.bookmarked ? '取消收藏' : '收藏'}
                  >
                    <Star size={10} />
                  </button>
                )}
              </div>
              {msg.role === 'assistant' && msg.suggestedFollowUps && msg.suggestedFollowUps.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {msg.suggestedFollowUps.map((q, i) => (
                    <button
                      key={i}
                      type="button"
                      className="px-2.5 py-1 rounded-lg text-[10px] bg-white/10 hover:bg-white/20 text-gray-200/90 hover:text-gray-200 border border-white/10 transition-colors text-left max-w-full truncate"
                      title={q}
                      onClick={() => {
                        setInput(q);
                        inputRef.current?.focus();
                      }}
                    >
                      {q.length > 40 ? q.slice(0, 39) + '…' : q}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {msg.role === 'user' && (
              <div className="w-7 h-7 rounded-full bg-amber-500/10 border border-amber-500/20 flex items-center justify-center shrink-0 mt-0.5">
                <User size={13} className="text-amber-400" />
              </div>
            )}
          </div>
        ))}

        {isLoading && (
          <div className="flex gap-2 sm:gap-2.5">
            <div className="w-8 sm:w-7 h-8 sm:h-7 rounded-full bg-amber-500/15 flex items-center justify-center shrink-0">
              <Bot size={14} className="text-[#C8A96E]" />
            </div>
            <div className="bg-white/5 rounded-xl px-4 py-3 flex items-center gap-2">
              <Loader2 size={14} className="text-[#C8A96E] animate-spin" />
              <span className="text-xs text-gray-500">思考中...</span>
            </div>
          </div>
        )}

        {/* 新手能力入口放在滚动区内，避免遮住底部输入框 */}
        {!messages.some((m) => m.role === 'user') && (
          <QuickActions
            onSetInput={value=>setInput(current=>appendChatExample(current,value))}
            onFocusInput={() => inputRef.current?.focus()}
          />
        )}
        {hasPendingDecision(chatRun.run) &&
          !messages.some((m) => m.runId === chatRun.run?.id || m.id === chatRun.run?.assistantMessageId) && (
            <div className="px-1 pb-2">
              <InlineDecisionCard
                run={chatRun.run}
                onRunChanged={chatRun.follow}
                onRefresh={chatRun.refresh}
              />
            </div>
          )}
        <div ref={messagesEndRef} />

      {/* Close h-full flex container before fixed overlay */}
      </div>

      {/* Beginner capability help panel */}
      {capabilityHelpOpen && (
        <div
          className="fixed inset-0 z-[99997] flex items-center justify-center px-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) setCapabilityHelpOpen(false);
          }}
        >
          <div className="absolute inset-0 bg-black/55 backdrop-blur-sm" onClick={() => setCapabilityHelpOpen(false)} />
          <div className="relative w-full max-w-[620px] rounded-2xl shadow-2xl">
            <button
              type="button"
              className="absolute right-3 top-3 z-10 p-1.5 rounded-lg bg-black/25 text-gray-400 hover:text-gray-100 hover:bg-black/40 transition-colors"
              onClick={() => setCapabilityHelpOpen(false)}
              aria-label={t('common.close')}
            >
              <X size={15} />
            </button>
            <QuickActions
              onSetInput={(value) => {
                setInput(current=>appendChatExample(current,value));
                setCapabilityHelpOpen(false);
              }}
              onFocusInput={() => inputRef.current?.focus()}
            />
          </div>
        </div>
      )}

      {/* Model Comparison Panel */}
      {compareOpen && (
        <div className="fixed inset-0 z-[99997] flex items-start justify-center pt-[6vh] px-3 sm:px-0" onClick={(e) => { if (e.target === e.currentTarget) setCompareOpen(false); }}>
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setCompareOpen(false)} />
          <div className="relative w-full max-w-[680px] bg-[#161616]/95 backdrop-blur-xl border border-white/10 rounded-2xl shadow-2xl overflow-hidden animate-fade-in max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/5 shrink-0">
              <div className="flex items-center gap-2">
                <GitCompare size={16} className="text-amber-400" />
                <span className="text-sm font-medium text-gray-200">多模型对比</span>
              </div>
              <button className="p-1 rounded hover:bg-white/10 text-gray-400 hover:text-gray-200" onClick={() => setCompareOpen(false)}>
                <X size={16} />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-auto px-4 py-3 space-y-3">
              {/* Prompt input */}
              <div>
                <label className="text-[10px] text-gray-400/70 uppercase tracking-wide mb-1 block">问题</label>
                <textarea
                  className="w-full bg-transparent rounded-lg px-1 py-1 text-xs text-gray-200 placeholder:text-gray-500 outline-none resize-none"
                  rows={3}
                  value={comparePrompt}
                  onChange={(e) => setComparePrompt(e.target.value)}
                  placeholder="输入你想问的问题..."
                />
              </div>

              {/* Model selector */}
              <div>
                <label className="text-[10px] text-gray-400/70 uppercase tracking-wide mb-1.5 block">选择模型（最多 4 个）</label>
                <div className="flex flex-wrap gap-1.5">
                  {availableModelsForCompare.map((m) => {
                    const isSelected = compareSelectedModels.some((sm) => sm.providerId === m.providerId && sm.modelId === m.modelId);
                    return (
                      <button
                        key={`${m.providerId}-${m.modelId}`}
                        className={`text-[10px] px-2 py-1 rounded border transition-colors ${
                          isSelected
                            ? 'bg-amber-500/20 border-amber-500/50 text-amber-400'
                            : 'bg-[#161616] border-white/5 text-gray-400 hover:border-gray-500'
                        }`}
                        onClick={() => {
                          if (isSelected) {
                            setCompareSelectedModels((prev) => prev.filter((sm) => !(sm.providerId === m.providerId && sm.modelId === m.modelId)));
                          } else if (compareSelectedModels.length < 4) {
                            setCompareSelectedModels((prev) => [...prev, { providerId: m.providerId, modelId: m.modelId }]);
                          }
                        }}
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>
                {compareSelectedModels.length === 0 && (
                  <p className="text-[10px] text-gray-400/50 mt-1">请从上方选择至少一个模型</p>
                )}
              </div>

              {/* Run button */}
              <div className="flex gap-2">
                <button
                  className="flex items-center gap-1.5 px-4 py-2 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 text-amber-400 rounded-lg text-xs font-medium disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                  disabled={compareLoading || !comparePrompt.trim() || compareSelectedModels.length === 0}
                  onClick={async () => {
                    if (!comparePrompt.trim() || compareSelectedModels.length === 0) return;
                    setCompareLoading(true);
                    setCompareResults(null);
                    try {
                      const res = await api.councilQuery({ prompt: comparePrompt, models: compareSelectedModels });
                      setCompareResults(res.data ?? null);
                    } catch (err) {
                      addNotification({ type: 'error', title: '对比失败', message: String(err) });
                    } finally {
                      setCompareLoading(false);
                    }
                  }}
                >
                  {compareLoading ? <Loader2 size={13} className="animate-spin" /> : <GitCompare size={13} />}
                  {compareLoading ? '对比中...' : '运行对比'}
                </button>
                {compareResults && (
                  <button
                    className="px-3 py-2 text-gray-400 hover:text-gray-200 text-xs rounded-lg hover:bg-white/5 transition-colors"
                    onClick={() => { setCompareResults(null); setComparePrompt(''); setCompareSelectedModels([]); }}
                  >
                    清除结果
                  </button>
                )}
              </div>

              {/* Results */}
              {compareResults && (
                <div className="space-y-2 pt-1">
                  <div className="text-[10px] text-gray-400/70 uppercase tracking-wide">结果对比</div>
                  {compareResults.results.map((r, i) => (
                    <div key={i} className="rounded-lg border border-white/10 bg-white/[0.02] overflow-hidden">
                      <div className="flex items-center justify-between px-3 py-2 bg-white/[0.02] border-b border-white/5">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-gray-200">{r.modelId}</span>
                          <span className="text-[10px] text-gray-400/50">{r.providerId}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {r.error ? (
                            <span className="text-[10px] text-red-400">{r.error}</span>
                          ) : (
                            <span className="text-[10px] text-green-400/70">{(r.elapsedMs / 1000).toFixed(1)}s</span>
                          )}
                        </div>
                      </div>
                      <div className="px-3 py-2 text-xs text-gray-200/80 whitespace-pre-wrap max-h-[200px] overflow-auto">
                        {r.error ? (
                          <span className="text-red-400/80">{r.error}</span>
                        ) : (
                          r.response
                        )}
                      </div>
                    </div>
                  ))}
                  {compareResults.synthesis && (
                    <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 overflow-hidden">
                      <div className="flex items-center gap-2 px-3 py-2 border-b border-amber-500/10">
                        <Sparkles size={12} className="text-amber-400" />
                        <span className="text-xs font-medium text-amber-400">综合分析</span>
                      </div>
                      <div className="px-3 py-2 text-xs text-gray-200/80 whitespace-pre-wrap max-h-[200px] overflow-auto">
                        {compareResults.synthesis}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Input - shrink-0 保证不被预置场景挤压，始终可见 */}
      <div className="shrink-0 px-3 py-2 border-t border-white/5 bg-[#0D0D0D] relative">
        <input
          ref={attachFileInputRef}
          type="file"
          accept=".txt,.md,.pdf,.doc,.docx,.csv,.json,.xlsx,.xls,.pptx"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = e.target.files;
            if (!files?.length) return;
            const items: { name: string; file: File }[] = [];
            for (let i = 0; i < Math.min(files.length, 5); i++) {
              const f = files[i]!;
              items.push({ name: f.name, file: f });
            }
            setAttachedFiles((prev) => [...prev, ...items].slice(0, 5));
            e.target.value = '';
          }}
        />
        <input
          ref={attachInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={async (e) => {
            const files = e.target.files;
            if (!files?.length) return;
            const readAsDataUrl = (file: File) =>
              new Promise<string>((resolve) => {
                const r = new FileReader();
                r.onload = () => resolve((r.result as string) || '');
                r.onerror = () => resolve('');
                r.readAsDataURL(file);
              });
            const limit = Math.min(files.length, 3);
            const urls = await Promise.all(Array.from({ length: limit }, (_, i) => readAsDataUrl(files[i]!)));
            const valid = urls.filter((u) => u.startsWith('data:image/'));
            setAttachedImages((prev) => [...prev, ...valid].slice(0, 3));
            e.target.value = '';
          }}
        />
        {attachedFiles.length > 0 && (
          <div className="flex gap-2 mb-2 flex-wrap">
            {attachedFiles.map((item, i) => (
              <div
                key={i}
                className="flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white/10 border border-white/10 text-[11px] text-gray-200 shrink-0"
              >
                <Paperclip size={12} className="text-gray-400 shrink-0" />
                <span className="max-w-[120px] truncate" title={item.name}>
                  {item.name}
                </span>
                <button
                  type="button"
                  className="p-0.5 rounded hover:bg-red-500/30 text-gray-400 hover:text-red-400 transition-colors shrink-0"
                  onClick={() => setAttachedFiles((prev) => prev.filter((_, j) => j !== i))}
                  aria-label="移除"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachedImages.length > 0 && (
          <div className="flex gap-2 mb-2 flex-wrap">
            {attachedImages.map((url, i) => (
              <div key={i} className="relative w-12 h-12 rounded-lg overflow-hidden border border-white/10 bg-white/5 shrink-0">
                <img src={url} alt={`参考图 ${i + 1}`} className="w-full h-full object-cover" />
                <button
                  type="button"
                  className="absolute top-0 right-0 p-0.5 rounded-bl bg-black/60 hover:bg-red-500/80 text-white transition-colors"
                  onClick={() => setAttachedImages((prev) => prev.filter((_, j) => j !== i))}
                  aria-label="移除"
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-2 bg-[#1A1A1A] rounded-xl px-2 sm:px-3 py-2 border border-white/20 hover:border-white/30 focus-within:border-amber-500/70 focus-within:shadow-[0_0_24px_rgba(200,169,110,0.12)] transition-all relative">
          {messageSearchOpen && currentSessionId && (
            <div className="absolute bottom-full left-0 right-0 z-30 mb-2 rounded-xl border border-white/10 bg-[#15171D]/98 p-2 shadow-2xl backdrop-blur-xl">
              <div className="flex items-center gap-2">
                <Search size={13} className="shrink-0 text-amber-400/80" />
                <input
                  ref={messageSearchInputRef}
                  type="text"
                  id="chat-message-search"
                  aria-label="搜索当前会话消息"
                  placeholder="搜索当前会话消息..."
                  className="min-w-0 flex-1 bg-transparent text-xs text-gray-200 outline-none placeholder:text-gray-500"
                  value={messageSearch}
                  onChange={(e) => setMessageSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') closeMessageSearch();
                    if (e.key === 'Enter' && messageSearchResults.length > 0) {
                      e.preventDefault();
                      navigateSearch(e.shiftKey ? -1 : 1);
                    }
                  }}
                />
                {messageSearch && (
                  <span className="shrink-0 text-[10px] text-gray-500">
                    {messageSearchResults.length > 0 ? `${messageSearchIndex + 1}/${messageSearchResults.length}` : '无结果'}
                  </span>
                )}
                {messageSearchResults.length > 0 && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => navigateSearch(-1)}
                      className="rounded-md p-1 text-gray-500 hover:bg-white/10 hover:text-gray-200"
                      title="上一个结果"
                    >
                      <ChevronUp size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => navigateSearch(1)}
                      className="rounded-md p-1 text-gray-500 hover:bg-white/10 hover:text-gray-200"
                      title="下一个结果"
                    >
                      <ChevronDown size={13} />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={closeMessageSearch}
                  className="shrink-0 rounded-md p-1 text-gray-500 hover:bg-white/10 hover:text-gray-200"
                  title="关闭搜索"
                >
                  <X size={13} />
                </button>
              </div>
            </div>
          )}
          {/* 工具按钮行：放在输入行下面，让输入区成为第一眼看到的位置 */}
          <div className="order-last flex items-center gap-1 sm:gap-2 flex-wrap border-t border-white/5 pt-1">
            <button
              type="button"
              className={`p-2 sm:p-1 rounded-lg sm:rounded transition-colors shrink-0 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center ${
                messageSearchOpen
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'text-gray-400 hover:bg-white/10 hover:text-gray-200'
              } ${currentSessionId ? '' : 'cursor-not-allowed opacity-40'}`}
              hidden={!showAdvancedTools}
              disabled={!currentSessionId}
              onClick={() => {
                setMessageSearchOpen((open) => {
                  const next = !open;
                  if (next) setTimeout(() => messageSearchInputRef.current?.focus(), 0);
                  else setMessageSearch('');
                  return next;
                });
              }}
              title={currentSessionId ? '搜索当前会话消息' : '开始对话后可搜索消息'}
            >
              <Search size={16} className="sm:size-4" />
            </button>
            <button
              type="button"
              className="p-2 sm:p-1 rounded-lg sm:rounded hover:bg-white/10 transition-colors shrink-0 text-gray-400 hover:text-gray-200 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
              onClick={() => attachFileInputRef.current?.click()}
              title={attachedFiles.length >= 5 ? '最多 5 个文件' : '附加文档（txt、md、pdf、doc、csv、json 等）'}
            >
              <Paperclip size={16} className="sm:size-4" /><span className="ml-1 text-sm">加文件</span>
            </button>
            <button
              type="button"
              className="p-2 sm:p-1 rounded-lg sm:rounded hover:bg-white/10 transition-colors shrink-0 text-gray-400 hover:text-gray-200 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
              onClick={() => attachInputRef.current?.click()}
              title={attachedImages.length >= 3 ? '最多 3 张参考图' : '上传参考图（1–3 张），将随消息发送供图像编辑使用'}
            >
              <ImagePlus size={16} className="sm:size-4" /><span className="ml-1 text-sm">加图片</span>
            </button>
            <button
              type="button"
              className={`p-2 sm:p-1 rounded-lg sm:rounded transition-colors shrink-0 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center ${
                recordingId
                  ? 'text-red-400 bg-red-400/20 animate-pulse'
                  : 'text-gray-400 hover:text-gray-200 hover:bg-white/10'
              }`}
              onClick={toggleVoiceInput}
              title={recordingId ? '停止录音' : '语音输入'}
            >
              {recordingId ? <MicOff size={16} className="sm:size-4" /> : <Mic size={16} className="sm:size-4" />}<span className="ml-1 text-sm">{recordingId?'说完了':'说话'}</span>
            </button>
            <button
              type="button"
              className="p-2 sm:p-1 rounded-lg sm:rounded hover:bg-white/10 transition-colors shrink-0 text-gray-400 hover:text-gray-200 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
              onClick={() => setSnippetPickerOpen((o) => !o)}
              hidden={!showAdvancedTools}
              title="插入代码片段"
            >
              <Code size={16} className="sm:size-4" />
            </button>
            <button
              type="button"
              className="p-2 sm:p-1 rounded-lg sm:rounded hover:bg-white/10 transition-colors shrink-0 text-gray-400 hover:text-gray-200 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
              onClick={() => setTemplatePickerOpen((o) => !o)}
              hidden={!showAdvancedTools}
              title="插入提示模板"
            >
              <FileText size={16} className="sm:size-4" />
            </button>
            <button
              type="button"
              className="p-2 sm:p-1 rounded-lg sm:rounded hover:bg-white/10 transition-colors shrink-0 text-gray-400 hover:text-gray-200 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center relative"
              onClick={() => { setCalcOpen((o) => !o); setSnippetPickerOpen(false); }}
              hidden={!showAdvancedTools}
              title="计算器"
            >
              <Calculator size={16} className="sm:size-4" />
            </button>
            <button
              type="button"
              className="p-2 sm:p-1 rounded-lg sm:rounded hover:bg-white/10 transition-colors shrink-0 text-gray-400 hover:text-gray-200 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
              onClick={() => setReminderOpen((o) => !o)}
              title="设置提醒"
            >
              <Bell size={16} className="sm:size-4" />
            </button>
            <div className="relative ml-auto shrink-0">
              <button
                type="button"
                onClick={() => setApprovalMenuOpen((o) => !o)}
                title="切换执行审核模式（每次确认 / Auto / 全部免审）"
                className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium border transition-colors ${
                  approvalMode === 'all'
                    ? 'border-amber-400/50 bg-amber-500/15 text-amber-200'
                    : approvalMode === 'auto'
                      ? 'border-sky-400/40 bg-sky-500/15 text-sky-200'
                      : 'border-white/10 bg-white/[0.04] text-gray-300 hover:bg-white/10'
                }`}
              >
                {approvalMode === 'all' ? (
                  <ShieldAlert size={12} className="shrink-0" />
                ) : (
                  <Shield size={12} className="shrink-0" />
                )}
                <span>
                  {approvalMode === 'all'
                    ? '全部免审'
                    : approvalMode === 'auto'
                      ? 'Auto'
                      : '每次确认'}
                </span>
                <ChevronDown size={11} className="opacity-70" />
              </button>
              {approvalMenuOpen && (
                <div
                  className="fixed sm:absolute bottom-full right-0 mb-1.5 z-50 w-60 rounded-xl border border-white/15 bg-[#1b1b1f] shadow-2xl p-1.5 space-y-1"
                  onMouseLeave={() => setApprovalMenuOpen(false)}
                >
                  {(
                    [
                      {
                        mode: 'ask' as ApprovalMode,
                        label: '每次确认',
                        desc: '运行命令和外发消息前先询问你',
                      },
                      {
                        mode: 'auto' as ApprovalMode,
                        label: 'Auto 自动放行',
                        desc: '常规命令自动运行，高风险命令和外发消息仍确认',
                      },
                      {
                        mode: 'all' as ApprovalMode,
                        label: 'All Permission 全部免审',
                        desc: '命令与外发消息全部自动放行（仅拦截极度危险命令）',
                      },
                    ] as const
                  ).map((item) => {
                    const active = approvalMode === item.mode;
                    return (
                      <button
                        key={item.mode}
                        type="button"
                        onClick={() => {
                          setApprovalMode(item.mode);
                          setApprovalMenuOpen(false);
                        }}
                        className={`w-full text-left rounded-lg px-2.5 py-2 transition-colors ${
                          active
                            ? item.mode === 'all'
                              ? 'bg-amber-500/20 text-amber-100'
                              : item.mode === 'auto'
                                ? 'bg-sky-500/20 text-sky-100'
                                : 'bg-white/10 text-white'
                            : 'text-gray-300 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-medium">
                          <span>{item.label}</span>
                          {active && <span className="text-[10px] opacity-80">当前</span>}
                        </div>
                        <p className="text-[10px] text-gray-400 mt-0.5 leading-snug">{item.desc}</p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          {(draftSaveFailed || isLoading || chatRun.isRunning) && (
            <p className="text-xs text-gray-400" aria-live="polite">{draftSaveFailed ? '草稿没能存好，关页面前请先复制这段话。' : '我还在做。你可以先写下一句话，等做好后再发送。'}</p>
          )}
          {/* 输入行 + 已选技能徽章 */}
          <div className="order-first flex flex-col gap-1.5">
            {selectedSkills.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 px-1 pt-0.5">
                {selectedSkills.map((sk) => (
                  <span
                    key={sk.dirName || sk.id}
                    title={sk.description ? `${sk.name}：${sk.description}` : sk.name}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-400/45 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
                  >
                    <Wand2 size={11} className="text-amber-300 shrink-0" />
                    <span>技能</span>
                    <span className="opacity-50">·</span>
                    <span className="max-w-[160px] truncate">{sk.name || sk.dirName || sk.id}</span>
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
              </div>
            )}
          <div className="flex items-end gap-1 sm:gap-2">
            <textarea
              ref={inputRef}
              value={input}
              onChange={handleInputChange}
              onKeyDown={(e) => {
                // 命令/技能候选菜单打开时，拦截方向键/回车/Tab/Esc，绝不直接发送消息
                if (commandPaletteOpen) {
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
                const selectionStart = e.currentTarget.selectionStart;
                const selectionEnd = e.currentTarget.selectionEnd;
                const hasSelection = selectionStart !== selectionEnd;
                const hasModifier = e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;
                const isFirstLine = !e.currentTarget.value.slice(0, selectionStart).includes('\n');
                const isLastLine = !e.currentTarget.value.slice(selectionEnd).includes('\n');
                if (
                  !e.nativeEvent.isComposing &&
                  !commandPaletteOpen &&
                  !hasSelection &&
                  !hasModifier &&
                  ((e.key === 'ArrowUp' && isFirstLine) || (e.key === 'ArrowDown' && isLastLine))
                ) {
                  const direction = e.key === 'ArrowUp' ? -1 : 1;
                  if (navigateInputHistory(direction, e.currentTarget)) {
                    e.preventDefault();
                    return;
                  }
                }
                if (shouldSubmitChat(e)) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder={
                isSessionLoading
                  ? '正在同步对话记录…'
                  : selectedSkills.length > 0
                    ? '输入你的具体要求，将结合上方已选技能执行…'
                    : '在这里输入，输入 / 引用技能，告诉我你想做什么…'
              }
              disabled={isSessionLoading || (isLoading && !currentSessionId)}
              aria-label="告诉我，你想做什么？"
              title="输入后按回车发送；Shift+Enter换行；输入 / 引用技能"
              className="composer-input flex-1 bg-transparent outline-none text-sm text-gray-100 resize-none max-h-[160px] min-h-[44px] py-2.5 px-1 placeholder:text-gray-400 leading-relaxed caret-amber-400"
              rows={1}
            />
            {isLoading ? (
              <button
                className="p-2 sm:p-1.5 rounded-lg transition-all shrink-0 bg-red-500/20 hover:bg-red-500/30 text-red-400 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center"
                onClick={stopGenerating}
                title="停止生成"
              >
                <Square size={14} className="sm:size-[13px]" /><span className="ml-1">先停一下</span>
              </button>
            ) : (
              <button
                className={`p-2 sm:p-1.5 rounded-lg transition-all shrink-0 touch-manipulation min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center ${
                  input.trim() || selectedSkills.length || attachedImages.length || attachedFiles.length
                    ? 'bg-[#C8A96E] hover:bg-[#C8A96E]/80 text-white scale-100'
                    : 'bg-white/5 text-gray-400 scale-95'
                }`}
                onClick={() => sendMessage()}
                disabled={chatRun.isRunning || chatRun.restoring || isSessionLoading || (!input.trim() && !selectedSkills.length && !attachedImages.length && !attachedFiles.length)}
              >
                <Send size={14} className="sm:size-[13px]" /><span className="ml-1">发送</span>
              </button>
            )}
          </div>
          </div>
        </div>

        {/* Code Snippet Picker */}
        {snippetPickerOpen && (
          <div className="absolute bottom-full left-0 right-0 mb-2 bg-[#161616] border border-white/20 rounded-xl shadow-2xl z-50 max-h-80 overflow-hidden flex flex-col">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-white/10">
              <input
                type="text"
                placeholder="搜索代码片段..."
                value={snippetFilter}
                onChange={(e) => setSnippetFilter(e.target.value)}
                className="flex-1 bg-white/5 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-gray-200 placeholder:text-gray-400 outline-none"
                autoFocus
              />
              <button
                type="button"
                onClick={() => { setSnippetPickerOpen(false); setSnippetFilter(''); }}
                className="text-gray-400 hover:text-gray-200 p-1"
              >
                <X size={14} />
              </button>
            </div>
            <div className="overflow-auto flex-1">
              {snippets.filter((s) =>
                !snippetFilter ||
                s.title.toLowerCase().includes(snippetFilter.toLowerCase()) ||
                s.code.toLowerCase().includes(snippetFilter.toLowerCase()) ||
                s.language.toLowerCase().includes(snippetFilter.toLowerCase())
              ).length === 0 ? (
                <div className="text-xs text-gray-400 text-center py-6">
                  {snippets.length === 0 ? '暂无代码片段，去设置中添加' : '没有匹配的片段'}
                </div>
              ) : (
                snippets.filter((s) =>
                  !snippetFilter ||
                  s.title.toLowerCase().includes(snippetFilter.toLowerCase()) ||
                  s.code.toLowerCase().includes(snippetFilter.toLowerCase()) ||
                  s.language.toLowerCase().includes(snippetFilter.toLowerCase())
                ).map((snippet) => (
                  <button
                    key={snippet.id}
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-white/10 transition-colors border-b border-white/5 last:border-0"
                    onClick={() => insertSnippet(snippet.code)}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-400">{snippet.language}</span>
                      <span className="text-xs font-medium text-gray-200">{snippet.title}</span>
                    </div>
                    <pre className="text-[10px] text-gray-400 font-mono truncate max-w-full">{snippet.code.split('\n')[0]}</pre>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Prompt Template Picker */}
        {templatePickerOpen && (
          <div className="absolute bottom-full left-0 right-0 mb-2 bg-[#161616] border border-white/20 rounded-xl shadow-2xl z-50 max-h-80 overflow-hidden flex flex-col">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-white/10">
              <input
                type="text"
                placeholder="搜索提示模板..."
                value={templateFilter}
                onChange={(e) => setTemplateFilter(e.target.value)}
                className="flex-1 bg-white/5 border border-white/10 rounded-lg px-3 py-1.5 text-xs text-gray-200 placeholder:text-gray-400 outline-none"
                autoFocus
              />
              <button
                type="button"
                onClick={() => { setTemplatePickerOpen(false); setTemplateFilter(''); }}
                className="text-gray-400 hover:text-gray-200 p-1"
              >
                <X size={14} />
              </button>
            </div>
            <div className="overflow-auto flex-1">
              {promptTemplates.filter((t) =>
                !templateFilter ||
                t.title.toLowerCase().includes(templateFilter.toLowerCase()) ||
                t.prompt.toLowerCase().includes(templateFilter.toLowerCase()) ||
                (t.category ?? '').toLowerCase().includes(templateFilter.toLowerCase())
              ).length === 0 ? (
                <div className="text-xs text-gray-400 text-center py-6">
                  {promptTemplates.length === 0 ? '暂无提示模板，可在设置中添加' : '没有匹配的模板'}
                </div>
              ) : (
                promptTemplates.filter((t) =>
                  !templateFilter ||
                  t.title.toLowerCase().includes(templateFilter.toLowerCase()) ||
                  t.prompt.toLowerCase().includes(templateFilter.toLowerCase()) ||
                  (t.category ?? '').toLowerCase().includes(templateFilter.toLowerCase())
                ).map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="w-full text-left px-3 py-2 hover:bg-white/10 transition-colors border-b border-white/5 last:border-0"
                    onClick={() => insertTemplate(tpl.prompt)}
                  >
                    <div className="flex items-center gap-2 mb-1">
                      {tpl.category && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-400">{tpl.category}</span>
                      )}
                      <span className="text-xs font-medium text-gray-200">{tpl.title}</span>
                    </div>
                    <p className="text-[10px] text-gray-400 truncate max-w-full">{tpl.prompt.split('\n')[0]}</p>
                  </button>
                ))
              )}
            </div>
          </div>
        )}

        {/* Inline Calculator */}
        {calcOpen && (
          <div className="border-t border-white/10 bg-[#0D0D0D]/95 backdrop-blur-sm p-3 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Calculator size={14} className="text-amber-400 shrink-0" />
              <span className="text-xs font-medium text-gray-200">计算器</span>
              <button
                type="button"
                className="ml-auto text-gray-400 hover:text-gray-200 transition-colors"
                onClick={() => { setCalcOpen(false); setCalcExpr(''); }}
              >
                <X size={14} />
              </button>
            </div>
            <input
              type="text"
              value={calcExpr}
              onChange={(e) => handleCalcInput(e.target.value)}
              onKeyDown={handleCalcKey}
              placeholder="输入表达式，如 2^10、sqrt(2)、sin(pi/2)"
              className="w-full bg-white/5 border border-white/10 rounded px-3 py-1.5 text-sm text-gray-200 placeholder:text-gray-400/50 outline-none focus:border-amber-500/50 font-mono"
              autoFocus
            />
            {calcExpr && (
              <div className="text-xs text-gray-400 font-mono min-h-[20px]">
                = <span className="text-amber-400 font-semibold">{evalCalc(calcExpr) || '无效表达式'}</span>
              </div>
            )}
            <div className="flex flex-wrap gap-1">
              {['+', '-', '*', '/', '^', '(', ')', '.'].map((op) => (
                <button
                  key={op}
                  type="button"
                  className="px-2 py-1 text-xs bg-white/5 hover:bg-white/10 border border-white/10 rounded text-gray-200 transition-colors font-mono"
                  onClick={() => handleCalcInput(calcExpr + op)}
                >
                  {op}
                </button>
              ))}
              {[
                { label: 'sqrt', val: 'sqrt(' },
                { label: 'sin', val: 'sin(' },
                { label: 'cos', val: 'cos(' },
                { label: 'tan', val: 'tan(' },
                { label: 'log', val: 'log(' },
                { label: 'ln', val: 'ln(' },
                { label: 'pi', val: 'pi' },
                { label: 'e', val: 'e' },
                { label: '%', val: '%' },
              ].map(({ label, val }) => (
                <button
                  key={label}
                  type="button"
                  className="px-1.5 py-1 text-[10px] bg-white/5 hover:bg-white/10 border border-white/10 rounded text-gray-400 hover:text-gray-200 transition-colors"
                  onClick={() => handleCalcInput(calcExpr + val)}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                className="px-2 py-1 text-xs bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 rounded text-amber-400 transition-colors"
                onClick={() => setCalcExpr(calcExpr.slice(0, -1))}
              >
                DEL
              </button>
              <button
                type="button"
                className="px-2 py-1 text-xs bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 rounded text-amber-400 transition-colors"
                onClick={() => setCalcExpr('')}
              >
                C
              </button>
            </div>
            <button
              type="button"
              className="w-full py-1.5 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 rounded text-xs text-amber-400 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              onClick={insertCalcResult}
              disabled={!calcExpr || !evalCalc(calcExpr)}
            >
              插入结果
            </button>
          </div>
        )}

        {/* Reminder Popover */}
        {reminderOpen && (
          <div className="border-t border-white/10 bg-[#0D0D0D]/95 backdrop-blur-sm p-3 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Bell size={14} className="text-amber-400 shrink-0" />
              <span className="text-xs font-medium text-gray-200">设置提醒</span>
              <button
                type="button"
                className="ml-auto text-gray-400 hover:text-gray-200 transition-colors"
                onClick={() => setReminderOpen(false)}
              >
                <X size={14} />
              </button>
            </div>
            <textarea
              value={reminderMsg}
              onChange={(e) => setReminderMsg(e.target.value)}
              placeholder="提醒内容..."
              className="w-full bg-white/5 border border-white/10 rounded px-3 py-1.5 text-xs text-gray-200 placeholder:text-gray-400/50 outline-none focus:border-amber-500/50 resize-none"
              rows={2}
            />
            <div className="flex gap-2">
              <input
                type="date"
                value={reminderDate}
                onChange={(e) => setReminderDate(e.target.value)}
                className="flex-1 bg-white/5 border border-white/10 rounded px-2 py-1 text-xs text-gray-200 outline-none focus:border-amber-500/50"
                min={new Date().toISOString().split('T')[0]}
              />
              <input
                type="time"
                value={reminderTime}
                onChange={(e) => setReminderTime(e.target.value)}
                className="flex-1 bg-white/5 border border-white/10 rounded px-2 py-1 text-xs text-gray-200 outline-none focus:border-amber-500/50"
              />
            </div>
            <button
              type="button"
              className="w-full py-1.5 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/30 rounded text-xs text-amber-400 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              onClick={submitReminder}
              disabled={!reminderMsg.trim() || !reminderDate || !reminderTime}
            >
              设置提醒
            </button>
          </div>
        )}
      </div>
      </div>

      {/* Session Deliverables Modal */}
      {deliverablesOpen && (() => {
        const documentCount = sessionDeliverables.filter((item) =>
          ['document', 'spreadsheet', 'presentation'].includes(item.kind),
        ).length;
        const imageCount = sessionDeliverables.filter((item) => item.kind === 'image').length;
        const otherCount = sessionDeliverables.length - documentCount - imageCount;
        const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
          timeZone: 'Asia/Shanghai',
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });

        return (
          <div
            className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/65 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="会话交付物"
            onClick={() => setDeliverablesOpen(false)}
          >
            <div
              className="flex max-h-[78vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#141516] shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="flex items-center gap-3 border-b border-white/10 px-5 py-4">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300">
                  <PackageCheck size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-gray-100">当前会话交付物</h3>
                  <p className="mt-0.5 text-[10px] text-gray-500">
                    AI 创建的文件和图片集中在这里，可直接查看或下载
                  </p>
                </div>
                <button
                  type="button"
                  className="rounded-lg p-1.5 text-gray-500 transition-colors hover:bg-white/10 hover:text-gray-200"
                  onClick={() => setDeliverablesOpen(false)}
                  aria-label="关闭交付物管理"
                >
                  <X size={16} />
                </button>
              </div>

              <div className="grid grid-cols-4 gap-2 border-b border-white/5 px-5 py-3">
                {[
                  { label: '全部', value: sessionDeliverables.length, tone: 'text-emerald-300' },
                  { label: '办公文档', value: documentCount, tone: 'text-blue-300' },
                  { label: '图片', value: imageCount, tone: 'text-purple-300' },
                  { label: '其他', value: otherCount, tone: 'text-amber-300' },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl bg-white/[0.045] px-3 py-2">
                    <div className={`text-base font-semibold ${stat.tone}`}>{stat.value}</div>
                    <div className="text-[9px] text-gray-500">{stat.label}</div>
                  </div>
                ))}
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                {sessionDeliverables.length === 0 ? (
                  <div className="flex min-h-56 flex-col items-center justify-center gap-3 text-center">
                    <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-white/5 text-gray-600">
                      <PackageCheck size={26} />
                    </span>
                    <div>
                      <p className="text-xs font-medium text-gray-300">当前会话还没有交付物</p>
                      <p className="mt-1 text-[10px] text-gray-500">让 AI 创建 Word、PPT、表格、文件或图片后会自动出现在这里</p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {sessionDeliverables.map((deliverable) => (
                      <div
                        key={`${deliverable.path}-${deliverable.id}`}
                        className="group flex items-center gap-3 rounded-xl border border-transparent px-3 py-2.5 transition-colors hover:border-white/10 hover:bg-white/[0.045]"
                      >
                        <button
                          type="button"
                          onClick={() => openDeliverable(deliverable)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                          title={`打开 ${deliverable.path}`}
                        >
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-300">
                            <DeliverableIcon kind={deliverable.kind} size={18} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium text-gray-200">
                              {deliverable.name}
                            </span>
                            <span className="mt-0.5 block truncate text-[9px] text-gray-500">
                              {deliverable.remote ? '生成图片' : deliverable.path}
                            </span>
                            <span className="mt-1 flex items-center gap-1.5 text-[9px] text-gray-600">
                              <span>{getDeliverableTypeLabel(deliverable.kind)}</span>
                              <span>·</span>
                              <span>{timeFormatter.format(deliverable.createdAt)}</span>
                            </span>
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => openDeliverable(deliverable)}
                          className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-emerald-500/10 hover:text-emerald-300"
                          title="查看"
                          aria-label={`查看 ${deliverable.name}`}
                        >
                          <Eye size={15} />
                        </button>
                        {!deliverable.remote && (
                          <button
                            type="button"
                            onClick={() => downloadDeliverable(deliverable)}
                            className="rounded-lg p-2 text-gray-500 transition-colors hover:bg-white/10 hover:text-gray-200"
                            title="下载"
                            aria-label={`下载 ${deliverable.name}`}
                          >
                            <Download size={15} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Session Stats Modal */}
      {statsOpen && (() => {
        const userMsgs = messages.filter((m) => m.role === 'user');
        const assistantMsgs = messages.filter((m) => m.role === 'assistant');
        const allText = messages.filter((m) => typeof m.content === 'string').map((m) => String(m.content)).join(' ');
        const wordCount = allText.trim() ? allText.trim().split(/\s+/).length : 0;
        const charCount = allText.length;
        const totalMsgs = messages.filter((m) => m.id !== 'welcome').length;
        const firstMsg = messages.find((m) => m.id !== 'welcome');
        const lastMsg = [...messages].reverse().find((m) => m.id !== 'welcome');
        const duration = firstMsg && lastMsg ? Math.round((lastMsg.timestamp - firstMsg.timestamp) / 60000) : null;
        const readingTime = Math.ceil(wordCount / 200);

        const stats = [
          { label: '总消息数', value: totalMsgs },
          { label: '用户消息', value: userMsgs.length },
          { label: '助手回复', value: assistantMsgs.length },
          { label: '字数', value: charCount.toLocaleString() },
          { label: '词数', value: wordCount.toLocaleString() },
          { label: '预计阅读', value: `${readingTime} 分钟` },
          { label: '会话时长', value: duration != null ? (duration < 60 ? `${duration} 分钟` : `${Math.round(duration / 60)} 小时`) : '—' },
        ];

        return (
          <div
            className="fixed inset-0 z-[9998] bg-black/60 flex items-center justify-center p-4"
            onClick={() => setStatsOpen(false)}
          >
            <div
              className="bg-[#161616] border border-white/20 rounded-xl shadow-2xl w-full max-w-sm p-5 flex flex-col gap-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <BarChart2 size={16} className="text-amber-400" />
                  <h3 className="text-sm font-semibold text-gray-200">会话统计</h3>
                </div>
                <button
                  type="button"
                  className="text-gray-400 hover:text-gray-200 transition-colors"
                  onClick={() => setStatsOpen(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {stats.map((s) => (
                  <div key={s.label} className="bg-white/5 rounded-lg px-3 py-2.5 flex flex-col gap-0.5">
                    <span className="text-[10px] text-gray-400 uppercase tracking-wide">{s.label}</span>
                    <span className="text-sm font-semibold text-gray-200">{s.value}</span>
                  </div>
                ))}
              </div>
              {totalMsgs > 0 && (
                <div className="text-[11px] text-gray-400 text-center">
                  {(() => {
                    const d = new Date(firstMsg!.timestamp);
                    const df = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
                    return `从 ${df.format(d)} 开始`;
                  })()}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* 图片点击放大：遮罩层，可保存或关闭 */}
      {imagePreviewUrl && (
        <div
          className="fixed inset-0 z-[9999] bg-black/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="图片预览"
          onClick={() => setImagePreviewUrl(null)}
        >
          <button
            type="button"
            className="absolute top-4 right-14 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
            onClick={async (e) => {
              e.stopPropagation();
              const path = await saveImageToSandbox(imagePreviewUrl, '生成图.png');
              if (path) addNotification({ type: 'info', title: '已保存到沙箱', message: path });
              else addNotification({ type: 'error', title: '保存失败', message: '请重试' });
            }}
            aria-label="保存"
            title="保存到沙箱"
          >
            <Download size={20} />
          </button>
          <button
            type="button"
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 hover:bg-white/20 text-white transition-colors"
            onClick={() => setImagePreviewUrl(null)}
            aria-label="关闭"
          >
            <X size={20} />
          </button>
          <img
            src={imagePreviewUrl}
            alt="预览"
            className="max-w-full max-h-[90vh] object-contain rounded-lg shadow-xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* Command Palette */}
      <CommandPalette
        query={commandQuery}
        visible={commandPaletteOpen}
        position={commandPalettePosition}
        commands={allCommands}
        onSelect={handleCommandSelect}
        onClose={() => setCommandPaletteOpen(false)}
      />
      <ToastContainer />

      {/* Context Treemap */}
      {contextTreemapOpen && (
        <ContextTreemap
          stats={contextStats}
          onClose={() => setContextTreemapOpen(false)}
        />
      )}
    </div>
  );
}
