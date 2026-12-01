export interface Env {
  DB: D1Database;
  ADMIN_SECRET?: string;
}

const ALLOWED_TELEMETRY_EVENTS = new Set([
  'open_app',
  'ai_recognize',
  'order_session',
  'export_excel',
  'app_error',
]);

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

/** 服务端字段级隐私白名单清洗：严格按事件类型只保留允许的统计字段，彻底杜绝任意文本或隐私入库 */
function sanitizeTelemetryPayload(
  eventType: string,
  raw: unknown
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const safeNum = (v: unknown, min = 0, max = 10_000_000): number | undefined => {
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : undefined;
  };
  const safeStr = (v: unknown, maxLen = 32): string | undefined =>
    typeof v === 'string' ? v.trim().slice(0, maxLen) : undefined;

  if (eventType === 'open_app') {
    return {};
  }
  if (eventType === 'ai_recognize') {
    const out: Record<string, unknown> = {
      ok: src.ok === true,
      isRetry: src.isRetry === true,
    };
    const ms = safeNum(src.ms ?? src.durationMs, 0, 600_000);
    if (ms !== undefined) out.ms = ms;
    const suspectCount = safeNum(src.suspectCount ?? src.yellowCount, 0, 50);
    if (suspectCount !== undefined) out.suspectCount = suspectCount;
    return out;
  }
  if (eventType === 'order_session') {
    const out: Record<string, unknown> = {};
    const source = safeStr(src.source, 16);
    if (source === 'photo' || source === 'manual') out.source = source;
    if (typeof src.hasAiBaseline === 'boolean') out.hasAiBaseline = src.hasAiBaseline;
    const action = safeStr(src.action, 16);
    if (action && ['save', 'export', 'back', 'switch', 'next_photo'].includes(action)) {
      out.action = action;
    }
    if (Array.isArray(src.editedDiameters)) {
      out.editedDiameters = src.editedDiameters
        .map((x) => Number(x))
        .filter((n) => Number.isInteger(n) && n >= 4 && n <= 60)
        .slice(0, 20);
    }
    const editedCount = safeNum(src.editedCount, 0, 50);
    if (editedCount !== undefined) out.editedCount = editedCount;
    out.priceChanged = src.priceChanged === true;
    out.deductionChanged = src.deductionChanged === true;
    out.usedPreview = src.usedPreview === true;
    out.usedExport = src.usedExport === true;
    const reRecognizeCount = safeNum(src.reRecognizeCount, 0, 50);
    if (reRecognizeCount !== undefined) out.reRecognizeCount = reRecognizeCount;
    const durationSec = safeNum(src.durationSec, 0, 86_400);
    if (durationSec !== undefined) out.durationSec = durationSec;
    return out;
  }
  if (eventType === 'export_excel') {
    const out: Record<string, unknown> = {};
    const mode = safeStr(src.mode, 32);
    const allowedModes = new Set([
      'editor_single',
      'customer_single',
      'customer_multi',
      'accounting_single',
      'accounting_multi',
    ]);
    if (mode && allowedModes.has(mode)) out.mode = mode;
    const orderCount = safeNum(src.orderCount, 0, 10_000);
    if (orderCount !== undefined) out.orderCount = orderCount;
    const customerCount = safeNum(src.customerCount, 0, 10_000);
    if (customerCount !== undefined) out.customerCount = customerCount;
    return out;
  }
  if (eventType === 'app_error') {
    const out: Record<string, unknown> = {};
    const errType = safeStr(src.errType, 24);
    if (errType && ['render', 'runtime', 'promise'].includes(errType)) {
      out.errType = errType;
    }
    const errCode = safeStr(src.errCode, 32)?.toLowerCase();
    const allowedErrCodes = new Set([
      'timeout',
      'network',
      'storage',
      'permission',
      'parse',
      'js_runtime',
      'http_401',
      'http_403',
      'http_404',
      'http_429',
      'http_500',
      'http_502',
      'http_503',
      'other',
    ]);
    if (errCode && allowedErrCodes.has(errCode)) out.errCode = errCode;
    return out;
  }
  return {};
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomHex(len = 32): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(salt),
      iterations: 100000,
      hash: 'SHA-256',
    },
    key,
    256
  );
  return toHex(bits);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function getAuthedUser(request: Request, env: Env): Promise<{ id: string; username: string } | null> {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT u.id, u.username FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > ?`
  )
    .bind(token, now)
    .first<{ id: string; username: string }>();
  return row || null;
}

interface SyncCustomerPayload {
  id: string;
  name: string;
  phone: string;
  createdAt: number;
  lastUsedAt: number;
  updatedAt?: number;
  deleted?: boolean;
}

interface SyncOrderPayload {
  id: string;
  updatedAt: number;
  deleted?: boolean;
  data?: Record<string, unknown>;
}

interface SyncSettingsPayload {
  updatedAt: number;
  data: Record<string, unknown>;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === '/api/health' && request.method === 'GET') {
        return json({ ok: true, service: 'yonghong-cloud-api', time: Date.now() });
      }

      // ===== 注册 =====
      if (path === '/api/auth/register' && request.method === 'POST') {
        const body = (await request.json()) as { username?: string; password?: string };
        const username = (body.username || '').trim();
        const password = String(body.password || '');
        if (username.length < 2 || username.length > 32) {
          return json({ error: '账号长度需在 2~32 位之间（建议填手机号或姓名）' }, 400);
        }
        if (password.length < 6 || password.length > 64) {
          return json({ error: '密码长度需至少 6 位' }, 400);
        }

        const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?')
          .bind(username)
          .first();
        if (existing) {
          return json({ error: '该账号已注册，请直接登录' }, 409);
        }

        const userId = `u_${randomHex(12)}`;
        const salt = randomHex(16);
        const passwordHash = await hashPassword(password, salt);
        const now = Date.now();
        const token = randomHex(32);
        const expiresAt = now + 365 * 24 * 60 * 60 * 1000;

        await env.DB.batch([
          env.DB.prepare(
            'INSERT INTO users (id, username, password_hash, salt, created_at) VALUES (?, ?, ?, ?, ?)'
          ).bind(userId, username, passwordHash, salt, now),
          env.DB.prepare(
            'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
          ).bind(token, userId, now, expiresAt),
        ]);

        return json({ token, user: { id: userId, username } });
      }

      // ===== 登录（含连续输错 5 次锁定 10 分钟限流保护） =====
      if (path === '/api/auth/login' && request.method === 'POST') {
        const body = (await request.json()) as { username?: string; password?: string };
        const username = (body.username || '').trim();
        const password = String(body.password || '');
        if (!username || !password) {
          return json({ error: '请输入账号和密码' }, 400);
        }

        const now = Date.now();
        const attempt = await env.DB.prepare(
          'SELECT fail_count, locked_until FROM login_attempts WHERE username = ?'
        )
          .bind(username)
          .first<{ fail_count: number; locked_until: number }>();

        if (attempt && attempt.locked_until > now) {
          const mins = Math.ceil((attempt.locked_until - now) / 60000);
          return json({ error: `密码连续错误次数过多，请 ${mins} 分钟后再试` }, 429);
        }

        const user = await env.DB.prepare(
          'SELECT id, username, password_hash, salt FROM users WHERE username = ?'
        )
          .bind(username)
          .first<{ id: string; username: string; password_hash: string; salt: string }>();

        const valid = user
          ? timingSafeEqual(await hashPassword(password, user.salt), user.password_hash)
          : false;

        if (!user || !valid) {
          const nextFails = (attempt && attempt.locked_until <= now ? attempt.fail_count : 0) + 1;
          const lockedUntil = nextFails >= 5 ? now + 10 * 60 * 1000 : 0;
          await env.DB.prepare(
            `INSERT INTO login_attempts (username, fail_count, locked_until)
             VALUES (?, ?, ?)
             ON CONFLICT(username) DO UPDATE SET fail_count = excluded.fail_count, locked_until = excluded.locked_until`
          )
            .bind(username, nextFails >= 5 ? 0 : nextFails, lockedUntil)
            .run();
          return json({ error: '账号或密码错误' }, 401);
        }

        const token = randomHex(32);
        const expiresAt = now + 365 * 24 * 60 * 60 * 1000;
        await env.DB.batch([
          env.DB.prepare('DELETE FROM login_attempts WHERE username = ?').bind(username),
          env.DB.prepare(
            'INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
          ).bind(token, user.id, now, expiresAt),
        ]);

        return json({ token, user: { id: user.id, username: user.username } });
      }

      // ===== 退出登录 =====
      if (path === '/api/auth/logout' && request.method === 'POST') {
        const auth = request.headers.get('Authorization') || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (token) {
          await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(token).run();
        }
        return json({ ok: true });
      }

      // ===== 当前账号 =====
      if (path === '/api/auth/me' && request.method === 'GET') {
        const user = await getAuthedUser(request, env);
        if (!user) return json({ error: '登录已失效，请重新登录' }, 401);
        return json({ user });
      }

      // ===== 双向合并同步 =====
      if (path === '/api/sync' && request.method === 'POST') {
        const user = await getAuthedUser(request, env);
        if (!user) return json({ error: '请先登录账号' }, 401);

        const body = (await request.json()) as {
          customers?: SyncCustomerPayload[];
          orders?: SyncOrderPayload[];
          settings?: SyncSettingsPayload | null;
        };

        const stmts: D1PreparedStatement[] = [];

        // 1. 合并客户（按 updated_at 取最新）
        if (Array.isArray(body.customers)) {
          for (const c of body.customers) {
            if (!c?.id) continue;
            const updatedAt = Number(c.updatedAt || c.lastUsedAt || c.createdAt || Date.now());
            const deleted = c.deleted ? 1 : 0;
            stmts.push(
              env.DB.prepare(
                `INSERT INTO customers (user_id, id, name, phone, created_at, last_used_at, updated_at, deleted)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(user_id, id) DO UPDATE SET
                   name = CASE WHEN excluded.updated_at >= customers.updated_at THEN excluded.name ELSE customers.name END,
                   phone = CASE WHEN excluded.updated_at >= customers.updated_at THEN excluded.phone ELSE customers.phone END,
                   last_used_at = CASE WHEN excluded.last_used_at > customers.last_used_at THEN excluded.last_used_at ELSE customers.last_used_at END,
                   deleted = CASE WHEN excluded.updated_at >= customers.updated_at THEN excluded.deleted ELSE customers.deleted END,
                   updated_at = MAX(customers.updated_at, excluded.updated_at)`
              ).bind(
                user.id,
                String(c.id),
                String(c.name || ''),
                String(c.phone || ''),
                Number(c.createdAt || updatedAt),
                Number(c.lastUsedAt || updatedAt),
                updatedAt,
                deleted
              )
            );
          }
        }

        // 2. 合并单据（剥离照片字段，按 updated_at 取最新）
        if (Array.isArray(body.orders)) {
          for (const o of body.orders) {
            if (!o?.id) continue;
            const updatedAt = Number(o.updatedAt || Date.now());
            const deleted = o.deleted ? 1 : 0;
            const cleanData = o.data ? { ...o.data } : {};
            delete cleanData.photoDataUrl;
            const dataJson = JSON.stringify(cleanData);
            stmts.push(
              env.DB.prepare(
                `INSERT INTO orders (user_id, id, data_json, updated_at, deleted)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(user_id, id) DO UPDATE SET
                   data_json = CASE WHEN excluded.updated_at >= orders.updated_at THEN excluded.data_json ELSE orders.data_json END,
                   deleted = CASE WHEN excluded.updated_at >= orders.updated_at THEN excluded.deleted ELSE orders.deleted END,
                   updated_at = MAX(orders.updated_at, excluded.updated_at)`
              ).bind(user.id, String(o.id), dataJson, updatedAt, deleted)
            );
          }
        }

        // 3. 合并设置（按 updated_at 取最新）
        if (body.settings && body.settings.data) {
          const sUpdatedAt = Number(body.settings.updatedAt || Date.now());
          const sJson = JSON.stringify(body.settings.data);
          stmts.push(
            env.DB.prepare(
              `INSERT INTO user_settings (user_id, data_json, updated_at)
               VALUES (?, ?, ?)
               ON CONFLICT(user_id) DO UPDATE SET
                 data_json = CASE WHEN excluded.updated_at >= user_settings.updated_at THEN excluded.data_json ELSE user_settings.data_json END,
                 updated_at = MAX(user_settings.updated_at, excluded.updated_at)`
            ).bind(user.id, sJson, sUpdatedAt)
          );
        }

        // 分批执行 D1 batch（每批最多 80 条防超限）
        for (let i = 0; i < stmts.length; i += 80) {
          await env.DB.batch(stmts.slice(i, i + 80));
        }

        // 返回该账号云端最新全量数据
        const [cusRows, ordRows, setRow] = await Promise.all([
          env.DB.prepare(
            'SELECT id, name, phone, created_at, last_used_at, updated_at, deleted FROM customers WHERE user_id = ?'
          )
            .bind(user.id)
            .all<{
              id: string;
              name: string;
              phone: string;
              created_at: number;
              last_used_at: number;
              updated_at: number;
              deleted: number;
            }>(),
          env.DB.prepare(
            'SELECT id, data_json, updated_at, deleted FROM orders WHERE user_id = ?'
          )
            .bind(user.id)
            .all<{ id: string; data_json: string; updated_at: number; deleted: number }>(),
          env.DB.prepare('SELECT data_json, updated_at FROM user_settings WHERE user_id = ?')
            .bind(user.id)
            .first<{ data_json: string; updated_at: number }>(),
        ]);

        return json({
          syncedAt: Date.now(),
          customers: (cusRows.results || []).map((r) => ({
            id: r.id,
            name: r.name,
            phone: r.phone,
            createdAt: r.created_at,
            lastUsedAt: r.last_used_at,
            updatedAt: r.updated_at,
            deleted: r.deleted === 1,
          })),
          orders: (ordRows.results || []).map((r) => ({
            id: r.id,
            updatedAt: r.updated_at,
            deleted: r.deleted === 1,
            data: r.deleted === 1 ? undefined : JSON.parse(r.data_json || '{}'),
          })),
          settings: setRow
            ? { updatedAt: setRow.updated_at, data: JSON.parse(setRow.data_json || '{}') }
            : null,
        });
      }

      // ===== 轻量私有使用埋点上报（白名单 + 容量限制，不存客户敏感隐私） =====
      if (path === '/api/telemetry' && request.method === 'POST') {
        const rawText = await request.text();
        if (utf8ByteLength(rawText) > 32768) {
          return json({ error: '请求体过大' }, 413);
        }
        let body: {
          deviceId?: unknown;
          username?: unknown;
          appVersion?: unknown;
          deviceInfo?: unknown;
          events?: unknown;
        };
        try {
          body = JSON.parse(rawText);
        } catch {
          return json({ error: '无效 JSON' }, 400);
        }

        const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim().slice(0, 64) : '';
        if (!deviceId) {
          return json({ error: '缺少 deviceId' }, 400);
        }
        if (!Array.isArray(body.events) || body.events.length === 0 || body.events.length > 30) {
          return json({ error: 'events 数量需在 1~30 之间' }, 400);
        }

        const username = typeof body.username === 'string' ? body.username.trim().slice(0, 32) : '';
        const appVersion = typeof body.appVersion === 'string' ? body.appVersion.trim().slice(0, 16) : '';
        const deviceInfo = typeof body.deviceInfo === 'string' ? body.deviceInfo.trim().slice(0, 64) : '';
        const now = Date.now();

        const stmts: D1PreparedStatement[] = [];
        for (const item of body.events) {
          if (!item || typeof item !== 'object') continue;
          const ev = item as { eventType?: unknown; payload?: unknown; createdAt?: unknown };
          const eventType = typeof ev.eventType === 'string' ? ev.eventType.trim() : '';
          if (!ALLOWED_TELEMETRY_EVENTS.has(eventType)) continue;

          const cleanedPayload = sanitizeTelemetryPayload(eventType, ev.payload);
          const serialized = JSON.stringify(cleanedPayload);
          const payloadJson = utf8ByteLength(serialized) <= 1024 ? serialized : '{}';

          const rawTs = Number(ev.createdAt);
          const createdAt =
            Number.isFinite(rawTs) && rawTs > 1700000000000 && rawTs < now + 86400000
              ? Math.floor(rawTs)
              : now;

          stmts.push(
            env.DB.prepare(
              `INSERT INTO usage_events (device_id, username, app_version, device_info, event_type, payload_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(deviceId, username, appVersion, deviceInfo, eventType, payloadJson, createdAt)
          );
        }

        if (stmts.length > 0) {
          await env.DB.batch(stmts);
        }
        return json({ ok: true, accepted: stmts.length });
      }

      // ===== 管理员专用：拉取脱敏使用分析报表（仅凭 Authorization: Bearer ADMIN_SECRET） =====
      if (path === '/api/admin/telemetry' && request.method === 'GET') {
        const expectedSecret = (env.ADMIN_SECRET || '').trim();
        if (!expectedSecret) {
          return json({ error: '未配置管理密钥' }, 503);
        }
        const auth = request.headers.get('Authorization') || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
        if (!token || !timingSafeEqual(token, expectedSecret)) {
          return json({ error: '未授权访问' }, 401);
        }

        const rawDays = Number(url.searchParams.get('days') || '14');
        const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, Math.floor(rawDays))) : 14;
        const rawLimit = Number(url.searchParams.get('limit') || '500');
        const limit = Number.isFinite(rawLimit) ? Math.min(2000, Math.max(1, Math.floor(rawLimit))) : 500;
        const since = Date.now() - days * 24 * 60 * 60 * 1000;

        const rows = await env.DB.prepare(
          `SELECT id, device_id, username, app_version, device_info, event_type, payload_json, created_at
           FROM usage_events
           WHERE created_at >= ?
           ORDER BY created_at DESC
           LIMIT ?`
        )
          .bind(since, limit)
          .all<{
            id: number;
            device_id: string;
            username: string;
            app_version: string;
            device_info: string;
            event_type: string;
            payload_json: string;
            created_at: number;
          }>();

        const list = (rows.results || []).map((r) => {
          let payload: Record<string, unknown> = {};
          try {
            payload = JSON.parse(r.payload_json || '{}');
          } catch {
            payload = {};
          }
          return {
            id: r.id,
            deviceId: r.device_id,
            username: r.username,
            appVersion: r.app_version,
            deviceInfo: r.device_info,
            eventType: r.event_type,
            payload,
            createdAt: r.created_at,
          };
        });

        const deviceSet = new Set<string>();
        const userSet = new Set<string>();
        let openCount = 0;
        let aiTotal = 0;
        let aiSuccess = 0;
        let aiDurationSum = 0;
        let aiDurationCnt = 0;
        let aiYellowSum = 0;
        let aiRetryCount = 0;

        let sessCount = 0;
        let aiBaselineSessCount = 0;
        let sessDurSum = 0;
        let sessEditedCntSum = 0;
        let sessEditedPrices = 0;
        let sessEditedDeductions = 0;
        let sessNextPhotoCount = 0;
        const editedDiameterFreq: Record<string, number> = {};

        let exportTotal = 0;
        const exportByMode: Record<string, number> = {};
        let errorTotal = 0;
        const errorByCode: Record<string, number> = {};

        for (const ev of list) {
          deviceSet.add(ev.deviceId);
          if (ev.username) userSet.add(ev.username);
          const p = ev.payload;

          if (ev.eventType === 'open_app') {
            openCount += 1;
          } else if (ev.eventType === 'ai_recognize') {
            aiTotal += 1;
            if (p.ok === true) aiSuccess += 1;
            const ms = typeof p.ms === 'number' ? p.ms : typeof p.durationMs === 'number' ? p.durationMs : NaN;
            if (Number.isFinite(ms) && ms >= 0) {
              aiDurationSum += ms;
              aiDurationCnt += 1;
            }
            const suspects =
              typeof p.suspectCount === 'number'
                ? p.suspectCount
                : typeof p.yellowCount === 'number'
                  ? p.yellowCount
                  : NaN;
            if (Number.isFinite(suspects) && suspects >= 0) {
              aiYellowSum += suspects;
            }
            if (p.isRetry === true) aiRetryCount += 1;
          } else if (ev.eventType === 'order_session') {
            sessCount += 1;
            if (typeof p.durationSec === 'number' && Number.isFinite(p.durationSec)) {
              sessDurSum += p.durationSec;
            }
            const hasAiBase = p.hasAiBaseline === true || (p.hasAiBaseline === undefined && p.source === 'photo');
            const editedCnt =
              typeof p.editedCount === 'number'
                ? p.editedCount
                : typeof p.editedDiameterCount === 'number'
                  ? p.editedDiameterCount
                  : NaN;
            if (hasAiBase && Number.isFinite(editedCnt) && editedCnt >= 0) {
              aiBaselineSessCount += 1;
              sessEditedCntSum += editedCnt;
            }
            if (Array.isArray(p.editedDiameters)) {
              for (const d of p.editedDiameters) {
                const key = String(d);
                editedDiameterFreq[key] = (editedDiameterFreq[key] || 0) + 1;
              }
            }
            if (p.priceChanged === true || p.editedPrices === true) sessEditedPrices += 1;
            if (p.deductionChanged === true || p.editedDeductions === true) sessEditedDeductions += 1;
            if (p.action === 'next_photo' || p.exitAction === 'next_photo') sessNextPhotoCount += 1;
          } else if (ev.eventType === 'export_excel') {
            exportTotal += 1;
            const mode = typeof p.mode === 'string' ? p.mode : 'unknown';
            exportByMode[mode] = (exportByMode[mode] || 0) + 1;
          } else if (ev.eventType === 'app_error') {
            errorTotal += 1;
            const code = typeof p.errCode === 'string' ? p.errCode : 'UNKNOWN';
            errorByCode[code] = (errorByCode[code] || 0) + 1;
          }
        }

        const topEditedDiameters = Object.entries(editedDiameterFreq)
          .map(([diameter, count]) => ({ diameter: Number(diameter) || diameter, count }))
          .sort((a, b) => b.count - a.count)
          .slice(0, 10);

        return json({
          ok: true,
          days,
          since,
          truncated: list.length >= limit,
          summary: {
            totalEvents: list.length,
            activeDevices: deviceSet.size,
            activeUsers: Array.from(userSet),
            openCount,
            ai: {
              total: aiTotal,
              success: aiSuccess,
              failed: aiTotal - aiSuccess,
              successRate: aiTotal > 0 ? Math.round((aiSuccess / aiTotal) * 1000) / 10 : null,
              avgDurationMs: aiDurationCnt > 0 ? Math.round(aiDurationSum / aiDurationCnt) : null,
              totalYellowFlags: aiYellowSum,
              retryCount: aiRetryCount,
            },
            sessions: {
              count: sessCount,
              aiBaselineCount: aiBaselineSessCount,
              avgDurationSec: sessCount > 0 ? Math.round(sessDurSum / sessCount) : null,
              avgEditedDiameters:
                aiBaselineSessCount > 0
                  ? Math.round((sessEditedCntSum / aiBaselineSessCount) * 10) / 10
                  : null,
              editedPricesCount: sessEditedPrices,
              editedDeductionsCount: sessEditedDeductions,
              nextPhotoCount: sessNextPhotoCount,
              topEditedDiameters,
            },
            exports: {
              total: exportTotal,
              byMode: exportByMode,
            },
            errors: {
              total: errorTotal,
              byCode: errorByCode,
            },
          },
          events: list,
        });
      }

      return json({ error: 'Not Found' }, 404);
    } catch (err) {
      return json(
        { error: err instanceof Error ? err.message : '服务器内部错误' },
        500
      );
    }
  },
};
