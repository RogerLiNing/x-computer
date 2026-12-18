import { afterEach, describe, expect, it } from 'vitest';
import { useDesktopStore } from '@/store/desktopStore';
import { useImChatStore } from '@/store/imChatStore';
import { acknowledgeOpenedBot, isViewingBotChat, notifyIncomingBotMessage } from './imBotAttention';

const chatWindow = {
  id: 'win-chat',
  appId: 'im-chat',
  title: '好友对话',
  x: 0,
  y: 0,
  width: 560,
  height: 520,
  isMinimized: false,
  isMaximized: false,
  isFocused: true,
  zIndex: 2,
};

afterEach(() => {
  useImChatStore.setState({
    tabs: [],
    activeBotId: null,
    messagesByBot: {},
    loadedBots: {},
    streamingByBot: {},
    flashingByBot: {},
  });
  useDesktopStore.setState({ windows: [], activeWindowId: null });
});

describe('im bot avatar flash', () => {
  it('flashes the list avatar when a bot sends a message and the chat is not being viewed', () => {
    notifyIncomingBotMessage('bot-a');
    expect(useImChatStore.getState().flashingByBot['bot-a']).toBe(true);
    expect(isViewingBotChat('bot-a')).toBe(false);
  });

  it('does not flash while the user is viewing that bot chat', () => {
    useImChatStore.setState({ activeBotId: 'bot-a' });
    useDesktopStore.setState({ windows: [chatWindow], activeWindowId: chatWindow.id });
    notifyIncomingBotMessage('bot-a');
    expect(isViewingBotChat('bot-a')).toBe(true);
    expect(useImChatStore.getState().flashingByBot['bot-a']).toBeUndefined();
  });

  it('flashes when the chat window is minimized even if that bot is still the active tab', () => {
    useImChatStore.setState({
      activeBotId: 'bot-a',
      tabs: [{
        botId: 'bot-a',
        botName: '审查专家',
        avatar: '🤖',
        role: 'Bot 好友',
        scene: 'normal_chat',
        unreadCount: 0,
      }],
    });
    useDesktopStore.setState({
      windows: [{ ...chatWindow, isMinimized: true, isFocused: false }],
      activeWindowId: null,
    });
    notifyIncomingBotMessage('bot-a');
    expect(useImChatStore.getState().flashingByBot['bot-a']).toBe(true);
    expect(useImChatStore.getState().tabs[0]?.unreadCount).toBe(1);
  });

  it('clears the unread badge when the already-open conversation is opened again', () => {
    useImChatStore.setState({
      activeBotId: 'bot-a',
      tabs: [{
        botId: 'bot-a',
        botName: '审查专家',
        avatar: '🤖',
        role: 'Bot 好友',
        scene: 'normal_chat',
        unreadCount: 2,
      }],
      flashingByBot: { 'bot-a': true },
    });
    acknowledgeOpenedBot('bot-a');
    expect(useImChatStore.getState().tabs[0]?.unreadCount).toBe(0);
    expect(useImChatStore.getState().flashingByBot['bot-a']).toBeUndefined();
  });

  it('stops flashing after opening the bot conversation', () => {
    notifyIncomingBotMessage('bot-a');
    useImChatStore.getState().openTab({
      botId: 'bot-a',
      botName: '审查专家',
      avatar: '🤖',
      role: 'Bot 好友',
      scene: 'normal_chat',
    });
    expect(useImChatStore.getState().flashingByBot['bot-a']).toBeUndefined();
  });
});
