import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { AppSettings, CloudSession, Customer, TimberOrder } from '../types';
import {
  hasExportRelevantChanges,
  mergeAppSettingsForSync,
  normalizeAppSettings,
} from './timber';

interface YongHongDB extends DBSchema {
  customers: {
    key: string;
    value: Customer;
    indexes: { 'by-lastUsed': number };
  };
  orders: {
    key: string;
    value: TimberOrder;
    indexes: { 'by-date': string; 'by-customer': string };
  };
  settings: {
    key: string;
    value: unknown;
  };
}

let dbPromise: Promise<IDBPDatabase<YongHongDB>> | null = null;

function getDB() {
  if (!dbPromise) {
    dbPromise = openDB<YongHongDB>('yonghong-timber-db', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('customers')) {
          const store = db.createObjectStore('customers', { keyPath: 'id' });
          store.createIndex('by-lastUsed', 'lastUsedAt');
        }
        if (!db.objectStoreNames.contains('orders')) {
          const store = db.createObjectStore('orders', { keyPath: 'id' });
          store.createIndex('by-date', 'date');
          store.createIndex('by-customer', 'customerId');
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
      },
    });
  }
  return dbPromise;
}

export function generateId(prefix = 'id'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// ===== 客户库 =====
export async function listCustomers(): Promise<Customer[]> {
  const db = await getDB();
  const all = await db.getAll('customers');
  return all
    .filter((c) => !c.deleted)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

export async function listAllCustomersRaw(): Promise<Customer[]> {
  const db = await getDB();
  return db.getAll('customers');
}

export async function saveCustomer(customer: Customer): Promise<Customer> {
  const db = await getDB();
  const next: Customer = {
    ...customer,
    updatedAt: customer.updatedAt || Date.now(),
    deleted: customer.deleted ?? false,
  };
  await db.put('customers', next);
  return next;
}

export async function upsertCustomerByNamePhone(name: string, phone: string): Promise<Customer> {
  const cleanName = name.trim();
  const cleanPhone = phone.trim();
  const all = await listCustomers();
  const existing = all.find(
    (c) =>
      (cleanPhone && c.phone === cleanPhone && c.name === cleanName) ||
      (c.name === cleanName && (!cleanPhone || !c.phone))
  );
  const now = Date.now();
  if (existing) {
    const updated: Customer = {
      ...existing,
      phone: cleanPhone || existing.phone,
      lastUsedAt: now,
      updatedAt: now,
      deleted: false,
    };
    await saveCustomer(updated);
    return updated;
  }
  const created: Customer = {
    id: generateId('cus'),
    name: cleanName,
    phone: cleanPhone,
    createdAt: now,
    lastUsedAt: now,
    updatedAt: now,
    deleted: false,
  };
  await saveCustomer(created);
  return created;
}

/** 批量导入通讯录客户（自动按姓名+手机号去重） */
export async function batchImportCustomers(
  entries: Array<{ name: string; phone: string }>
): Promise<number> {
  const existing = await listCustomers();
  const seen = new Set(
    existing.map((c) => `${c.name.trim()}__${c.phone.trim()}`)
  );
  const now = Date.now();
  const db = await getDB();
  const tx = db.transaction('customers', 'readwrite');
  let added = 0;

  for (const item of entries) {
    const name = item.name.trim();
    const phone = item.phone.trim();
    if (!name) continue;
    const key = `${name}__${phone}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const created: Customer = {
      id: generateId('cus'),
      name,
      phone,
      createdAt: now,
      lastUsedAt: now,
      updatedAt: now,
      deleted: false,
    };
    await tx.store.put(created);
    added++;
  }
  await tx.done;
  return added;
}

/** 修改客户姓名和电话，并自动同步更新该客户名下全部历史单据（支持合并同组重复客户 ID） */
export async function updateCustomerAndOrders(
  oldCustomer: { id?: string; ids?: string[]; name: string; phone: string },
  newName: string,
  newPhone: string
): Promise<Customer> {
  const cleanName = newName.trim();
  const cleanPhone = newPhone.trim();
  const now = Date.now();
  const db = await getDB();

  const idSet = new Set<string>(oldCustomer.ids || []);
  if (oldCustomer.id) idSet.add(oldCustomer.id);
  const primaryId = oldCustomer.id || Array.from(idSet)[0];

  // 1. 更新或补建主客户记录，并将同组其余重复客户 ID 合并清理
  let savedCustomer: Customer;
  const existing = primaryId ? await db.get('customers', primaryId) : undefined;
  if (existing && !existing.deleted) {
    savedCustomer = {
      ...existing,
      name: cleanName,
      phone: cleanPhone,
      updatedAt: now,
      lastUsedAt: now,
    };
  } else {
    savedCustomer = {
      id: primaryId || generateId('cus'),
      name: cleanName,
      phone: cleanPhone,
      createdAt: now,
      lastUsedAt: now,
      updatedAt: now,
      deleted: false,
    };
  }

  const cusTx = db.transaction('customers', 'readwrite');
  await cusTx.store.put(savedCustomer);
  for (const dupId of idSet) {
    if (dupId === savedCustomer.id) continue;
    const dup = await cusTx.store.get(dupId);
    if (dup && !dup.deleted) {
      await cusTx.store.put({ ...dup, deleted: true, updatedAt: now });
    }
  }
  await cusTx.done;

  // 2. 在同一读写事务内读取并更新该客户组名下所有历史单据，防止并发同步写入间隙覆盖报账状态
  const tx = db.transaction('orders', 'readwrite');
  const allOrders = await tx.store.getAll();
  for (const ord of allOrders) {
    if (ord.deleted) continue;
    const matchedById = Boolean(ord.customerId && idSet.has(ord.customerId));
    const matchedByNamePhone =
      !ord.customerId &&
      ord.customerName === oldCustomer.name &&
      (ord.customerPhone || '') === (oldCustomer.phone || '');
    if (matchedById || matchedByNamePhone) {
      const nameOrPhoneChanged =
        ord.customerName !== cleanName || (ord.customerPhone || '') !== cleanPhone;
      await tx.store.put({
        ...ord,
        customerId: savedCustomer.id,
        customerName: cleanName,
        customerPhone: cleanPhone,
        exportedDirty: ord.exportedAt && nameOrPhoneChanged ? true : ord.exportedDirty,
        updatedAt: now,
      });
    }
  }
  await tx.done;

  return savedCustomer;
}

export async function touchCustomer(id: string): Promise<void> {
  const db = await getDB();
  const c = await db.get('customers', id);
  if (c && !c.deleted) {
    // 仅更新最近使用时间，绝不改 updatedAt，避免覆盖其他设备新修改的客户姓名/电话
    c.lastUsedAt = Date.now();
    await db.put('customers', c);
  }
}

export async function deleteCustomer(id: string): Promise<void> {
  const db = await getDB();
  const c = await db.get('customers', id);
  if (c) {
    await db.put('customers', {
      ...c,
      deleted: true,
      updatedAt: Date.now(),
    });
  }
}

/** 彻底删除客户（可选连同其名下所有历史检码单一起逻辑删除并同步云端；支持同组多重复 ID 一次删净） */
export async function deleteCustomerAndOrders(
  target: { id?: string; ids?: string[]; name: string; phone: string },
  includeOrders: boolean
): Promise<void> {
  const db = await getDB();
  const now = Date.now();

  const idSet = new Set<string>(target.ids || []);
  if (target.id) idSet.add(target.id);
  const hasIds = idSet.size > 0;

  // 1. 删除客户库中匹配记录（有 ID 集合时严格按 ID 集合，避免误删不同号码的同名客户）
  const allCus = await db.getAll('customers');
  const cusTx = db.transaction('customers', 'readwrite');
  for (const c of allCus) {
    if (c.deleted) continue;
    const matched = hasIds
      ? idSet.has(c.id)
      : c.name === target.name && (c.phone || '') === (target.phone || '');
    if (matched) {
      await cusTx.store.put({ ...c, deleted: true, updatedAt: now });
    }
  }
  await cusTx.done;

  // 2. 如确认一并删单，则严格按 ID 集合匹配（仅对无 ID 的旧单按姓名+电话兜底）
  if (includeOrders) {
    const allOrd = await db.getAll('orders');
    const ordTx = db.transaction('orders', 'readwrite');
    for (const o of allOrd) {
      if (o.deleted) continue;
      const matched = hasIds
        ? (Boolean(o.customerId) && idSet.has(o.customerId)) ||
          (!o.customerId && o.customerName === target.name && (o.customerPhone || '') === (target.phone || ''))
        : !o.customerId && o.customerName === target.name && (o.customerPhone || '') === (target.phone || '');
      if (matched) {
        await ordTx.store.put({ ...o, deleted: true, updatedAt: now });
      }
    }
    await ordTx.done;
  }
}

// ===== 检码单记录 =====
export async function listOrders(): Promise<TimberOrder[]> {
  const db = await getDB();
  const all = await db.getAll('orders');
  return all
    .filter((o) => !o.deleted)
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return b.updatedAt - a.updatedAt;
    });
}

export async function listAllOrdersRaw(): Promise<TimberOrder[]> {
  const db = await getDB();
  return db.getAll('orders');
}

export async function getOrder(id: string): Promise<TimberOrder | undefined> {
  const db = await getDB();
  const o = await db.get('orders', id);
  return o && !o.deleted ? o : undefined;
}

export async function saveOrder(order: TimberOrder): Promise<TimberOrder> {
  const db = await getDB();
  const tx = db.transaction('orders', 'readwrite');
  const existing = await tx.store.get(order.id);
  if (existing?.deleted) {
    tx.abort();
    throw new Error('该单据已在其他设备删除，无法保存覆盖');
  }
  const exportContentChanged = existing ? hasExportRelevantChanges(existing, order) : false;
  const nextExportedAt = existing ? existing.exportedAt : order.exportedAt;
  const nextExportedDirty = existing
    ? existing.exportedAt
      ? exportContentChanged
        ? true
        : Boolean(existing.exportedDirty)
      : undefined
    : order.exportedDirty;
  const next: TimberOrder = {
    ...order,
    // 只要数据库里已存在该单据，就严格沿用数据库最新报账与导出状态，防止旧快照覆盖已报账/已导出标记
    reportedMonth: existing ? existing.reportedMonth : order.reportedMonth,
    exportedAt: nextExportedAt,
    exportedDirty: nextExportedDirty,
    deleted: false,
    updatedAt: order.updatedAt || Date.now(),
  };
  await tx.store.put(next);
  await tx.done;

  if (next.customerId) {
    await touchCustomer(next.customerId);
  }
  return next;
}

export async function deleteOrder(id: string): Promise<void> {
  const db = await getDB();
  const o = await db.get('orders', id);
  if (o) {
    const cleaned = { ...o };
    delete cleaned.photoDataUrl;
    await db.put('orders', {
      ...cleaned,
      deleted: true,
      updatedAt: Date.now(),
    });
  }
}

export async function markOrdersReported(
  orderIds: string[],
  monthLabel: string | undefined
): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('orders', 'readwrite');
  const now = Date.now();
  for (const id of orderIds) {
    const o = await tx.store.get(id);
    if (o && !o.deleted) {
      o.reportedMonth = monthLabel;
      o.updatedAt = now;
      await tx.store.put(o);
    }
  }
  await tx.done;
}

/**
 * 将本次成功导出的单据自动标记为「已导出」（清除待重导标记），同步递增 updatedAt 以便云端同步。
 * 若传入导出前版本快照且发现导出期间单据已被他机/并发改写，则跳过改标并记入 driftedIds，避免误标新数据。
 */
export async function markOrdersExported(
  orderIds: string[],
  expectedVersions?: Record<string, number>
): Promise<{ updatedVersions: Record<string, number>; driftedIds: string[] }> {
  const uniqueIds = Array.from(new Set(orderIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { updatedVersions: {}, driftedIds: [] };
  }
  const db = await getDB();
  const tx = db.transaction('orders', 'readwrite');
  const now = Date.now();
  const updatedVersions: Record<string, number> = {};
  const driftedIds: string[] = [];
  for (const id of uniqueIds) {
    const o = await tx.store.get(id);
    if (o && !o.deleted) {
      const drifted =
        expectedVersions !== undefined &&
        expectedVersions[id] !== undefined &&
        o.updatedAt !== expectedVersions[id];
      if (drifted) {
        driftedIds.push(id);
        continue;
      }
      o.exportedAt = now;
      o.exportedDirty = false;
      o.updatedAt = now;
      await tx.store.put(o);
      updatedVersions[id] = now;
    }
  }
  await tx.done;
  return { updatedVersions, driftedIds };
}

// ===== 设置 =====
export async function loadSettings(): Promise<AppSettings> {
  const db = await getDB();
  const saved = (await db.get('settings', 'main')) as Partial<AppSettings> | undefined;
  return normalizeAppSettings(saved);
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  const db = await getDB();
  await db.put(
    'settings',
    {
      ...settings,
      updatedAt: Date.now(),
    },
    'main'
  );
}

// ===== 云端账号会话 =====
export async function loadCloudSession(): Promise<CloudSession | null> {
  const db = await getDB();
  const s = (await db.get('settings', 'cloud_session')) as CloudSession | undefined;
  return s && s.token ? s : null;
}

export async function saveCloudSession(session: CloudSession): Promise<void> {
  const db = await getDB();
  await db.put('settings', session, 'cloud_session');
}

export async function clearCloudSession(): Promise<void> {
  const db = await getDB();
  await db.delete('settings', 'cloud_session');
}

export async function getLocalOwnerUserId(): Promise<string | null> {
  const db = await getDB();
  const v = await db.get('settings', 'owner_user_id');
  return typeof v === 'string' && v ? v : null;
}

export async function setLocalOwnerUserId(userId: string): Promise<void> {
  const db = await getDB();
  await db.put('settings', userId, 'owner_user_id');
}

/** 切换不同账号时清空上一个账号的本地缓存，防止 A/B 账号串数据 */
export async function clearLocalUserData(): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(['customers', 'orders', 'settings'], 'readwrite');
  await tx.objectStore('customers').clear();
  await tx.objectStore('orders').clear();
  await tx.objectStore('settings').delete('main');
  await tx.done;
}

// ===== 将云端返回的最新全量数据无损合并回本地 IndexedDB（保留本地照片） =====
export async function applyCloudSyncData(payload: {
  customers: Customer[];
  orders: Array<{ id: string; updatedAt: number; deleted?: boolean; data?: TimberOrder }>;
  settings: { updatedAt: number; data: Partial<AppSettings> } | null;
}): Promise<void> {
  const db = await getDB();

  // 1. 合并客户
  const cusTx = db.transaction('customers', 'readwrite');
  for (const rc of payload.customers) {
    const local = await cusTx.store.get(rc.id);
    const localUpdated = local?.updatedAt || local?.lastUsedAt || 0;
    const remoteUpdated = rc.updatedAt || rc.lastUsedAt || 0;
    if (!local || remoteUpdated >= localUpdated) {
      await cusTx.store.put({
        ...rc,
        updatedAt: remoteUpdated,
        deleted: Boolean(rc.deleted),
      });
    }
  }
  await cusTx.done;

  // 2. 合并单据（保留本地已有的 photoDataUrl）
  const ordTx = db.transaction('orders', 'readwrite');
  for (const ro of payload.orders) {
    const local = await ordTx.store.get(ro.id);
    const localUpdated = local?.updatedAt || 0;
    if (ro.deleted) {
      if (local && ro.updatedAt >= localUpdated) {
        await ordTx.store.put({
          ...local,
          deleted: true,
          updatedAt: ro.updatedAt,
        });
      }
      continue;
    }
    if (ro.data && (!local || ro.updatedAt >= localUpdated)) {
      await ordTx.store.put({
        ...ro.data,
        id: ro.id,
        updatedAt: ro.updatedAt,
        deleted: false,
        photoDataUrl: local?.photoDataUrl,
      });
    }
  }
  await ordTx.done;

  // 3. 合并设置（同一读写事务内原子执行：主配置按 updatedAt 取新，各平台非空 aiApiKeys 与 custom 配置双侧无损合并）
  if (payload.settings && payload.settings.data) {
    const setTx = db.transaction('settings', 'readwrite');
    const localSet = (await setTx.store.get('main')) as Partial<AppSettings> | undefined;
    const localUpdated = localSet?.updatedAt || 0;
    const { merged, changed } = mergeAppSettingsForSync(
      localSet,
      payload.settings.data,
      localUpdated,
      payload.settings.updatedAt
    );
    if (changed) {
      await setTx.store.put(merged, 'main');
    }
    await setTx.done;
  }
}
