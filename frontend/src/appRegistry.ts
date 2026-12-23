import type { AppIdentifier, AppManifest, BuiltinAppId } from '@shared/index';
import { api } from '@/utils/api';
import { useMiniAppsStore } from '@/store/miniAppsStore';
import { useAdminStore } from '@/store/adminStore';
import i18n from './i18n';

const INSTALLED_APPS_KEY = 'x-computer-installed-apps';
const ENABLED_PLUGINS_KEY = 'x-computer-enabled-plugins-v1';

export const CORE_APP_IDS = new Set<BuiltinAppId>([
  'file-manager',
  'terminal',
  'browser',
  'now',
  'chat',
  'im',
  'x',
  'text-editor',
  'settings',
  'plugin-manager',
  'system-monitor',
]);

export function setMiniAppsFromApi(list: Array<{ id: string; name: string; path: string }>): void {
  useMiniAppsStore.getState().set(list ?? []);
}

/** 获取翻译后的应用名称 */
function getAppName(appId: BuiltinAppId): string {
  return i18n.t(`apps.${appId}`);
}

/** 获取翻译后的应用描述 */
function getAppDescription(appId: BuiltinAppId): string {
  return i18n.t(`appDescriptions.${appId}`);
}

/** 内置应用清单（与 shared 中 BuiltinAppId 一一对应） */
const BUILTIN_MANIFESTS_RAW: AppManifest[] = [
  { id: 'file-manager', name: getAppName('file-manager'), description: getAppDescription('file-manager'), source: 'builtin', icon: 'FolderOpen' },
  { id: 'terminal', name: getAppName('terminal'), description: getAppDescription('terminal'), source: 'builtin', icon: 'Terminal' },
  { id: 'browser', name: getAppName('browser'), description: getAppDescription('browser'), source: 'builtin', icon: 'Globe' },
  { id: 'chat', name: getAppName('chat'), description: getAppDescription('chat'), source: 'builtin', icon: 'MessageSquare' },
  { id: 'x', name: getAppName('x'), description: getAppDescription('x'), source: 'builtin', icon: 'Brain' },
  { id: 'code-editor', name: getAppName('code-editor'), description: getAppDescription('code-editor'), source: 'builtin', icon: 'Code' },
  { id: 'text-editor', name: getAppName('text-editor'), description: getAppDescription('text-editor'), source: 'builtin', icon: 'FileText' },
  { id: 'spreadsheet', name: getAppName('spreadsheet'), description: getAppDescription('spreadsheet'), source: 'builtin', icon: 'Table', availability: 'demo' },
  { id: 'email', name: getAppName('email'), description: getAppDescription('email'), source: 'builtin', icon: 'Mail' },
  { id: 'calendar', name: getAppName('calendar'), description: getAppDescription('calendar'), source: 'builtin', icon: 'Calendar' },
  { id: 'now', name: getAppName('now'), description: getAppDescription('now'), source: 'builtin', icon: 'Sun', defaultSize: { width: 760, height: 640 } },
  { id: 'settings', name: getAppName('settings'), description: getAppDescription('settings'), source: 'builtin', icon: 'Settings' },
  { id: 'plugin-manager', name: getAppName('plugin-manager'), description: getAppDescription('plugin-manager'), source: 'builtin', icon: 'Puzzle' },
  { id: 'digital-human', name: getAppName('digital-human'), description: getAppDescription('digital-human'), source: 'builtin', icon: 'Bot' },

  { id: 'image-viewer', name: getAppName('image-viewer'), description: getAppDescription('image-viewer'), source: 'builtin', icon: 'Image' },
  { id: 'office-viewer', name: getAppName('office-viewer'), description: getAppDescription('office-viewer'), source: 'builtin', icon: 'FileSpreadsheet' },
  { id: 'media-viewer', name: getAppName('media-viewer'), description: getAppDescription('media-viewer'), source: 'builtin', icon: 'Play' },
  { id: 'agent-manager', name: getAppName('agent-manager'), description: getAppDescription('agent-manager'), source: 'builtin', icon: 'Bot' },

  { id: 'subscription', name: getAppName('subscription'), description: getAppDescription('subscription'), source: 'builtin', icon: 'CreditCard' },
  { id: 'admin', name: getAppName('admin'), description: getAppDescription('admin'), source: 'builtin', icon: 'Shield' },
  { id: 'canvas', name: getAppName('canvas'), description: getAppDescription('canvas'), source: 'builtin', icon: 'Image' },
  { id: 'diff', name: getAppName('diff'), description: getAppDescription('diff'), source: 'builtin', icon: 'GitCompare' },
  { id: 'system-monitor', name: getAppName('system-monitor'), description: getAppDescription('system-monitor'), source: 'builtin', icon: 'Activity' },
  { id: 'nodes', name: getAppName('nodes'), description: getAppDescription('nodes'), source: 'builtin', icon: 'Server' },
  { id: 'im', name: getAppName('im'), description: getAppDescription('im'), source: 'builtin', icon: 'Users', defaultSize: { width: 320, height: 700 } },
  { id: 'im-chat', name: getAppName('im-chat'), description: getAppDescription('im-chat'), source: 'builtin', icon: 'MessageSquare', defaultSize: { width: 560, height: 520 } },
  { id: 'im-group-chat', name: getAppName('im-group-chat'), description: getAppDescription('im-group-chat'), source: 'builtin', icon: 'Users', defaultSize: { width: 660, height: 540 } },
  { id: 'quick-notes', name: getAppName('quick-notes'), description: getAppDescription('quick-notes'), source: 'builtin', icon: 'StickyNote' },
  { id: 'pomodoro', name: getAppName('pomodoro'), description: getAppDescription('pomodoro'), source: 'builtin', icon: 'Timer' },
  { id: 'world-clock', name: getAppName('world-clock'), description: getAppDescription('world-clock'), source: 'builtin', icon: 'Globe' },
  { id: 'bookmarks', name: getAppName('bookmarks'), description: getAppDescription('bookmarks'), source: 'builtin', icon: 'Bookmark' },
  { id: 'clipboard-manager', name: getAppName('clipboard-manager'), description: getAppDescription('clipboard-manager'), source: 'builtin', icon: 'Clipboard' },
  { id: 'habit-tracker', name: getAppName('habit-tracker'), description: getAppDescription('habit-tracker'), source: 'builtin', icon: 'Target' },
  { id: 'password-generator', name: getAppName('password-generator'), description: getAppDescription('password-generator'), source: 'builtin', icon: 'Key' },
  { id: 'unit-converter', name: getAppName('unit-converter'), description: getAppDescription('unit-converter'), source: 'builtin', icon: 'ArrowLeftRight' },
  { id: 'calculator', name: getAppName('calculator'), description: getAppDescription('calculator'), source: 'builtin', icon: 'Calculator' },
  { id: 'color-picker', name: getAppName('color-picker'), description: getAppDescription('color-picker'), source: 'builtin', icon: 'Palette' },
  { id: 'dice-roller', name: getAppName('dice-roller'), description: getAppDescription('dice-roller'), source: 'builtin', icon: 'Dices' },
  { id: 'decision-journal', name: getAppName('decision-journal'), description: getAppDescription('decision-journal'), source: 'builtin', icon: 'BookOpen' },
  { id: 'delegation-tracker', name: getAppName('delegation-tracker'), description: getAppDescription('delegation-tracker'), source: 'builtin', icon: 'UserCheck' },
  { id: 'weekly-planner', name: getAppName('weekly-planner'), description: getAppDescription('weekly-planner'), source: 'builtin', icon: 'Calendar' },
  { id: 'changelog', name: getAppName('changelog'), description: getAppDescription('changelog'), source: 'builtin', icon: 'History' },
  { id: 'reading-list', name: getAppName('reading-list'), description: getAppDescription('reading-list'), source: 'builtin', icon: 'BookMarked' },
];

export const BUILTIN_MANIFESTS: AppManifest[] = BUILTIN_MANIFESTS_RAW.map((manifest) => {
  const builtinId = manifest.id as BuiltinAppId;
  const isCore = CORE_APP_IDS.has(builtinId);
  return {
    ...manifest,
    runtime: isCore ? 'core' : 'plugin',
    pluginId: isCore ? undefined : manifest.id,
    startupPolicy: isCore ? 'eager' : 'on-demand',
    permissions: getBuiltinPermissions(builtinId),
    resourceBudget: isCore
      ? { memoryMb: 64, cpuPercent: 10, backgroundTasks: 1 }
      : { memoryMb: 128, cpuPercent: 20, backgroundTasks: 0 },
  };
});

const BUILTIN_IDS = new Set<string>(BUILTIN_MANIFESTS.map((m) => m.id));

const DEFAULT_SIZES: Record<BuiltinAppId, { width: number; height: number }> = {
  'file-manager': { width: 720, height: 520 },
  'text-editor': { width: 720, height: 540 },
  terminal: { width: 700, height: 440 },
  browser: { width: 940, height: 620 },
  chat: { width: 760, height: 640 },
  x: { width: 480, height: 560 },
  'code-editor': { width: 860, height: 600 },
  spreadsheet: { width: 880, height: 560 },
  email: { width: 820, height: 560 },
  calendar: { width: 740, height: 540 },
  now: { width: 760, height: 640 },
  settings: { width: 640, height: 500 },
  'plugin-manager': { width: 820, height: 620 },
  'digital-human': { width: 720, height: 620 },

  'image-viewer': { width: 640, height: 520 },
  'office-viewer': { width: 800, height: 600 },
  'media-viewer': { width: 640, height: 420 },
  'agent-manager': { width: 720, height: 560 },

  subscription: { width: 1000, height: 680 },
  admin: { width: 1000, height: 680 },
  canvas: { width: 900, height: 640 },
  diff: { width: 900, height: 640 },
  'system-monitor': { width: 680, height: 560 },
  nodes: { width: 900, height: 640 },
  im: { width: 320, height: 700 },
  'im-chat': { width: 560, height: 520 },
  'im-group-chat': { width: 660, height: 540 },
  'quick-notes': { width: 720, height: 540 },
  'pomodoro': { width: 400, height: 560 },
  'world-clock': { width: 560, height: 500 },
  'bookmarks': { width: 800, height: 600 },
  'clipboard-manager': { width: 560, height: 620 },
  'habit-tracker': { width: 560, height: 600 },
  'password-generator': { width: 480, height: 560 },
  'unit-converter': { width: 480, height: 580 },
  'calculator': { width: 320, height: 520 },
  'color-picker': { width: 480, height: 560 },
  'dice-roller': { width: 380, height: 540 },
  'decision-journal': { width: 680, height: 620 },
  'delegation-tracker': { width: 680, height: 620 },
  'weekly-planner': { width: 780, height: 640 },
  'changelog': { width: 720, height: 640 },
  'reading-list': { width: 720, height: 640 },
};

let registryRevision = 0;
const registryListeners = new Set<() => void>();

function getBuiltinPermissions(id: BuiltinAppId): string[] {
  switch (id) {
    case 'file-manager':
    case 'text-editor':
    case 'code-editor':
    case 'image-viewer':
    case 'office-viewer':
    case 'media-viewer':
    case 'diff':
      return ['filesystem.read', 'filesystem.write'];
    case 'terminal':
      return ['filesystem.read', 'filesystem.write', 'shell'];
    case 'browser':
    case 'bookmarks':
    case 'reading-list':
      return ['network', 'browser.control'];
    case 'chat':
    case 'x':
    case 'agent-manager':
    case 'nodes':
    case 'im':
    case 'im-chat':
    case 'im-group-chat':
      return ['llm', 'tools.execute'];
    case 'email':
      return ['network', 'email.read', 'email.send'];
    case 'calendar':
    case 'pomodoro':
    case 'weekly-planner':
      return ['scheduler'];
    case 'admin':
    case 'subscription':
      return ['account.manage'];
    default:
      return [];
  }
}

function loadEnabledPluginIds(): Set<string> {
  try {
    const raw = localStorage.getItem(ENABLED_PLUGINS_KEY);
    if (!raw) return new Set(['digital-human']);
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string'));
  } catch {
    return new Set();
  }
}

function saveEnabledPluginIds(ids: Set<string>): void {
  try {
    localStorage.setItem(ENABLED_PLUGINS_KEY, JSON.stringify([...ids].sort()));
  } catch {
    // ignore
  }
  registryRevision += 1;
  registryListeners.forEach((listener) => listener());
}

export function subscribeAppRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => registryListeners.delete(listener);
}

export function getAppRegistryRevision(): number {
  return registryRevision;
}

export function getBundledPlugins(): AppManifest[] {
  return BUILTIN_MANIFESTS.filter((manifest) => manifest.runtime === 'plugin');
}

export function isAppEnabled(id: AppIdentifier): boolean {
  const app = getApp(id);
  if (!app) return false;
  if (app.source !== 'builtin' || app.runtime !== 'plugin') return true;
  return loadEnabledPluginIds().has(app.pluginId ?? app.id);
}

export function setPluginEnabled(id: string, enabled: boolean): void {
  const manifest = BUILTIN_MANIFESTS.find((app) => app.id === id && app.runtime === 'plugin');
  if (!manifest) return;
  const ids = loadEnabledPluginIds();
  if (enabled) ids.add(manifest.pluginId ?? manifest.id);
  else ids.delete(manifest.pluginId ?? manifest.id);
  saveEnabledPluginIds(ids);
}

function loadInstalled(): AppManifest[] {
  try {
    const raw = localStorage.getItem(INSTALLED_APPS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as AppManifest[];
    return Array.isArray(parsed) ? parsed.filter((m) => m.id && m.name && m.source === 'installed') : [];
  } catch {
    return [];
  }
}

function saveInstalled(list: AppManifest[]) {
  try {
    localStorage.setItem(INSTALLED_APPS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

/** 从云端覆盖已安装列表（启动时拉取后调用）；仅写本地缓存，不推回云端 */
export function setInstalledFromCloud(list: unknown): void {
  if (!Array.isArray(list)) return;
  const valid = list.filter((m): m is AppManifest => m && typeof m === 'object' && !!(m as AppManifest).id && !!(m as AppManifest).name && (m as AppManifest).source === 'installed');
  saveInstalled(valid);
}

/** 是否内置应用 */
export function isBuiltin(id: AppIdentifier): id is BuiltinAppId {
  return typeof id === 'string' && BUILTIN_IDS.has(id);
}

/** 获取所有应用（内置 + 已安装 + X 制作的小程序）；Admin 仅管理员可见 */
export function getAllApps(): AppManifest[] {
  const isAdmin = useAdminStore.getState().isAdmin;
  const miniAppsList = useMiniAppsStore.getState().list;
  const miniapps: AppManifest[] = miniAppsList.map((m) => ({
    id: m.id,
    name: m.name,
    description: i18n.t('appDescriptions.miniapp'),
    source: 'miniapp' as const,
    icon: 'Layout',
    defaultSize: { width: 640, height: 480 },
  }));
  const visibleBuiltin = BUILTIN_MANIFESTS.filter((manifest) => isAppEnabled(manifest.id));
  const builtin = isAdmin ? visibleBuiltin : visibleBuiltin.filter((m) => m.id !== 'admin');
  return [...builtin, ...loadInstalled(), ...miniapps];
}

/** 根据 id 获取清单 */
export function getApp(id: AppIdentifier): AppManifest | undefined {
  const s = String(id);
  const builtin = BUILTIN_MANIFESTS.find((m) => m.id === s);
  if (builtin) return builtin;
  const installed = loadInstalled().find((m) => m.id === s);
  if (installed) return installed;
  const ma = useMiniAppsStore.getState().list.find((m) => m.id === s);
  if (ma) return { id: ma.id, name: ma.name, description: 'X 制作的应用', source: 'miniapp', icon: 'Layout', defaultSize: { width: 640, height: 480 } };
  return undefined;
}

/** 是否 X 制作的小程序 */
export function isMiniApp(id: AppIdentifier): boolean {
  return useMiniAppsStore.getState().list.some((m) => m.id === String(id));
}

/** 获取应用显示名称 */
export function getAppTitle(id: AppIdentifier): string {
  return getApp(id)?.name ?? String(id);
}

const MOBILE_BREAKPOINT = 640;

/** 是否小屏（手机/窄屏），用于窗口默认全屏 */
export function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerWidth < MOBILE_BREAKPOINT;
}

/** 获取应用默认窗口大小；小屏下返回全屏尺寸（减去任务栏，移动端任务栏 48px） */
export function getAppDefaultSize(id: AppIdentifier): { w: number; h: number } {
  if (typeof window !== 'undefined' && window.innerWidth < MOBILE_BREAKPOINT) {
    return {
      w: window.innerWidth,
      h: Math.max(280, window.innerHeight - 48),
    };
  }
  const app = getApp(id);
  if (app?.defaultSize) return { w: app.defaultSize.width, h: app.defaultSize.height };
  if (isBuiltin(id)) {
    const size = DEFAULT_SIZES[id];
    if (size) return { w: size.width, h: size.height };
  }
  return { w: 640, h: 480 };
}

/** 安装应用（写入已安装列表） */
export function installApp(manifest: AppManifest): { ok: boolean; error?: string } {
  if (manifest.source !== 'installed') return { ok: false, error: 'source 必须为 installed' };
  if (!manifest.id || !manifest.name) return { ok: false, error: 'id、name 必填' };
  if (BUILTIN_IDS.has(manifest.id)) return { ok: false, error: 'id 不能与内置应用重复' };
  const installed = loadInstalled();
  if (installed.some((m) => m.id === manifest.id)) return { ok: false, error: '该应用已安装' };
  installed.push(manifest);
  saveInstalled(installed);
  api.setUserConfigKey('installed_apps', installed).catch(() => {});
  return { ok: true };
}

/** 卸载已安装应用 */
export function uninstallApp(id: string): { ok: boolean; error?: string } {
  if (BUILTIN_IDS.has(id)) return { ok: false, error: '不能卸载内置应用' };
  const installed = loadInstalled().filter((m) => m.id !== id);
  if (installed.length === loadInstalled().length) return { ok: false, error: '未找到该应用' };
  saveInstalled(installed);
  api.setUserConfigKey('installed_apps', installed).catch(() => {});
  return { ok: true };
}

/** 已安装应用列表（只读） */
export function getInstalledApps(): AppManifest[] {
  return loadInstalled();
}

/** 解析运行时的“实际”内置 ID：若为安装应用的 alias，返回 aliasBuiltin；若为小程序则返回 null（由 MiniAppView 渲染） */
export function resolveBuiltinId(id: AppIdentifier): BuiltinAppId | null {
  const app = getApp(id);
  if (!app) return null;
  if (app.source === 'builtin') return id as BuiltinAppId;
  if (app.aliasBuiltin) return app.aliasBuiltin;
  if (app.source === 'miniapp') return null;
  return null;
}
