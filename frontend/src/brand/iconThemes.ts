/**
 * Per-app icon tile themes for the Signal Ink VI.
 * Each app gets a distinctive gradient + glyph key (not a shared accent blob).
 */

export type IconGlyph =
  | 'folder'
  | 'terminal'
  | 'globe'
  | 'chat'
  | 'brain'
  | 'code'
  | 'file'
  | 'table'
  | 'mail'
  | 'calendar'
  | 'settings'
  | 'puzzle'
  | 'bot'
  | 'image'
  | 'office'
  | 'play'
  | 'card'
  | 'shield'
  | 'canvas'
  | 'diff'
  | 'activity'
  | 'server'
  | 'users'
  | 'note'
  | 'timer'
  | 'bookmark'
  | 'clipboard'
  | 'target'
  | 'key'
  | 'convert'
  | 'calculator'
  | 'palette'
  | 'dice'
  | 'book'
  | 'userCheck'
  | 'planner'
  | 'history'
  | 'reading'
  | 'layout'
  | 'kanban'
  | 'generic';

export interface IconTheme {
  from: string;
  to: string;
  glyph: IconGlyph;
}

/** App id → theme. Unknown apps fall back via Lucide name mapping. */
export const APP_ICON_THEMES: Record<string, IconTheme> = {
  'file-manager': { from: '#2a6f8f', to: '#1a4a62', glyph: 'folder' },
  terminal: { from: '#1f6b4f', to: '#0f3d2e', glyph: 'terminal' },
  browser: { from: '#3a6ea5', to: '#1e3f66', glyph: 'globe' },
  chat: { from: '#e8456a', to: '#8f2448', glyph: 'chat' },
  x: { from: '#2f9e8f', to: '#1a5c55', glyph: 'brain' },
  'code-editor': { from: '#4a7c59', to: '#2a4a35', glyph: 'code' },
  'text-editor': { from: '#6b7280', to: '#374151', glyph: 'file' },
  spreadsheet: { from: '#059669', to: '#064e3b', glyph: 'table' },
  email: { from: '#2563eb', to: '#1e3a8a', glyph: 'mail' },
  calendar: { from: '#c2410c', to: '#7c2d12', glyph: 'calendar' },
  now: { from: '#d97706', to: '#7c2d12', glyph: 'activity' },
  settings: { from: '#64748b', to: '#334155', glyph: 'settings' },
  'plugin-manager': { from: '#7c3aed', to: '#4c1d95', glyph: 'puzzle' },
  'digital-human': { from: '#2f9e8f', to: '#0f4c47', glyph: 'bot' },
  'image-viewer': { from: '#db2777', to: '#831843', glyph: 'image' },
  'office-viewer': { from: '#0d9488', to: '#115e59', glyph: 'office' },
  'media-viewer': { from: '#e11d48', to: '#881337', glyph: 'play' },
  'agent-manager': { from: '#0891b2', to: '#164e63', glyph: 'bot' },
  subscription: { from: '#ca8a04', to: '#713f12', glyph: 'card' },
  admin: { from: '#b91c1c', to: '#7f1d1d', glyph: 'shield' },
  canvas: { from: '#d97706', to: '#78350f', glyph: 'canvas' },
  diff: { from: '#4f46e5', to: '#312e81', glyph: 'diff' },
  'system-monitor': { from: '#16a34a', to: '#14532d', glyph: 'activity' },
  nodes: { from: '#475569', to: '#1e293b', glyph: 'server' },
  im: { from: '#0284c7', to: '#0c4a6e', glyph: 'users' },
  'im-chat': { from: '#0369a1', to: '#0c4a6e', glyph: 'chat' },
  'im-group-chat': { from: '#0369a1', to: '#082f49', glyph: 'users' },
  'quick-notes': { from: '#eab308', to: '#854d0e', glyph: 'note' },
  pomodoro: { from: '#ef4444', to: '#7f1d1d', glyph: 'timer' },
  'world-clock': { from: '#0ea5e9', to: '#075985', glyph: 'globe' },
  bookmarks: { from: '#f59e0b', to: '#92400e', glyph: 'bookmark' },
  'clipboard-manager': { from: '#78716c', to: '#44403c', glyph: 'clipboard' },
  'habit-tracker': { from: '#22c55e', to: '#166534', glyph: 'target' },
  'password-generator': { from: '#a855f7', to: '#581c87', glyph: 'key' },
  'unit-converter': { from: '#14b8a6', to: '#115e59', glyph: 'convert' },
  calculator: { from: '#3b82f6', to: '#1e3a8a', glyph: 'calculator' },
  'color-picker': { from: '#ec4899', to: '#9d174d', glyph: 'palette' },
  'dice-roller': { from: '#8b5cf6', to: '#4c1d95', glyph: 'dice' },
  'decision-journal': { from: '#78716c', to: '#292524', glyph: 'book' },
  'delegation-tracker': { from: '#0d9488', to: '#134e4a', glyph: 'userCheck' },
  'weekly-planner': { from: '#ea580c', to: '#7c2d12', glyph: 'planner' },
  changelog: { from: '#64748b', to: '#1e293b', glyph: 'history' },
  'reading-list': { from: '#b45309', to: '#78350f', glyph: 'reading' },
  'x-board': { from: '#2f9e8f', to: '#134e4a', glyph: 'kanban' },
  'task-timeline': { from: '#1a4f6e', to: '#0b1220', glyph: 'history' },
};

/** Lucide manifest icon name → fallback theme when app id is unknown */
export const LUCIDE_ICON_THEMES: Record<string, IconTheme> = {
  FolderOpen: { from: '#2a6f8f', to: '#1a4a62', glyph: 'folder' },
  Folder: { from: '#2a6f8f', to: '#1a4a62', glyph: 'folder' },
  Terminal: { from: '#1f6b4f', to: '#0f3d2e', glyph: 'terminal' },
  Globe: { from: '#3a6ea5', to: '#1e3f66', glyph: 'globe' },
  MessageSquare: { from: '#e8456a', to: '#8f2448', glyph: 'chat' },
  Brain: { from: '#2f9e8f', to: '#1a5c55', glyph: 'brain' },
  Code: { from: '#4a7c59', to: '#2a4a35', glyph: 'code' },
  FileText: { from: '#6b7280', to: '#374151', glyph: 'file' },
  Table: { from: '#059669', to: '#064e3b', glyph: 'table' },
  Mail: { from: '#2563eb', to: '#1e3a8a', glyph: 'mail' },
  Calendar: { from: '#c2410c', to: '#7c2d12', glyph: 'calendar' },
  Settings: { from: '#64748b', to: '#334155', glyph: 'settings' },
  Puzzle: { from: '#7c3aed', to: '#4c1d95', glyph: 'puzzle' },
  Bot: { from: '#2f9e8f', to: '#0f4c47', glyph: 'bot' },
  Image: { from: '#db2777', to: '#831843', glyph: 'image' },
  FileSpreadsheet: { from: '#0d9488', to: '#115e59', glyph: 'office' },
  Play: { from: '#e11d48', to: '#881337', glyph: 'play' },
  CreditCard: { from: '#ca8a04', to: '#713f12', glyph: 'card' },
  Shield: { from: '#b91c1c', to: '#7f1d1d', glyph: 'shield' },
  GitCompare: { from: '#4f46e5', to: '#312e81', glyph: 'diff' },
  Activity: { from: '#16a34a', to: '#14532d', glyph: 'activity' },
  Server: { from: '#475569', to: '#1e293b', glyph: 'server' },
  Users: { from: '#0284c7', to: '#0c4a6e', glyph: 'users' },
  StickyNote: { from: '#eab308', to: '#854d0e', glyph: 'note' },
  Timer: { from: '#ef4444', to: '#7f1d1d', glyph: 'timer' },
  Bookmark: { from: '#f59e0b', to: '#92400e', glyph: 'bookmark' },
  Clipboard: { from: '#78716c', to: '#44403c', glyph: 'clipboard' },
  Target: { from: '#22c55e', to: '#166534', glyph: 'target' },
  Key: { from: '#a855f7', to: '#581c87', glyph: 'key' },
  ArrowLeftRight: { from: '#14b8a6', to: '#115e59', glyph: 'convert' },
  Calculator: { from: '#3b82f6', to: '#1e3a8a', glyph: 'calculator' },
  Palette: { from: '#ec4899', to: '#9d174d', glyph: 'palette' },
  Dices: { from: '#8b5cf6', to: '#4c1d95', glyph: 'dice' },
  BookOpen: { from: '#78716c', to: '#292524', glyph: 'book' },
  UserCheck: { from: '#0d9488', to: '#134e4a', glyph: 'userCheck' },
  History: { from: '#64748b', to: '#1e293b', glyph: 'history' },
  BookMarked: { from: '#b45309', to: '#78350f', glyph: 'reading' },
  Layout: { from: '#1a4f6e', to: '#0b1220', glyph: 'layout' },
  Kanban: { from: '#2f9e8f', to: '#134e4a', glyph: 'kanban' },
  Clock: { from: '#0ea5e9', to: '#075985', glyph: 'timer' },
};

export const DEFAULT_ICON_THEME: IconTheme = {
  from: '#1a4f6e',
  to: '#0b1220',
  glyph: 'generic',
};

export function resolveIconTheme(appId?: string | null, lucideName?: string | null): IconTheme {
  if (appId && APP_ICON_THEMES[appId]) return APP_ICON_THEMES[appId];
  if (lucideName && LUCIDE_ICON_THEMES[lucideName]) return LUCIDE_ICON_THEMES[lucideName];
  return DEFAULT_ICON_THEME;
}
