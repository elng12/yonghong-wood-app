import React, { useEffect, useMemo, useState } from 'react';
import { BookUser, Phone, Search, UserPlus, Users, X, Check } from 'lucide-react';
import type { Customer } from '../types';
import { upsertCustomerByNamePhone } from '../utils/db';
import { pickSinglePhoneContact } from '../utils/contacts';

interface Props {
  open: boolean;
  customers: Customer[];
  initialName?: string;
  initialPhone?: string;
  title?: string;
  onSelect: (customer: Customer) => void;
  onClose: () => void;
}

export const CustomerPickerModal: React.FC<Props> = ({
  open,
  customers,
  initialName = '',
  initialPhone = '',
  title = '选择或填写客户信息',
  onSelect,
  onClose,
}) => {
  const [search, setSearch] = useState('');
  const [newName, setNewName] = useState(initialName);
  const [newPhone, setNewPhone] = useState(initialPhone);
  const [mode, setMode] = useState<'list' | 'new'>(customers.length > 0 ? 'list' : 'new');
  const [saving, setSaving] = useState(false);

  // 每次重新打开弹窗（含连拍「保存并拍下一张」）重置搜索词与新建表单，防止套错上一位客户
  useEffect(() => {
    if (!open) return;
    setSearch('');
    setNewName(initialName);
    setNewPhone(initialPhone);
    setMode(customers.length > 0 ? 'list' : 'new');
  }, [open, initialName, initialPhone, customers.length]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return customers;
    return customers.filter(
      (c) => c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q)
    );
  }, [customers, search]);

  if (!open) return null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      alert('请输入客户姓名');
      return;
    }
    setSaving(true);
    try {
      const saved = await upsertCustomerByNamePhone(newName, newPhone);
      onSelect(saved);
    } finally {
      setSaving(false);
    }
  };

  const handlePickFromPhone = async () => {
    try {
      const picked = await pickSinglePhoneContact();
      if (!picked) return;
      setSaving(true);
      const saved = await upsertCustomerByNamePhone(picked.name, picked.phone);
      onSelect(saved);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!msg.toLowerCase().includes('cancel')) {
        alert(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[88vh] flex flex-col overflow-hidden">
        {/* 标题栏 */}
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-slate-100">
          <h3 className="text-base font-bold text-slate-900">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full text-slate-400 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 一键从手机电话簿选人（不用手动打字） */}
        <div className="px-3 pt-3">
          <button
            type="button"
            disabled={saving}
            onClick={handlePickFromPhone}
            className="w-full py-2.5 bg-blue-50 active:bg-blue-100 border border-blue-200 text-blue-800 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
          >
            <BookUser className="w-4 h-4" />
            从手机电话簿直接选人（免打字）
          </button>
        </div>

        {/* 模式切换 */}
        <div className="grid grid-cols-2 gap-2 p-3 bg-white border-b border-slate-100">
          <button
            type="button"
            onClick={() => setMode('list')}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-sm font-semibold transition ${
              mode === 'list'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            <Users className="w-4 h-4" />
            已有客户 ({customers.length})
          </button>
          <button
            type="button"
            onClick={() => setMode('new')}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-sm font-semibold transition ${
              mode === 'new'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            <UserPlus className="w-4 h-4" />
            手动录入新客户
          </button>
        </div>

        {mode === 'list' ? (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="p-3 border-b border-slate-100">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜姓名或手机号后4位..."
                  className="w-full pl-9 pr-3 py-2.5 bg-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 px-2 py-1 pb-4">
              {filtered.length === 0 ? (
                <div className="py-10 text-center text-slate-400 text-sm">
                  <p>没有找到匹配的客户</p>
                  <button
                    type="button"
                    onClick={() => {
                      setNewName(search);
                      setMode('new');
                    }}
                    className="mt-3 px-4 py-2 bg-emerald-50 text-emerald-700 rounded-lg font-medium"
                  >
                    + 直接新建「{search || '新客户'}」
                  </button>
                </div>
              ) : (
                filtered.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onSelect(c)}
                    className="w-full flex items-center justify-between px-3 py-3.5 hover:bg-emerald-50 active:bg-emerald-100 rounded-xl text-left transition"
                  >
                    <div>
                      <div className="font-bold text-slate-900 text-base">{c.name}</div>
                      <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                        <Phone className="w-3 h-3" />
                        {c.phone || '未填电话'}
                      </div>
                    </div>
                    <span className="px-3 py-1.5 bg-emerald-100 text-emerald-700 text-xs font-semibold rounded-lg">
                      选择
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreate} className="p-4 pb-6 space-y-4">
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                客户姓名 <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                autoFocus
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="例如：张三 / 李四"
                className="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                联系电话（方便下次搜索和防重名）
              </label>
              <input
                type="tel"
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="例如：13800138000"
                className="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-bold rounded-xl text-base flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
            >
              <Check className="w-5 h-5" />
              {saving ? '保存中...' : '保存并填入检码单'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
