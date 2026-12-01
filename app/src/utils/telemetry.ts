import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { CLOUD_API_BASE } from './cloud';
import { loadCloudSession } from './db';

export const APP_VERSION = '1.39';

export type TelemetryEventType =
  | 'open_app'
  | 'ai_recognize'
  | 'order_session'
  | 'export_excel'
  | 'app_error';

interface TelemetryEvent {
  id: string;
  eventType: TelemetryEventType;
  payload: Record<string, unknown>;
  createdAt: number;
}

const DEVICE_ID_KEY = 'yonghong_device_id_v1';
const QUEUE_KEY = 'yonghong_telemetry_queue_v1';
const MAX_QUEUE = 100;

let flushTimer: number | null = null;
let flushing = false;

function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return 'dev_unknown';
  }
}

function getDeviceInfo(): string {
  try {
    const ua = navigator.userAgent || '';
    const m = ua.match(/Android\s[\d.]+;\s*([^;)]+)/i);
    if (m) return `Android/${m[1].trim()}`.slice(0, 64);
    if (/iPhone|iPad/i.test(ua)) return 'iOS';
    return Capacitor.isNativePlatform() ? 'Android' : 'Web';
  } catch {
    return 'Unknown';
  }
}

function readQueue(): TelemetryEvent[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeQueue(list: TelemetryEvent[]): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(list.slice(-MAX_QUEUE)));
  } catch {
    // 忽略存储满异常
  }
}

function scheduleFlush(delayMs = 4000): void {
  if (typeof window === 'undefined' || flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushTelemetry();
  }, delayMs);
}

/** 轻量无感埋点：严格白名单事件类型，仅记录操作路线与统计指标，绝不传照片、客户姓名电话或原始业务内容 */
export function trackEvent(
  eventType: TelemetryEventType,
  payload: Record<string, unknown> = {}
): void {
  try {
    const queue = readQueue();
    queue.push({
      id: `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      eventType,
      payload,
      createdAt: Date.now(),
    });
    writeQueue(queue);
    scheduleFlush(4000);
  } catch {
    // 埋点绝不允许影响主业务
  }
}

/** 将本地暂存的使用轨迹按事件唯一 ID 批量静默上报到专属云端（未登录也可上报，断网保留本地稍后补传） */
export async function flushTelemetry(): Promise<void> {
  if (flushing) return;
  const queue = readQueue();
  if (queue.length === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  flushing = true;
  const batch = queue.slice(0, 30);
  const sentIds = new Set(batch.map((ev) => ev.id));
  let hasMore = false;

  try {
    const session = await loadCloudSession().catch(() => null);
    const body = {
      deviceId: getDeviceId(),
      username: session?.username || '',
      appVersion: APP_VERSION,
      deviceInfo: getDeviceInfo(),
      events: batch.map((ev) => ({
        eventType: ev.eventType,
        payload: ev.payload,
        createdAt: ev.createdAt,
      })),
    };
    const url = `${CLOUD_API_BASE}/api/telemetry`;

    let ok = false;
    if (Capacitor.isNativePlatform()) {
      const res = await CapacitorHttp.post({
        url,
        headers: { 'Content-Type': 'application/json' },
        data: body,
        connectTimeout: 8000,
        readTimeout: 10000,
      });
      ok = res.status >= 200 && res.status < 300;
    } else {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      ok = res.ok;
    }

    if (ok) {
      const latest = readQueue();
      const remaining = latest.filter((ev) => !sentIds.has(ev.id));
      writeQueue(remaining);
      hasMore = remaining.length > 0;
    }
  } catch {
    // 静默忽略网络异常，下次有网自动补传
  } finally {
    flushing = false;
    if (hasMore) {
      scheduleFlush(1200);
    }
  }
}
