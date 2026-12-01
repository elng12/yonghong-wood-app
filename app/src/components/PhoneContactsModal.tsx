import React, { useMemo, useState } from 'react';
import { BookUser, Check, CheckSquare, Loader2, Search, Square, X } from 'lucide-react';
import { readAllPhoneContacts, type SimplePhoneContact } from '../utils/contacts';

interface Props {
  open: boolean;
  onImport: (contacts: SimplePhoneContact[]) => Promise<void>;
  onClose: () => void;
}

export const PhoneContactsModal: React.FC<Props> = ({ open, onImport, onClose }) => {
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState('');
  const [contacts, setContacts] = useState<SimplePhoneContact[]>([]);
  const [search, setSearch] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  React.useEffect(() => {
    if (!open) return;
    setLoading(true);
    setError('');
    setSearch('');
    setSelectedKeys(new Set());
    readAllPhoneContacts()
      .then((list) => setContacts(list))
      .catch((e) => setError(e instanceof Error ? e.message : '读取手机通讯录失败'))
      .finally(() => setLoading(false));
  }, [open]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) => c.name.toLowerCase().includes(q) || c.phone.toLowerCase().includes(q)
    );
  }, [contacts, search]);

  if (!open) return null;

  const keyOf = (c: SimplePhoneContact) => `${c.name}__${c.phone}`;

  const toggle = (c: SimplePhoneContact) => {
    const k = keyOf(c);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const handleConfirm = async () => {
    const chosen = contacts.filter((c) => selectedKeys.has(keyOf(c)));
    if (chosen.length === 0) {
      alert('请先勾选要导入的联系人');
      return;
    }
    setImporting(true);
    try {
      await onImport(chosen);
      onClose();
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center">
      <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-4 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <div className="flex items-center gap-2 font-extrabold text-slate-900">
            <BookUser className="w-5 h-5 text-emerald-600" />
            从手机电话簿导入客户
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-3 border-b border-slate-100">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜通讯录姓名或手机号..."
              className="w-full pl-9 pr-3 py-2.5 bg-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-1 divide-y divide-slate-100">
          {loading ? (
            <div className="py-12 flex flex-col items-center gap-2 text-slate-500 text-sm">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
              正在读取手机电话簿...
            </div>
          ) : error ? (
            <div className="p-6 text-center text-rose-600 text-sm">{error}</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-slate-400 text-sm">没有找到匹配的联系人</div>
          ) : (
            filtered.map((c) => {
              const k = keyOf(c);
              const checked = selectedKeys.has(k);
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => toggle(c)}
                  className={`w-full px-3 py-3 flex items-center justify-between rounded-xl text-left ${
                    checked ? 'bg-emerald-50' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {checked ? (
                      <CheckSquare className="w-5 h-5 text-emerald-600 shrink-0" />
                    ) : (
                      <Square className="w-5 h-5 text-slate-300 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{c.name}</div>
                      <div className="text-xs text-slate-500">{c.phone || '无手机号'}</div>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="p-3 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-slate-100 bg-white">
          <button
            type="button"
            disabled={importing || selectedKeys.size === 0}
            onClick={handleConfirm}
            className="w-full py-3.5 bg-emerald-600 active:bg-emerald-700 text-white font-bold rounded-xl text-sm flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            <Check className="w-5 h-5" />
            {importing ? '导入中...' : `导入选中的 ${selectedKeys.size} 位客户`}
          </button>
        </div>
      </div>
    </div>
  );
};
