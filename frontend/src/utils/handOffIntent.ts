import { useDesktopStore } from '@/store/desktopStore';
import { useIntentStore } from '@/store/intentStore';

/** 把一句话交给助手：登记交办，并把已有的聊天窗口带到前面（没有则打开一个）。 */
export function handOffIntent(raw: string): boolean {
  const id = useIntentStore.getState().submit(raw);
  if (!id) return false;
  const desktop = useDesktopStore.getState();
  const chatWindow = [...desktop.windows].reverse().find((item) => item.appId === 'chat');
  if (chatWindow) desktop.focusWindow(chatWindow.id);
  else desktop.openApp('chat');
  return true;
}
