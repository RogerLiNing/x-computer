import { useDesktopStore } from '@/store/desktopStore';
import { useImChatStore } from '@/store/imChatStore';

/** 用户正在前台查看该 Bot 对话时，来消息不需要闪动头像。 */
export function isViewingBotChat(botId: string): boolean {
  if (!botId) return false;
  const chatWin = useDesktopStore.getState().windows.find((w) => w.appId === 'im-chat');
  if (!chatWin || chatWin.isMinimized || !chatWin.isFocused) return false;
  return useImChatStore.getState().activeBotId === botId;
}

/** 用户打开或正在看这个会话：清掉列表未读和头像闪动。 */
export function acknowledgeOpenedBot(botId: string): void {
  if (!botId) return;
  useImChatStore.getState().clearTabUnread(botId);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('x:im-conversation-read', { detail: { botId } }));
  }
}

/** Bot 发来新消息：未在查看该会话时，让 IM 列表头像进入闪动。 */
export function notifyIncomingBotMessage(botId: string): void {
  if (!botId) return;
  const store = useImChatStore.getState();
  if (isViewingBotChat(botId)) {
    acknowledgeOpenedBot(botId);
    return;
  }
  store.markBotFlash(botId);
  // 对话窗最小化或失焦时，activeBotId 仍可能是该 Bot，未读也要补上
  if (store.tabs.some((t) => t.botId === botId) && store.activeBotId === botId) {
    store.incrementTabUnread(botId);
  }
}

/** 对话窗重新聚焦到当前 Bot 时，停止闪动并清掉未读徽标。 */
export function clearBotFlashIfViewing(botId: string | null | undefined): void {
  if (!botId) return;
  if (isViewingBotChat(botId)) acknowledgeOpenedBot(botId);
}
