import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AppWindow } from '@shared/index';
import { Taskbar } from './Taskbar';

const mockWindows: AppWindow[] = [
  {
    id: 'w-im',
    appId: 'im',
    title: '好友',
    x: 100,
    y: 40,
    width: 320,
    height: 700,
    isMinimized: false,
    isMaximized: false,
    isFocused: true,
    zIndex: 2,
  },
  {
    id: 'w-bot-chat',
    appId: 'im-chat',
    title: 'X-Bot 对话',
    x: 200,
    y: 80,
    width: 740,
    height: 560,
    isMinimized: true,
    isMaximized: false,
    isFocused: false,
    zIndex: 1,
  },
];

vi.mock('@/store/desktopStore', () => ({
  useDesktopStore: () => ({
    windows: mockWindows,
    activeWindowId: 'w-im',
    openApp: vi.fn(),
    focusWindow: vi.fn(),
    minimizeWindow: vi.fn(),
    closeWindow: vi.fn(),
    reorderWindow: vi.fn(),
  }),
}));

vi.mock('@/store/configStore', () => ({
  useConfigStore: () => ({
    taskbarPinned: ['file-manager', 'chat'],
    toggleSearch: vi.fn(),
  }),
}));

vi.mock('@/store/connectionStore', () => ({
  useConnectionStore: () => ({ connected: true }),
}));

it('keeps pinned icons fixed on the left and places all open/minimized windows to their right', () => {
  const html = renderToStaticMarkup(createElement(Taskbar));
  expect(html).toContain('好友');
  expect(html).toContain('X-Bot 对话');
  expect(html).toContain('已最小化，点击还原');

  const imPinnedIdx = html.indexOf('data-taskbar-pinned-id="im"');
  const filePinnedIdx = html.indexOf('data-taskbar-pinned-id="file-manager"');
  const chatPinnedIdx = html.indexOf('data-taskbar-pinned-id="chat"');
  const dividerIdx = html.indexOf('data-taskbar-divider="true"');
  const imWinIdx = html.indexOf('data-taskbar-window-id="w-im"');
  const botWinIdx = html.indexOf('data-taskbar-window-id="w-bot-chat"');

  expect(imPinnedIdx).toBeGreaterThan(-1);
  expect(filePinnedIdx).toBeGreaterThan(imPinnedIdx);
  expect(chatPinnedIdx).toBeGreaterThan(filePinnedIdx);
  expect(dividerIdx).toBeGreaterThan(chatPinnedIdx);
  expect(imWinIdx).toBeGreaterThan(dividerIdx);
  expect(botWinIdx).toBeGreaterThan(dividerIdx);
});
