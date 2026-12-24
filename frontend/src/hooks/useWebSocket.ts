import { useEffect, useRef, useCallback } from 'react';
import { useDesktopStore } from '@/store/desktopStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useConfigStore } from '@/store/configStore';

import { useAiDocumentStore } from '@/store/aiDocumentStore';
import { openNotificationLink } from '@/utils/openNotificationLink';
import { useDigitalHumanStore } from '@/store/digitalHumanStore';
import { notifyIncomingBotMessage } from '@/utils/imBotAttention';
import { buildComputerContext } from '@/utils/computerContext';
import { getUserId } from '@/utils/userId';

/**
 * WebSocket hook — connects frontend to backend in real-time.
 * Handles reconnection, event routing, and state synchronization.
 */

type WSMessage = {
  type: string;
  data: any;
};

// 生产环境走同域名，由 nginx 代理 /ws；开发环境 Vite proxy 代理到 :4000
const getWsUrl = () => {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
};
const RECONNECT_DELAY = 2000;
const MAX_RECONNECT_DELAY = 30000;

export function useWebSocket() {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const reconnectDelay = useRef(RECONNECT_DELAY);
  const desktopStore = useDesktopStore;
  const connectionStore = useConnectionStore;

  const connect = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return;

    try {
      const ws = new WebSocket(getWsUrl());
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('[WS] Connected to X-Computer server');
        reconnectDelay.current = RECONNECT_DELAY;
        const cs = connectionStore.getState();
        cs.setConnected(true);
        cs.setSendWs((msg) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
        });
        // 连接后立即发送 auth 消息关联 userId
        ws.send(JSON.stringify({ type: 'auth', data: { userId: getUserId() } }));
        sendComputerContext();
      };

      ws.onclose = () => {
        console.log('[WS] Disconnected, scheduling reconnect...');
        connectionStore.getState().setConnected(false);
        connectionStore.getState().setSendWs(null);
        scheduleReconnect();
      };

      ws.onerror = (err) => {
        console.error('[WS] Error:', err);
      };

      ws.onmessage = (event) => {
        try {
          const msg: WSMessage = JSON.parse(event.data);
          handleMessage(msg);
        } catch (err) {
          console.error('[WS] Failed to parse message:', err);
        }
      };
    } catch (err) {
      console.error('[WS] Failed to connect:', err);
      scheduleReconnect();
    }
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    reconnectTimer.current = window.setTimeout(() => {
      reconnectDelay.current = Math.min(reconnectDelay.current * 1.5, MAX_RECONNECT_DELAY);
      connect();
    }, reconnectDelay.current);
  }, [connect]);

  const handleMessage = useCallback((msg: WSMessage) => {
    const cs = connectionStore.getState();

    switch (msg.type) {
      case 'editor_stream':
        useAiDocumentStore.getState().appendContent(msg.data.windowId, msg.data.chunk ?? '');
        break;

      case 'editor_stream_end':
        useAiDocumentStore.getState().setStreaming(msg.data.windowId, false);
        break;

      case 'editor_stream_error':
        useAiDocumentStore.getState().setStreaming(msg.data.windowId, false);
        cs.addNotification({
          type: 'error',
          title: '编辑器助手',
          message: msg.data?.error ?? '生成失败',
        });
        break;

      case 'x_proactive_message':
        cs.addXProactiveMessage(msg.data);
        useDigitalHumanStore.getState().setActivity('alert', 5000);
        notifyIncomingBotMessage('builtin-x');
        break;
      case 'x2050_updated':
        window.dispatchEvent(new CustomEvent('x:x2050-updated', { detail: msg.data }));
        break;
      case 'fs_changed':
        window.dispatchEvent(new CustomEvent('x:fs-changed', { detail: msg.data }));
        window.dispatchEvent(new Event('x:desktop-files-changed'));
        break;
      case 'skills_changed':
        window.dispatchEvent(new Event('x:skills-changed'));
        break;
      case 'user_config_changed': {
        const key = msg.data?.key;
        const val = msg.data?.value;
        const cfg = useConfigStore.getState();
        if (key === 'desktop_layout' && val && typeof val === 'object' && !Array.isArray(val)) {
          cfg.setDesktopIconPositionsFromCloud(val as Record<string, { col: number; row: number }>);
        } else if (key === 'wallpaper_id' && typeof val === 'string') {
          cfg.setWallpaperIdFromCloud(val);
        } else if (key === 'approval_mode' && (val === 'ask' || val === 'auto' || val === 'all')) {
          cfg.setApprovalModeFromCloud(val);
        } else if (key === 'x_agents' || key === 'x_agent_teams' || key === 'x_agent_groups') {
          window.dispatchEvent(new Event('x:im-agents-changed'));
        }
        break;
      }
      case 'notification_updated':
      case 'notification_created':
        window.dispatchEvent(new Event('x:notifications-refresh'));
        window.dispatchEvent(new Event('x:workbench-refresh'));
        if(msg.type==='notification_created'&&msg.data?.sessionId&&msg.data?.message)window.dispatchEvent(new CustomEvent('x:reminder-arrived',{detail:msg.data}));
        break;

      case 'living_ai_status': {
        const phase = msg.data?.state?.phase;
        if (phase === 'observing' || phase === 'reflecting' || phase === 'acting') {
          useDigitalHumanStore.getState().setActivity('thinking');
        } else if (phase === 'error') {
          useDigitalHumanStore.getState().setActivity('alert', 5000);
        } else if (phase === 'sleeping' || phase === 'waiting' || phase === 'paused') {
          useDigitalHumanStore.getState().setActivity('idle');
        }
        break;
      }

      case 'heartbeat_notification':
        cs.addNotification({
          type: 'info',
          title: '🔔 X 主脑提醒',
          message: msg.data?.content ?? '您有一条新通知',
          actionRequired: false,
        });
        break;

      case 'personal_agent_outreach': {
        const payload = msg.data;
        if (payload?.id && payload?.title) {
          cs.addPersonalOutreach(payload);
          useDigitalHumanStore.getState().setActivity('alert', 6000);
          window.dispatchEvent(new CustomEvent('x:personal-agent-outreach', { detail: payload }));
          notifyIncomingBotMessage('builtin-personal');
          if (
            typeof document !== 'undefined' &&
            document.hidden &&
            typeof window !== 'undefined' &&
            'Notification' in window &&
            window.Notification.permission === 'granted'
          ) {
            try {
              const nativeNotif = new window.Notification(payload.title, {
                body: String(payload.content ?? '').slice(0, 140),
              });
              nativeNotif.onclick = () => {
                window.focus();
                if (payload.sessionId) openNotificationLink(`app:chat-session:${payload.sessionId}`);
                nativeNotif.close();
              };
            } catch {
              // ignore browser notification errors
            }
          }
        }
        break;
      }

      case 'app_channel':
        cs.notifyAppChannel(msg.data?.appId ?? '', msg.data?.message);
        break;

      case 'node_online':
      case 'node_offline':
      case 'node_task_progress':
      case 'node_task_updated':
        window.dispatchEvent(new CustomEvent('x:nodes-changed', { detail: msg }));
        break;

      case 'qq_channel_message':
        window.dispatchEvent(new CustomEvent('x:qq-channel-message', { detail: msg.data }));
        if (msg.data?.fromId && msg.data.fromId !== 'self') notifyIncomingBotMessage(msg.data.qqId ? 'channel-qq:'+msg.data.qqId : 'channel-qq');
        break;

      case 'im_group_created':
      case 'im_group_updated':
      case 'im_group_deleted':
      case 'im_group_message':
      case 'im_group_decision':
        window.dispatchEvent(new CustomEvent('x:im-group-event', { detail: msg }));
        if (msg.type === 'im_group_decision' && msg.data?.groupId) {
          useDigitalHumanStore.getState().setActivity('alert', 8000);
          cs.addPersonalOutreach({
            id: msg.data.decision?.id ?? `gd-${Date.now()}`,
            kind: 'event_report',
            priority: 'urgent',
            title: `⏸️ 群聊「${msg.data.groupTitle ?? '项目群'}」等你拍板`,
            content: msg.data.decision?.question ?? '有关键决策需要你确认后继续推进',
            groupId: msg.data.groupId,
            groupTitle: msg.data.groupTitle,
            createdAt: Date.now(),
          });
        }
        break;

      case 'fs_result':
      case 'shell_result':
        // Handled via callback registration
        const cb = pendingCallbacks.get(msg.data._callbackId);
        if (cb) {
          cb(msg.data);
          pendingCallbacks.delete(msg.data._callbackId);
        }
        break;
    }
  }, []);

  const send = useCallback((msg: WSMessage) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
    }
  }, []);

  const sendComputerContext = useCallback(() => {
    const ds = desktopStore.getState();
    const cs = connectionStore.getState();
    const ctx = buildComputerContext({
      windows: ds.windows,
      activeWindowId: ds.activeWindowId,
      taskbarPinned: useConfigStore.getState().taskbarPinned,
      notifications: cs.notifications,
    });
    send({ type: 'set_computer_context', data: ctx });
  }, [send]);

  useEffect(() => {
    connect();
    return () => {
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [connect]);

  // Push computer context to backend when desktop state changes (throttled) so AI perceives current state
  useEffect(() => {
    const CONTEXT_THROTTLE_MS = 1500;
    let throttleTimer: number | null = null;
    const unsub = desktopStore.subscribe(() => {
      if (wsRef.current?.readyState !== WebSocket.OPEN) return;
      if (throttleTimer != null) return;
      throttleTimer = window.setTimeout(() => {
        throttleTimer = null;
        sendComputerContext();
      }, CONTEXT_THROTTLE_MS);
    });
    return () => {
      unsub();
      if (throttleTimer != null) clearTimeout(throttleTimer);
    };
  }, [sendComputerContext]);

  return { send, sendComputerContext, ws: wsRef };
}

// ── Callback registry for request-response patterns ────────

const pendingCallbacks = new Map<string, (data: any) => void>();
let callbackCounter = 0;

export function registerCallback(callback: (data: any) => void): string {
  const id = `cb-${++callbackCounter}-${Date.now()}`;
  pendingCallbacks.set(id, callback);
  return id;
}
