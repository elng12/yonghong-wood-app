import { Capacitor } from '@capacitor/core';
import { Contacts } from '@capacitor-community/contacts';

export interface SimplePhoneContact {
  name: string;
  phone: string;
}

/** 清洗手机号：去掉空格、横杠、括号和 +86 前缀 */
export function cleanPhoneNumber(raw: string): string {
  return raw
    .replace(/[\s\-()（）]/g, '')
    .replace(/^\+?86/, '')
    .trim();
}

/** 唤起手机原生通讯录选择单个联系人（不需要读取整本通讯录权限） */
export async function pickSinglePhoneContact(): Promise<SimplePhoneContact | null> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('导入手机电话簿功能请在安卓手机上使用');
  }
  const result = await Contacts.pickContact({
    projection: {
      name: true,
      phones: true,
    },
  });
  const c = result.contact;
  if (!c) return null;
  const name = (
    c.name?.display ||
    [c.name?.family, c.name?.given].filter(Boolean).join('') ||
    ''
  ).trim();
  const phone = cleanPhoneNumber(c.phones?.[0]?.number || '');
  if (!name && !phone) return null;
  return { name: name || phone, phone };
}

/** 请求权限并读取手机电话簿全部联系人（用于批量选择导入） */
export async function readAllPhoneContacts(): Promise<SimplePhoneContact[]> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('批量导入手机电话簿功能请在安卓手机上使用');
  }
  const perm = await Contacts.checkPermissions();
  if (perm.contacts !== 'granted') {
    const req = await Contacts.requestPermissions();
    if (req.contacts !== 'granted') {
      throw new Error('未获得通讯录权限，请在手机设置中允许「永鸿木业」访问通讯录');
    }
  }

  const res = await Contacts.getContacts({
    projection: {
      name: true,
      phones: true,
    },
  });

  const list: SimplePhoneContact[] = [];
  const seen = new Set<string>();

  for (const c of res.contacts || []) {
    const name = (
      c.name?.display ||
      [c.name?.family, c.name?.given].filter(Boolean).join('') ||
      ''
    ).trim();
    const phones = (c.phones || [])
      .map((p) => cleanPhoneNumber(p.number || ''))
      .filter(Boolean);

    if (!name && phones.length === 0) continue;
    const phone = phones[0] || '';
    const key = `${name}__${phone}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ name: name || phone, phone });
  }

  return list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}
