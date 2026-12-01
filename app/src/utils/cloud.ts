import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { AppSettings, CloudSession, Customer, TimberOrder } from '../types';
import {
  applyCloudSyncData,
  clearCloudSession,
  clearLocalUserData,
  getLocalOwnerUserId,
  listAllCustomersRaw,
  listAllOrdersRaw,
  loadCloudSession,
  loadSettings,
  saveCloudSession,
  setLocalOwnerUserId,
} from './db';

export const CLOUD_API_BASE = 'https://yh.pixelartvillage.org';

async function requestCloud<T>(
  path: string,
  method: 'GET' | 'POST',
  body?: unknown,
  token?: string
): Promise<T> {
  const url = `${CLOUD_API_BASE}${path}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      url,
      method,
      headers,
      data: body,
      connectTimeout: 15000,
      readTimeout: 30000,
    });
    const parsed = typeof res.data === 'string' ? JSON.parse(res.data || '{}') : res.data || {};
    if (res.status < 200 || res.status >= 300) {
      throw new Error(parsed.error || `云端请求失败 (${res.status})`);
    }
    return parsed as T;
  } else {
    const res = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const parsed = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(parsed.error || `云端请求失败 (${res.status})`);
    }
    return parsed as T;
  }
}

/** 切换不同账号前明确向用户确认，防止误清未同步数据或本地照片；首次绑定则直接保留当前离线数据 */
async function prepareLocalSpaceForUser(targetUserId: string): Promise<void> {
  const prevOwner = await getLocalOwnerUserId();
  if (prevOwner && prevOwner !== targetUserId) {
    const ok = confirm(
      '本机当前存有上一个账号的本地数据（含仅存本机的照片）。\n切换到新账号将会清空本机旧缓存并拉取新账号的云端数据，确认继续吗？'
    );
    if (!ok) {
      throw new Error('已取消切换账号');
    }
    await clearLocalUserData();
  }
  await setLocalOwnerUserId(targetUserId);
}

export async function registerCloudAccount(
  username: string,
  password: string
): Promise<CloudSession> {
  const res = await requestCloud<{ token: string; user: { id: string; username: string } }>(
    '/api/auth/register',
    'POST',
    { username: username.trim(), password }
  );
  await prepareLocalSpaceForUser(res.user.id);
  const session: CloudSession = {
    token: res.token,
    userId: res.user.id,
    username: res.user.username,
  };
  await saveCloudSession(session);
  await syncWithCloud(true);
  return (await loadCloudSession()) || session;
}

export async function loginCloudAccount(
  username: string,
  password: string
): Promise<CloudSession> {
  const res = await requestCloud<{ token: string; user: { id: string; username: string } }>(
    '/api/auth/login',
    'POST',
    { username: username.trim(), password }
  );
  await prepareLocalSpaceForUser(res.user.id);
  const session: CloudSession = {
    token: res.token,
    userId: res.user.id,
    username: res.user.username,
  };
  await saveCloudSession(session);
  await syncWithCloud(true);
  return (await loadCloudSession()) || session;
}

export async function logoutCloudAccount(): Promise<void> {
  // 退出前先尽力把未同步的新单据推一次上云，防止离线数据滞留本机
  await syncWithCloud(false);
  needsResync = false;
  const session = await loadCloudSession();
  await clearCloudSession();
  if (session?.token) {
    try {
      await requestCloud('/api/auth/logout', 'POST', {}, session.token);
    } catch {
      // 离线退出不影响清理本地登录态
    }
  }
}

let syncInFlight: Promise<number | null> | null = null;
let needsResync = false;

/**
 * 与云端双向合并同步：
 * - 同步占锁（位于首个 await 之前），杜绝并发穿透请求
 * - 内部始终抛出真实错误，外层按各自调用方的 throwOnError 决定吞错或上报，杜绝断网假报“同步完成”
 * - 若同步期间有新修改，自动排入补同步队列，确保不漏单
 */
export async function syncWithCloud(throwOnError = true): Promise<number | null> {
  const runOnce = async (session: CloudSession): Promise<number | null> => {
    const [customers, orders, settings] = await Promise.all([
      listAllCustomersRaw(),
      listAllOrdersRaw(),
      loadSettings(),
    ]);

    const payload = {
      customers: customers.map((c) => ({
        id: c.id,
        name: c.name,
        phone: c.phone,
        createdAt: c.createdAt,
        lastUsedAt: c.lastUsedAt,
        updatedAt: c.updatedAt || c.createdAt,
        deleted: Boolean(c.deleted),
      })),
      orders: orders.map((o) => {
        const { photoDataUrl: _photo, ...cleanOrder } = o;
        return {
          id: o.id,
          updatedAt: o.updatedAt || o.createdAt,
          deleted: Boolean(o.deleted),
          data: o.deleted ? undefined : cleanOrder,
        };
      }),
      settings: settings.updatedAt
        ? {
            updatedAt: settings.updatedAt,
            data: settings,
          }
        : null,
    };

    const res = await requestCloud<{
      syncedAt: number;
      customers: Customer[];
      orders: Array<{ id: string; updatedAt: number; deleted?: boolean; data?: TimberOrder }>;
      settings: { updatedAt: number; data: Partial<AppSettings> } | null;
    }>('/api/sync', 'POST', payload, session.token);

    // 落盘前复核：若同步期间已退出或切换了账号，立即丢弃过期响应
    const latestSession = await loadCloudSession();
    if (!latestSession || latestSession.token !== session.token) {
      return null;
    }

    await applyCloudSyncData({
      customers: res.customers || [],
      orders: res.orders || [],
      settings: res.settings || null,
    });

    const updatedSession: CloudSession = {
      ...latestSession,
      lastSyncedAt: res.syncedAt || Date.now(),
    };
    await saveCloudSession(updatedSession);
    return updatedSession.lastSyncedAt!;
  };

  if (syncInFlight) {
    needsResync = true;
  } else {
    syncInFlight = (async () => {
      try {
        let lastResult: number | null = null;
        do {
          needsResync = false;
          const current = await loadCloudSession();
          if (!current?.token) break;
          lastResult = await runOnce(current);
        } while (needsResync);
        return lastResult;
      } finally {
        syncInFlight = null;
      }
    })();
  }

  try {
    return await syncInFlight;
  } catch (e) {
    if (throwOnError) throw e;
    return null;
  }
}
