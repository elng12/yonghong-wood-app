import React, { useEffect, useMemo, useState } from 'react';
import {
  BookUser,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  MinusSquare,
  Phone,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  UserPen,
  X,
} from 'lucide-react';
import type { Customer, TimberOrder } from '../types';
import {
  calculateOrder,
  formatMoney,
  formatVolume,
  getCurrentMonthStr,
  getOrderExportStatus,
  pickOrdersForTarget,
  summarizeCustomerExportStatus,
} from '../utils/timber';
import {
  buildCustomerExcelFilename,
  exportCustomerOrders,
  prepareMultiCustomerExcels,
  shareCachedExcelFile,
  type CustomerExportGroupInput,
  type PreparedCustomerExcel,
} from '../utils/excel';
import { listOrders } from '../utils/db';
import { trackEvent } from '../utils/telemetry';
import { PhoneContactsModal } from './PhoneContactsModal';
import type { SimplePhoneContact } from '../utils/contacts';

interface Props {
  customers: Customer[];
  orders: TimberOrder[];
  accountingTrigger?: number;
  onConsumeAccountingTrigger?: () => void;
  onModalStateChange?: (open: boolean) => void;
  onEditOrder: (order: TimberOrder) => void;
  onDeleteOrder: (id: string) => Promise<void>;
  onMarkReported: (orderIds: string[], monthLabel: string | undefined) => Promise<void>;
  onMarkExported: (
    orderIds: string[],
    expectedVersions?: Record<string, number>
  ) => Promise<{ updatedVersions: Record<string, number>; driftedIds: string[] }>;
  onUpdateCustomer: (
    oldCustomer: { id?: string; ids?: string[]; name: string; phone: string },
    newName: string,
    newPhone: string
  ) => Promise<void>;
  onDeleteCustomer: (
    target: { id?: string; ids?: string[]; name: string; phone: string },
    includeOrders: boolean
  ) => Promise<void>;
  onImportPhoneContacts: (contacts: SimplePhoneContact[]) => Promise<void>;
}

interface CustomerGroup {
  key: string;
  customerId?: string;
  customerIds: string[];
  name: string;
  phone: string;
  orders: TimberOrder[];
  totalVol: number;
  totalAmt: number;
  lastActiveAt: number;
}

interface AccountingCustomerGroup {
  key: string;
  name: string;
  phone: string;
  orders: TimberOrder[];
  unreportedOrders: TimberOrder[];
  totalVol: number;
  totalAmt: number;
  lastActiveAt: number;
}

function renderOrderExportBadge(ord: TimberOrder) {
  const status = getOrderExportStatus(ord);
  if (status === 'exported') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-semibold shrink-0">
        已导出
      </span>
    );
  }
  if (status === 'modified') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded text-[10px] font-semibold shrink-0">
        已改未重导
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 bg-orange-50 text-orange-700 border border-orange-200 rounded text-[10px] font-semibold shrink-0">
      未导出
    </span>
  );
}

export const HistoryTab: React.FC<Props> = ({
  customers,
  orders,
  accountingTrigger = 0,
  onConsumeAccountingTrigger,
  onModalStateChange,
  onEditOrder,
  onDeleteOrder,
  onMarkReported,
  onMarkExported,
  onUpdateCustomer,
  onDeleteCustomer,
  onImportPhoneContacts,
}) => {
  const [search, setSearch] = useState('');
  const [viewMode, setViewMode] = useState<'customer' | 'order'>('customer');
  const [exportFilter, setExportFilter] = useState<'all' | 'pending'>('all');
  const [expandedCustomer, setExpandedCustomer] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);

  // 凑单报账状态（切到右侧「凑单报账」直接按客户分组展示，支持整户全选或展开逐单勾选）
  const [targetYuan, setTargetYuan] = useState<string>('500000');
  const [monthLabel, setMonthLabel] = useState<string>(getCurrentMonthStr());
  const [reportFilter, setReportFilter] = useState<'unreported' | 'reported' | 'all'>('unreported');
  const [expandedAccountingKeys, setExpandedAccountingKeys] = useState<Set<string>>(new Set());
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [packingZip, setPackingZip] = useState(false);

  // 客户汇总「导出表」选单弹窗（只存客户 key，实时派生最新单据，防后台云同步导致旧快照金额/已删单残留）
  const [exportPickGroupKey, setExportPickGroupKey] = useState<string | null>(null);
  const [exportPickIds, setExportPickIds] = useState<Set<string>>(new Set());

  // 按客户汇总「多选导出」状态（支持整户勾选 + 直接展开勾选名下具体表格，实时算总金额后一键导出）
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [multiSelectedOrderIds, setMultiSelectedOrderIds] = useState<Set<string>>(new Set());
  const [expandedMultiCustomerKeys, setExpandedMultiCustomerKeys] = useState<Set<string>>(
    new Set()
  );

  // 多户独立表格导出完成弹窗（凑单报账与客户汇总多选共用；区分来源避免客户汇总误问报账）
  const [batchExportModal, setBatchExportModal] = useState<{
    source: 'accounting' | 'customer';
    month: string;
    items: PreparedCustomerExcel[];
    allOrderIds: string[];
    orderVersions: Record<string, number>;
    savedToPublicFolder: boolean;
    publicFolderLabel: string;
  } | null>(null);
  const [sharingKey, setSharingKey] = useState<string | null>(null);
  const [markingBatch, setMarkingBatch] = useState(false);

  // 编辑客户姓名/电话弹窗状态
  const [editingCus, setEditingCus] = useState<{
    id?: string;
    ids?: string[];
    name: string;
    phone: string;
  } | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [savingCus, setSavingCus] = useState(false);

  const exitMultiSelectMode = () => {
    setMultiSelectMode(false);
    setMultiSelectedOrderIds(new Set());
    setExpandedMultiCustomerKeys(new Set());
  };

  // 通知 App.tsx 当前是否有弹出层、多选态或导出进行中，避免安卓侧滑返回穿透或导出中途并发互删
  const hasAnyModal = Boolean(
    packingZip ||
      batchExportModal ||
      exportPickGroupKey ||
      editingCus ||
      importModalOpen ||
      (viewMode === 'customer' && multiSelectMode)
  );
  useEffect(() => {
    onModalStateChange?.(hasAnyModal);
    return () => {
      onModalStateChange?.(false);
    };
  }, [hasAnyModal, onModalStateChange]);

  useEffect(() => {
    const onNativeBack = () => {
      // 正在批量清空/写入公共目录期间严格锁定返回，防止并发互删
      if (packingZip) return;
      if (batchExportModal) {
        if (sharingKey || markingBatch) return;
        if (batchExportModal.source === 'accounting') {
          const sentCount = batchExportModal.items.filter((x) => x.shared).length;
          if (sentCount > 0) {
            const ok = confirm(
              `已有 ${sentCount}/${batchExportModal.items.length} 户打开了分享，但还没标记已报账。\n点「取消」留在清单继续发送或标记，点「确定」暂时关闭清单。`
            );
            if (!ok) return;
          }
        }
        setBatchExportModal(null);
        return;
      }
      if (exportPickGroupKey) {
        setExportPickGroupKey(null);
        return;
      }
      if (editingCus) {
        setEditingCus(null);
        return;
      }
      if (importModalOpen) {
        setImportModalOpen(false);
        return;
      }
      if (viewMode === 'customer' && multiSelectMode) {
        exitMultiSelectMode();
      }
    };
    window.addEventListener('yonghong:history-back', onNativeBack);
    return () => window.removeEventListener('yonghong:history-back', onNativeBack);
  }, [
    packingZip,
    batchExportModal,
    sharingKey,
    markingBatch,
    exportPickGroupKey,
    editingCus,
    importModalOpen,
    viewMode,
    multiSelectMode,
  ]);

  // 从首页点「去凑单发会计 →」进来时，直接切到右侧「凑单报账」视图并退出客户多选态
  useEffect(() => {
    if (accountingTrigger > 0) {
      exitMultiSelectMode();
      setViewMode('order');
      setReportFilter('unreported');
      onConsumeAccountingTrigger?.();
    }
  }, [accountingTrigger, onConsumeAccountingTrigger]);

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter(
      (o) =>
        o.customerName.toLowerCase().includes(q) ||
        (o.customerPhone || '').toLowerCase().includes(q) ||
        o.date.includes(q)
    );
  }, [orders, search]);

  const unreportedOrders = useMemo(
    () => orders.filter((o) => !o.reportedMonth),
    [orders]
  );

  const filteredUnreportedCount = useMemo(
    () => filteredOrders.filter((o) => !o.reportedMonth).length,
    [filteredOrders]
  );

  const filteredReportedCount = useMemo(
    () => filteredOrders.filter((o) => Boolean(o.reportedMonth)).length,
    [filteredOrders]
  );

  const accountingVisibleOrders = useMemo(() => {
    if (reportFilter === 'unreported') {
      return filteredOrders.filter((o) => !o.reportedMonth);
    }
    if (reportFilter === 'reported') {
      return filteredOrders.filter((o) => Boolean(o.reportedMonth));
    }
    return filteredOrders;
  }, [filteredOrders, reportFilter]);

  /** 凑单报账页按客户分组，点击客户即可展开抽单勾选，也支持整户一键全选 */
  const accountingGroups = useMemo(() => {
    const map = new Map<string, AccountingCustomerGroup>();
    for (const o of accountingVisibleOrders) {
      const key = `${o.customerName}__${o.customerPhone || ''}`;
      const calc = calculateOrder(o);
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          name: o.customerName,
          phone: o.customerPhone || '',
          orders: [],
          unreportedOrders: [],
          totalVol: 0,
          totalAmt: 0,
          lastActiveAt: o.updatedAt || o.createdAt || 0,
        };
        map.set(key, g);
      }
      g.orders.push(o);
      if (!o.reportedMonth) g.unreportedOrders.push(o);
      g.totalVol += calc.totalVolume;
      g.totalAmt += calc.finalAmount;
      g.lastActiveAt = Math.max(g.lastActiveAt, o.updatedAt || o.createdAt || 0);
    }
    return Array.from(map.values()).sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  }, [accountingVisibleOrders]);

  const selectedOrders = useMemo(
    () => orders.filter((o) => !o.reportedMonth && selectedIds.has(o.id)),
    [orders, selectedIds]
  );

  const accountingSummary = useMemo(() => {
    let totalAmt = 0;
    let totalVol = 0;
    const cusSet = new Set<string>();
    for (const o of selectedOrders) {
      const c = calculateOrder(o);
      totalAmt += c.finalAmount;
      totalVol += c.totalVolume;
      cusSet.add(`${o.customerName}__${o.customerPhone || ''}`);
    }
    const target = Number(targetYuan) || 0;
    const diff = totalAmt - target;
    const pct = target > 0 ? Math.min(100, (totalAmt / target) * 100) : 0;
    return {
      totalAmt,
      totalVol,
      customerCount: cusSet.size,
      diff,
      pct,
    };
  }, [selectedOrders, targetYuan]);

  const handleAutoPick = () => {
    const target = Number(targetYuan) || 0;
    if (target <= 0) {
      alert('请输入目标金额（例如 500000）');
      return;
    }
    if (unreportedOrders.length === 0) {
      alert('当前没有可用于凑单的未报账单据');
      return;
    }
    const ids = pickOrdersForTarget(unreportedOrders, target);
    const idSet = new Set(ids);
    setSelectedIds(idSet);
    if (reportFilter === 'reported') {
      setReportFilter('unreported');
    }
    // 自动展开被凑中的客户卡片，一眼看清抽了哪些客户的哪几张单子
    const hitKeys = new Set<string>();
    for (const o of unreportedOrders) {
      if (idSet.has(o.id)) {
        hitKeys.add(`${o.customerName}__${o.customerPhone || ''}`);
      }
    }
    setExpandedAccountingKeys(hitKeys);
  };

  const toggleExpandAccountingGroup = (key: string) => {
    setExpandedAccountingKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectCustomerGroup = (g: AccountingCustomerGroup) => {
    if (g.unreportedOrders.length === 0) {
      alert(`「${g.name}」名下当前全是已报账单据，如需重新报账请展开后点「撤回已报」`);
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allChecked = g.unreportedOrders.every((o) => next.has(o.id));
      for (const o of g.unreportedOrders) {
        if (allChecked) next.delete(o.id);
        else next.add(o.id);
      }
      return next;
    });
  };

  const toggleSelectOrder = (ord: TimberOrder) => {
    if (ord.reportedMonth) {
      alert(`该单据已标记「已报 ${ord.reportedMonth}」，如需重新报账请先点右侧「撤回已报」`);
      return;
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(ord.id)) next.delete(ord.id);
      else next.add(ord.id);
      return next;
    });
  };

  const handleExportAccountingExcel = async () => {
    if (packingZip) return;
    if (selectedOrders.length === 0) {
      alert('请先点击「智能凑单」或手动勾选未报账单据');
      return;
    }
    const snapshotOrderIds = selectedOrders.map((o) => o.id);
    const snapshotVersions: Record<string, number> = {};
    for (const o of selectedOrders) {
      snapshotVersions[o.id] = o.updatedAt;
    }

    // 复用按客户准确归组结果，避免拍平重分把同一户拆成多个表
    const groupMap = new Map<string, CustomerExportGroupInput>();
    for (const o of selectedOrders) {
      const key = o.customerId ? `id__${o.customerId}` : `${o.customerName}__${o.customerPhone || ''}`;
      let grp = groupMap.get(key);
      if (!grp) {
        grp = { key, customerName: o.customerName || '未命名客户', orders: [] };
        groupMap.set(key, grp);
      }
      grp.orders.push(o);
    }

    setPackingZip(true);
    try {
      const month = monthLabel || getCurrentMonthStr();
      const { items, canceledSingle, savedToPublicFolder, publicFolderLabel } =
        await prepareMultiCustomerExcels(Array.from(groupMap.values()));

      // 只有 1 户：一步直接调起分享，返回后自动标记已导出并从本地库核对版本防他机并发改单
      if (items.length === 1) {
        if (canceledSingle) return;
        const single = items[0];
        let effectiveVersions = { ...snapshotVersions };
        try {
          const markRes = await onMarkExported(single.orderIds, snapshotVersions);
          effectiveVersions = { ...effectiveVersions, ...markRes.updatedVersions };
        } catch {
          // 导出标记异常不影响正常报账确认
        }
        trackEvent('export_excel', {
          mode: 'accounting_single',
          customerCount: 1,
          orderCount: single.orderCount,
        });
        const latestList = await listOrders();
        const latestById = new Map(latestList.map((o) => [o.id, o]));
        const singleDrift = single.orderIds.some((id) => {
          const cur = latestById.get(id);
          return !cur || cur.updatedAt !== effectiveVersions[id] || Boolean(cur.reportedMonth);
        });
        const driftPrefix = singleDrift
          ? '⚠️ 提醒：分享期间该客户有单据发生了修改或同步变动，建议核对后再决定是否标记。\n\n'
          : '';
        const shouldMark = confirm(
          single.shared
            ? `${driftPrefix}「${single.filename}」已打开分享。\n\n确认已发给会计，并将这 ${single.orderCount} 张单据标记为「${month} 已报账」吗？\n（如刚才未发送，点「取消」即可保留未报账状态）`
            : `${driftPrefix}表格已下载：${single.savedPath}\n\n是否将这 ${single.orderCount} 张单据标记为「${month} 已报账」？`
        );
        if (shouldMark) {
          await onMarkReported(single.orderIds, month);
          setSelectedIds(new Set());
        }
        return;
      }

      // 多户：已存入手机公共目录「最新导出」或网页已下载时，自动给全部单据打「已导出」标记并刷新版本快照防误报漂移
      let effectiveVersions = { ...snapshotVersions };
      if (savedToPublicFolder || !items[0]?.cacheUri) {
        try {
          const markRes = await onMarkExported(snapshotOrderIds, snapshotVersions);
          effectiveVersions = { ...effectiveVersions, ...markRes.updatedVersions };
        } catch {
          // 导出标记异常不影响弹窗展示
        }
      }
      trackEvent('export_excel', {
        mode: 'accounting_multi',
        customerCount: items.length,
        orderCount: snapshotOrderIds.length,
      });
      setBatchExportModal({
        source: 'accounting',
        month,
        items,
        allOrderIds: snapshotOrderIds,
        orderVersions: effectiveVersions,
        savedToPublicFolder,
        publicFolderLabel,
      });
    } catch (e) {
      alert(`导出表格失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPackingZip(false);
    }
  };

  const handleShareBatchItem = async (item: PreparedCustomerExcel) => {
    if (sharingKey || markingBatch) return;
    if (!item.cacheUri) {
      alert(`表格已保存到本地：${item.savedPath}`);
      return;
    }
    setSharingKey(item.key);
    try {
      const res = await shareCachedExcelFile(item.cacheUri, item.filename);
      if (res.shared) {
        let updatedVersions: Record<string, number> = {};
        if (batchExportModal && !batchExportModal.savedToPublicFolder) {
          try {
            const markRes = await onMarkExported(
              item.orderIds,
              batchExportModal.orderVersions
            );
            updatedVersions = markRes.updatedVersions;
          } catch {
            // 标记异常不影响分享态更新
          }
        }
        setBatchExportModal((prev) =>
          prev
            ? {
                ...prev,
                orderVersions: { ...prev.orderVersions, ...updatedVersions },
                items: prev.items.map((x) =>
                  x.key === item.key ? { ...x, shared: true } : x
                ),
              }
            : prev
        );
      }
    } catch (e) {
      alert(`打开分享失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSharingKey(null);
    }
  };

  const handleConfirmMarkBatchReported = async () => {
    if (!batchExportModal || batchExportModal.source !== 'accounting' || sharingKey || markingBatch) {
      return;
    }
    const { month, items, allOrderIds, orderVersions, savedToPublicFolder } = batchExportModal;
    // 从本地数据库读取最新单据核对版本，防止导出后后台云同步修改导致错标新版单据
    const latestList = await listOrders();
    const currentById = new Map(latestList.map((o) => [o.id, o]));
    let changedCount = 0;
    for (const id of allOrderIds) {
      const cur = currentById.get(id);
      if (!cur || cur.updatedAt !== orderVersions[id] || Boolean(cur.reportedMonth)) {
        changedCount += 1;
      }
    }
    const openedCount = items.filter((x) => x.shared).length;
    const driftWarn =
      changedCount > 0
        ? `⚠️ 提醒：导出后有 ${changedCount} 张单据发生了修改或同步变动，建议核对后再决定是否标记。\n\n`
        : '';
    // 已成功存进手机「最新导出」供去微信一次多选发送时，不再弹出误导性的“还有 N 户未点发给微信”警告
    const tip =
      !savedToPublicFolder && items[0]?.cacheUri && openedCount < items.length
        ? `${driftWarn}当前还有 ${items.length - openedCount} 户未点「发给微信」。\n确认这 ${items.length} 个客户表格都已经发给会计，并将全部 ${allOrderIds.length} 张单据标记为「${month} 已报账」吗？`
        : `${driftWarn}确认这 ${items.length} 个客户表格均已发给会计，并将全部 ${allOrderIds.length} 张单据标记为「${month} 已报账」吗？`;
    if (!confirm(tip)) return;
    setMarkingBatch(true);
    try {
      await onMarkReported(allOrderIds, month);
      setSelectedIds(new Set());
      setBatchExportModal(null);
    } catch (e) {
      alert(`标记已报账失败，请重试：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setMarkingBatch(false);
    }
  };

  /** 合并完整客户库 customers + 历史单据 orders（未带搜索过滤，供多选导出防搜完丢勾） */
  const allCustomerGroups = useMemo(() => {
    const map = new Map<string, CustomerGroup>();

    // 1. 先放入客户库中的所有客户（即使暂时 0 单也显示，并将同名同电话的重复 ID 收入 customerIds）
    for (const c of customers) {
      const key = `${c.name}__${c.phone || ''}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          key,
          customerId: c.id,
          customerIds: [c.id],
          name: c.name,
          phone: c.phone || '',
          orders: [],
          totalVol: 0,
          totalAmt: 0,
          lastActiveAt: c.lastUsedAt || c.createdAt || 0,
        });
      } else {
        if (!existing.customerIds.includes(c.id)) {
          existing.customerIds.push(c.id);
        }
        existing.lastActiveAt = Math.max(existing.lastActiveAt, c.lastUsedAt || c.createdAt || 0);
      }
    }

    // 2. 合并全部历史单据
    for (const o of orders) {
      const calc = calculateOrder(o);
      // 优先按 customerIds 匹配客户库，其次按姓名+电话匹配
      let matchedGroup: CustomerGroup | undefined;
      if (o.customerId) {
        for (const g of map.values()) {
          if (g.customerIds.includes(o.customerId)) {
            matchedGroup = g;
            break;
          }
        }
      }
      const fallbackKey = `${o.customerName}__${o.customerPhone || ''}`;
      if (!matchedGroup) {
        matchedGroup = map.get(fallbackKey);
      }
      if (!matchedGroup) {
        matchedGroup = {
          key: fallbackKey,
          customerId: o.customerId || undefined,
          customerIds: o.customerId ? [o.customerId] : [],
          name: o.customerName,
          phone: o.customerPhone || '',
          orders: [],
          totalVol: 0,
          totalAmt: 0,
          lastActiveAt: o.updatedAt || o.createdAt || 0,
        };
        map.set(fallbackKey, matchedGroup);
      } else if (o.customerId && !matchedGroup.customerIds.includes(o.customerId)) {
        matchedGroup.customerIds.push(o.customerId);
        if (!matchedGroup.customerId) matchedGroup.customerId = o.customerId;
      }
      matchedGroup.orders.push(o);
      matchedGroup.totalVol += calc.totalVolume;
      matchedGroup.totalAmt += calc.finalAmount;
      matchedGroup.lastActiveAt = Math.max(matchedGroup.lastActiveAt, o.updatedAt || 0);
    }

    return Array.from(map.values()).sort((a, b) => b.lastActiveAt - a.lastActiveAt);
  }, [customers, orders]);

  /** 存在未导出或已改未重导单据的客户数量 */
  const pendingExportCustomerCount = useMemo(
    () =>
      allCustomerGroups.filter((g) => summarizeCustomerExportStatus(g.orders).pendingCount > 0)
        .length,
    [allCustomerGroups]
  );

  /** 按搜索词与导出状态过滤后的客户汇总列表 */
  const customerGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return allCustomerGroups.filter((g) => {
      if (exportFilter === 'pending') {
        if (summarizeCustomerExportStatus(g.orders).pendingCount === 0) return false;
      }
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        g.phone.toLowerCase().includes(q) ||
        g.orders.some((o) => o.date.includes(q))
      );
    });
  }, [allCustomerGroups, search, exportFilter]);

  /** 按客户汇总多选态下已勾中的有效客户、单数、总方数与总金额（严格基于未过滤的 allCustomerGroups，搜名字不丢前勾） */
  const multiSelectStats = useMemo(() => {
    const activeGroups: CustomerExportGroupInput[] = [];
    const selectedOrderList: TimberOrder[] = [];
    let orderCount = 0;
    let totalVol = 0;
    let totalAmt = 0;
    for (const g of allCustomerGroups) {
      const picked = g.orders.filter((o) => multiSelectedOrderIds.has(o.id));
      if (picked.length > 0) {
        activeGroups.push({
          key: g.key,
          customerName: g.name,
          orders: picked,
        });
        orderCount += picked.length;
        for (const o of picked) {
          const c = calculateOrder(o);
          totalVol += c.totalVolume;
          totalAmt += c.finalAmount;
          selectedOrderList.push(o);
        }
      }
    }
    return {
      activeGroups,
      selectedOrderList,
      customerCount: activeGroups.length,
      orderCount,
      totalVol,
      totalAmt,
    };
  }, [allCustomerGroups, multiSelectedOrderIds]);

  const toggleExpandMultiCustomer = (key: string) => {
    setExpandedMultiCustomerKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelectCustomerForMultiExport = (g: CustomerGroup) => {
    if (packingZip || g.orders.length === 0) return;
    setMultiSelectedOrderIds((prev) => {
      const next = new Set(prev);
      const allChecked = g.orders.every((o) => next.has(o.id));
      for (const o of g.orders) {
        if (allChecked) next.delete(o.id);
        else next.add(o.id);
      }
      return next;
    });
  };

  const toggleSelectOrderForMultiExport = (ord: TimberOrder) => {
    if (packingZip) return;
    setMultiSelectedOrderIds((prev) => {
      const next = new Set(prev);
      if (next.has(ord.id)) next.delete(ord.id);
      else next.add(ord.id);
      return next;
    });
  };

  const handleConfirmMultiCustomerExport = async () => {
    if (packingZip) return;
    const { activeGroups, selectedOrderList, orderCount } = multiSelectStats;
    if (activeGroups.length === 0 || orderCount === 0) {
      alert('请至少勾选 1 张要导出的检码单');
      return;
    }

    const expectedVersions = Object.fromEntries(
      selectedOrderList.map((o) => [o.id, o.updatedAt])
    );

    setPackingZip(true);

    try {
      const { items, canceledSingle, savedToPublicFolder, publicFolderLabel } =
        await prepareMultiCustomerExcels(activeGroups);

      // 仅勾了 1 户：直接走单户保存并拉起微信分享，若用户在分享面板点取消则保留已选状态不丢勾
      if (items.length === 1) {
        if (canceledSingle) return;
        const single = items[0];
        try {
          await onMarkExported(single.orderIds, expectedVersions);
        } catch {
          // 标记异常不影响正常提示
        }
        trackEvent('export_excel', {
          mode: 'customer_single',
          customerCount: 1,
          orderCount: single.orderCount,
        });
        exitMultiSelectMode();
        if (!single.shared) {
          alert(`已导出 ${single.customerName} 的 Excel：${single.savedPath}`);
        }
        return;
      }

      // >= 2 户：已一次性存进手机「最新导出」（或网页已下载）时自动标已导出（仅标勾中的表格）
      const exportedIds = items.flatMap((x) => x.orderIds);
      if (savedToPublicFolder || !items[0]?.cacheUri) {
        try {
          await onMarkExported(exportedIds, expectedVersions);
        } catch {
          // 标记异常不影响弹窗展示
        }
      }
      trackEvent('export_excel', {
        mode: 'customer_multi',
        customerCount: items.length,
        orderCount,
      });
      exitMultiSelectMode();
      setBatchExportModal({
        source: 'customer',
        month: '',
        items,
        allOrderIds: exportedIds,
        orderVersions: expectedVersions,
        savedToPublicFolder,
        publicFolderLabel,
      });
    } catch (e) {
      alert(`导出表格失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPackingZip(false);
    }
  };

  const handleExportCustomer = async (name: string, list: TimberOrder[], key: string) => {
    if (list.length === 0) {
      alert(`「${name}」还没有保存过的检码单`);
      return;
    }
    setExportingKey(key);
    try {
      const expectedVersions = Object.fromEntries(list.map((o) => [o.id, o.updatedAt]));
      const res = await exportCustomerOrders({ name }, list);
      if (!res.canceled) {
        try {
          await onMarkExported(
            list.map((o) => o.id),
            expectedVersions
          );
        } catch {
          // 标记异常不影响正常提示
        }
        trackEvent('export_excel', {
          mode: 'customer_group',
          customerCount: 1,
          orderCount: list.length,
        });
        if (!res.shared) {
          alert(`已导出 ${name} 的 Excel：${res.savedPath}`);
        }
      }
    } catch (e) {
      alert(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExportingKey(null);
    }
  };

  const exportPickGroup = useMemo(() => {
    if (!exportPickGroupKey) return null;
    const found = allCustomerGroups.find((g) => g.key === exportPickGroupKey);
    return found && found.orders.length > 0 ? found : null;
  }, [allCustomerGroups, exportPickGroupKey]);

  useEffect(() => {
    if (exportPickGroupKey && !exportPickGroup) {
      setExportPickGroupKey(null);
    }
  }, [exportPickGroupKey, exportPickGroup]);

  const exportPickSelectedOrders = useMemo(() => {
    if (!exportPickGroup) return [];
    return exportPickGroup.orders.filter((o) => exportPickIds.has(o.id));
  }, [exportPickGroup, exportPickIds]);

  const exportPickTotalAmt = useMemo(
    () => exportPickSelectedOrders.reduce((s, o) => s + calculateOrder(o).finalAmount, 0),
    [exportPickSelectedOrders]
  );

  const handleClickExportButton = (g: CustomerGroup) => {
    if (g.orders.length <= 1) {
      void handleExportCustomer(g.name, g.orders, g.key);
      return;
    }
    // 多单客户弹出极简勾选框（默认全选，可自由勾掉不需要导出的单子）
    setExportPickGroupKey(g.key);
    setExportPickIds(new Set(g.orders.map((o) => o.id)));
  };

  const handleConfirmExportPicked = async () => {
    if (!exportPickGroup) return;
    if (exportPickSelectedOrders.length === 0) {
      alert('请至少勾选 1 张要导出的检码单');
      return;
    }
    const targetGroup = exportPickGroup;
    const chosen = exportPickSelectedOrders;
    setExportPickGroupKey(null);
    await handleExportCustomer(targetGroup.name, chosen, targetGroup.key);
  };

  const openEditCustomer = (g: CustomerGroup) => {
    setEditingCus({
      id: g.customerId,
      ids: g.customerIds,
      name: g.name,
      phone: g.phone,
    });
    setEditName(g.name);
    setEditPhone(g.phone);
  };

  const handleSaveCustomerEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCus) return;
    if (!editName.trim()) {
      alert('客户姓名不能为空');
      return;
    }
    setSavingCus(true);
    try {
      await onUpdateCustomer(editingCus, editName.trim(), editPhone.trim());
      setEditingCus(null);
    } finally {
      setSavingCus(false);
    }
  };

  const showBottomZipBar = viewMode === 'order' && selectedOrders.length > 0;
  const showBottomMultiBar = viewMode === 'customer' && multiSelectMode;

  return (
    <div className={showBottomZipBar || showBottomMultiBar ? 'pb-40' : 'pb-24'}>
      {/* 搜索 + 视图切换 */}
      <div className="sticky top-0 z-20 bg-white border-b border-slate-200 px-3 pt-3 pb-2.5 space-y-2.5">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜客户姓名、电话或日期..."
              className="w-full pl-9 pr-3 py-2.5 bg-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>
          {viewMode === 'customer' && !multiSelectMode && (
            <button
              type="button"
              disabled={packingZip}
              onClick={() => setImportModalOpen(true)}
              className="px-3 py-2.5 bg-blue-50 active:bg-blue-100 border border-blue-200 text-blue-700 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 disabled:opacity-40"
            >
              <BookUser className="w-4 h-4" />
              导入电话簿
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={packingZip}
            onClick={() => setViewMode('customer')}
            className={`py-2 rounded-xl text-xs font-bold transition disabled:opacity-50 ${
              viewMode === 'customer'
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            按客户汇总 ({customerGroups.length}户)
          </button>
          <button
            type="button"
            disabled={packingZip}
            onClick={() => {
              exitMultiSelectMode();
              setViewMode('order');
            }}
            className={`py-2 rounded-xl text-xs font-bold transition disabled:opacity-50 ${
              viewMode === 'order'
                ? 'bg-emerald-600 text-white'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            凑单报账 ({unreportedOrders.length}未报)
          </button>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {viewMode === 'customer' ? (
          allCustomerGroups.length === 0 ? (
            <div className="py-16 text-center text-slate-400 text-sm">
              暂无客户记录，可点右上角「导入电话簿」或去首页拍照开单
            </div>
          ) : (
            <>
              {/* 顶部极简栏：左侧切换「全部 / 未导」或多选快捷操作，右侧切换「多选导出」 */}
              {allCustomerGroups.some((g) => g.orders.length > 0) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 px-0.5">
                    {multiSelectMode ? (
                      (() => {
                        const visibleTargetOrders = customerGroups.flatMap((g) =>
                          exportFilter === 'pending'
                            ? g.orders.filter((o) => getOrderExportStatus(o) !== 'exported')
                            : g.orders
                        );
                        const allTargetChecked =
                          visibleTargetOrders.length > 0 &&
                          visibleTargetOrders.every((o) => multiSelectedOrderIds.has(o.id));
                        return (
                          <div className="flex items-center gap-2.5 text-xs text-slate-600 flex-wrap">
                            {visibleTargetOrders.length > 0 && (
                              <button
                                type="button"
                                disabled={packingZip}
                                onClick={() => {
                                  setMultiSelectedOrderIds((prev) => {
                                    const next = new Set(prev);
                                    for (const o of visibleTargetOrders) {
                                      if (allTargetChecked) next.delete(o.id);
                                      else next.add(o.id);
                                    }
                                    return next;
                                  });
                                }}
                                className="font-bold text-emerald-700 underline"
                              >
                                {allTargetChecked
                                  ? exportFilter === 'pending'
                                    ? '取消全选未导'
                                    : '取消全选'
                                  : exportFilter === 'pending'
                                    ? '全选未导表格'
                                    : search.trim()
                                      ? '全选当前表格'
                                      : '全选全部表格'}
                              </button>
                            )}
                            {multiSelectStats.orderCount > 0 && (
                              <button
                                type="button"
                                disabled={packingZip}
                                onClick={() => setMultiSelectedOrderIds(new Set())}
                                className="font-semibold text-slate-500 underline"
                              >
                                清空已选
                              </button>
                            )}
                          </div>
                        );
                      })()
                    ) : (
                      <div className="inline-flex items-center bg-slate-200/70 p-0.5 rounded-xl text-xs font-bold">
                        <button
                          type="button"
                          disabled={packingZip}
                          onClick={() => setExportFilter('all')}
                          className={`px-2.5 py-1 rounded-lg transition ${
                            exportFilter === 'all'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600'
                          }`}
                        >
                          全部
                        </button>
                        <button
                          type="button"
                          disabled={packingZip}
                          onClick={() => setExportFilter('pending')}
                          className={`px-2.5 py-1 rounded-lg transition ${
                            exportFilter === 'pending'
                              ? 'bg-white text-orange-700 shadow-xs'
                              : 'text-slate-600'
                          }`}
                        >
                          未导 ({pendingExportCustomerCount})
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={packingZip}
                      onClick={() => {
                        if (multiSelectMode) {
                          exitMultiSelectMode();
                        } else {
                          const initExpanded = new Set<string>();
                          if (expandedCustomer) initExpanded.add(expandedCustomer);
                          setExpandedMultiCustomerKeys(initExpanded);
                          setExpandedCustomer(null);
                          setMultiSelectMode(true);
                        }
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1 shrink-0 transition disabled:opacity-40 ${
                        multiSelectMode
                          ? 'bg-slate-200 active:bg-slate-300 text-slate-700'
                          : 'bg-emerald-50 active:bg-emerald-100 border border-emerald-300 text-emerald-800'
                      }`}
                    >
                      <CheckSquare className="w-3.5 h-3.5" />
                      {multiSelectMode ? '取消多选' : '多选导出'}
                    </button>
                  </div>

                  {/* 多选态已选汇总条：实时展示已选户数、张数、方数与总金额 */}
                  {multiSelectMode && (
                    <div className="px-3.5 py-2.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-emerald-900">
                          已选 <b className="text-emerald-700">{multiSelectStats.customerCount}</b> 户 ·{' '}
                          <b className="text-emerald-700">{multiSelectStats.orderCount}</b> 张表
                        </div>
                        <div className="text-[11px] text-emerald-700/80 mt-0.5">
                          {multiSelectStats.orderCount > 0
                            ? `合计 ${formatVolume(multiSelectStats.totalVol)} 方 · 可展开客户逐张选表`
                            : '勾选客户或点「选表」勾选具体表格'}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="text-[11px] text-emerald-700 font-semibold">已选总金额</div>
                        <div className="text-lg font-extrabold text-emerald-800 leading-tight">
                          ¥{formatMoney(multiSelectStats.totalAmt)}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {customerGroups.length === 0 ? (
                <div className="py-14 text-center space-y-2.5">
                  <div className="text-sm font-semibold text-slate-500">
                    {exportFilter === 'pending' && !search.trim()
                      ? '所有单据都已导出完成 ✓'
                      : '没有找到匹配的客户或单据'}
                  </div>
                  {exportFilter === 'pending' && (
                    <button
                      type="button"
                      onClick={() => setExportFilter('all')}
                      className="px-3.5 py-1.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-emerald-700 active:bg-slate-50"
                    >
                      查看全部客户
                    </button>
                  )}
                </div>
              ) : (
                customerGroups.map((g) => {
                const expanded = !multiSelectMode && expandedCustomer === g.key;
                const multiDisabled = g.orders.length === 0;

                if (multiSelectMode) {
                  const expandedMulti = expandedMultiCustomerKeys.has(g.key);
                  const pickedOrders = g.orders.filter((o) => multiSelectedOrderIds.has(o.id));
                  const pickedCount = pickedOrders.length;
                  const allChecked = !multiDisabled && pickedCount === g.orders.length;
                  const partialChecked = pickedCount > 0 && !allChecked;
                  let pickedVol = 0;
                  let pickedAmt = 0;
                  if (partialChecked) {
                    for (const o of pickedOrders) {
                      const c = calculateOrder(o);
                      pickedVol += c.totalVolume;
                      pickedAmt += c.finalAmount;
                    }
                  }

                  return (
                    <div
                      key={g.key}
                      className={`rounded-2xl border shadow-xs overflow-hidden transition ${
                        multiDisabled
                          ? 'bg-slate-50 border-slate-200 opacity-55'
                          : pickedCount > 0
                            ? 'bg-emerald-50/45 border-emerald-500 ring-1 ring-emerald-200'
                            : 'bg-white border-slate-200'
                      }`}
                    >
                      <div className="p-3.5 flex items-start gap-3">
                        <button
                          type="button"
                          disabled={multiDisabled || packingZip}
                          onClick={() => toggleSelectCustomerForMultiExport(g)}
                          className="pt-0.5 shrink-0"
                          title={allChecked ? '取消全选该客户' : '全选该客户全部表格'}
                        >
                          {allChecked ? (
                            <CheckSquare className="w-6 h-6 text-emerald-600" />
                          ) : partialChecked ? (
                            <MinusSquare className="w-6 h-6 text-emerald-600" />
                          ) : (
                            <Square
                              className={`w-6 h-6 ${
                                multiDisabled ? 'text-slate-200' : 'text-slate-300'
                              }`}
                            />
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={multiDisabled || packingZip}
                          onClick={() => toggleExpandMultiCustomer(g.key)}
                          className="flex-1 text-left min-w-0"
                        >
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-base text-slate-900 truncate">
                              {g.name}
                            </span>
                            <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-md text-[11px] font-semibold shrink-0">
                              {g.orders.length > 0 ? `${g.orders.length} 单` : '暂无单据'}
                            </span>
                            {pickedCount > 0 && (
                              <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-md text-[11px] font-bold shrink-0">
                                已选 {pickedCount}/{g.orders.length}
                              </span>
                            )}
                          </div>
                          {g.phone && (
                            <div className="text-xs text-slate-500 flex items-center gap-1 mt-1">
                              <Phone className="w-3 h-3" />
                              {g.phone}
                            </div>
                          )}
                          {g.orders.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-slate-600">
                              <span className="whitespace-nowrap">
                                合计 <b className="text-slate-900">{formatVolume(g.totalVol)}</b> 方
                              </span>
                              <span className="whitespace-nowrap">
                                总额{' '}
                                <b className="text-emerald-700 text-sm">
                                  ¥{formatMoney(g.totalAmt)}
                                </b>
                              </span>
                            </div>
                          )}
                          {partialChecked && (
                            <div className="mt-1 text-xs font-bold text-emerald-800">
                              已选 {pickedCount} 张 · {formatVolume(pickedVol)} 方 · ¥
                              {formatMoney(pickedAmt)}
                            </div>
                          )}
                        </button>

                        {!multiDisabled && (
                          <button
                            type="button"
                            disabled={packingZip}
                            onClick={() => toggleExpandMultiCustomer(g.key)}
                            className="px-2.5 py-1.5 bg-slate-100 active:bg-slate-200 rounded-xl text-xs font-semibold text-slate-700 flex items-center gap-0.5 shrink-0"
                          >
                            {expandedMulti ? '收起' : '选表'}
                            {expandedMulti ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>

                      {expandedMulti && g.orders.length > 0 && (
                        <div className="bg-slate-50 border-t border-slate-100 divide-y divide-slate-200/70">
                          {g.orders.map((ord) => {
                            const calc = calculateOrder(ord);
                            const checked = multiSelectedOrderIds.has(ord.id);
                            return (
                              <button
                                key={ord.id}
                                type="button"
                                disabled={packingZip}
                                onClick={() => toggleSelectOrderForMultiExport(ord)}
                                className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-2.5 text-left transition ${
                                  checked ? 'bg-emerald-50/90' : 'bg-white/80 active:bg-slate-100'
                                }`}
                              >
                                <div className="flex items-center gap-2.5 min-w-0">
                                  {checked ? (
                                    <CheckSquare className="w-5 h-5 text-emerald-600 shrink-0" />
                                  ) : (
                                    <Square className="w-5 h-5 text-slate-300 shrink-0" />
                                  )}
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-sm font-bold text-slate-800">
                                        {ord.date}
                                      </span>
                                      {renderOrderExportBadge(ord)}
                                      {ord.reportedMonth && (
                                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-semibold">
                                          <CheckCircle2 className="w-3 h-3" />
                                          已报{ord.reportedMonth}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-xs text-slate-500 mt-0.5">
                                      {calc.totalCount} 根 · {formatVolume(calc.totalVolume)} 方
                                    </div>
                                  </div>
                                </div>
                                <span className="font-extrabold text-emerald-700 text-sm shrink-0">
                                  ¥{formatMoney(calc.finalAmount, Boolean(ord.integerAmount))}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                <div
                  key={g.key}
                  className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden"
                >
                  <div className="p-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedCustomer(expanded ? null : g.key)}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-extrabold text-base text-slate-900 truncate">
                            {g.name}
                          </span>
                          <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-md text-[11px] font-semibold shrink-0">
                            {g.orders.length} 单
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 flex items-center gap-1 mt-1">
                          <Phone className="w-3 h-3" />
                          {g.phone || '未填电话（点右侧改资料补充）'}
                        </div>
                        <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-slate-600">
                          <span className="whitespace-nowrap">
                            合计 <b className="text-slate-900">{formatVolume(g.totalVol)}</b> 方
                          </span>
                          <span className="whitespace-nowrap">
                            总额{' '}
                            <b className="text-emerald-700 text-sm">¥{formatMoney(g.totalAmt)}</b>
                          </span>
                        </div>
                      </button>

                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditCustomer(g)}
                            className="px-2.5 py-1.5 bg-slate-100 active:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1"
                          >
                            <UserPen className="w-3.5 h-3.5" />
                            改资料
                          </button>
                          {g.orders.length > 0 && (
                            <button
                              type="button"
                              disabled={Boolean(exportingKey)}
                              onClick={() => handleClickExportButton(g)}
                              className="px-2.5 py-1.5 bg-emerald-600 active:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1 shadow-xs disabled:opacity-50"
                            >
                              <FileSpreadsheet className="w-3.5 h-3.5" />
                              {exportingKey === g.key ? '导出中' : '导出表'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const msg =
                                g.orders.length > 0
                                  ? `确定删除客户「${g.name}」以及名下 ${g.orders.length} 张历史检码单吗？\n（删除后云端也会同步删除，无法恢复）`
                                  : `确定删除客户「${g.name}」吗？`;
                              if (confirm(msg)) {
                                onDeleteCustomer(
                                  {
                                    id: g.customerId,
                                    ids: g.customerIds,
                                    name: g.name,
                                    phone: g.phone,
                                  },
                                  g.orders.length > 0
                                );
                              }
                            }}
                            className="p-1.5 bg-rose-50 active:bg-rose-100 text-rose-600 rounded-xl"
                            title="删除客户"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                        {g.orders.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setExpandedCustomer(expanded ? null : g.key)}
                            className="text-xs text-slate-400 flex items-center gap-0.5 mt-0.5"
                          >
                            {expanded ? '收起明细' : '展开明细'}
                            {expanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {expanded && g.orders.length > 0 && (
                    <div className="bg-slate-50 border-t border-slate-100 divide-y divide-slate-200/70">
                      {g.orders.map((ord) => {
                        const calc = calculateOrder(ord);
                        return (
                          <div
                            key={ord.id}
                            className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                          >
                            <div onClick={() => onEditOrder(ord)} className="flex-1 cursor-pointer">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-sm font-bold text-slate-800">{ord.date}</span>
                                {renderOrderExportBadge(ord)}
                                {ord.reportedMonth && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-semibold">
                                    <CheckCircle2 className="w-3 h-3" />
                                    已报{ord.reportedMonth}
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-slate-500 mt-0.5">
                                {calc.totalCount}根 · {formatVolume(calc.totalVolume)}方 ·{' '}
                                <span className="font-bold text-emerald-700">
                                  ¥{formatMoney(calc.finalAmount, Boolean(ord.integerAmount))}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => onEditOrder(ord)}
                                className="p-2 bg-white border border-slate-200 rounded-lg text-slate-600"
                                title="编辑/查看"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (confirm(`确定删除 ${ord.customerName} (${ord.date}) 这张检码单？`)) {
                                    onDeleteOrder(ord.id);
                                  }
                                }}
                                className="p-2 bg-white border border-slate-200 rounded-lg text-rose-500"
                                title="删除"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
              })
              )}
            </>
          )
        ) : (
          <>
            {/* 月底凑单发会计控制面板 */}
            <div className="bg-white rounded-2xl border border-emerald-200 shadow-xs p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-extrabold text-slate-900">月底凑单发会计</h2>
                <input
                  type="month"
                  value={monthLabel}
                  onChange={(e) => setMonthLabel(e.target.value)}
                  className="px-2.5 py-1 bg-slate-100 rounded-lg text-xs font-bold text-slate-700"
                />
              </div>

              <div className="flex items-center gap-2">
                <div className="flex-1 relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-bold">
                    目标 ¥
                  </span>
                  <input
                    type="number"
                    inputMode="numeric"
                    value={targetYuan}
                    onChange={(e) => setTargetYuan(e.target.value)}
                    placeholder="输入目标金额，如 500000"
                    className="w-full pl-14 pr-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-base font-extrabold text-slate-900"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleAutoPick}
                  className="px-3.5 py-2.5 bg-emerald-600 active:bg-emerald-700 text-white rounded-xl text-sm font-bold flex items-center gap-1.5 shadow-xs shrink-0"
                >
                  <Sparkles className="w-4 h-4" />
                  智能凑单
                </button>
              </div>

              <div className="flex items-center gap-2">
                {[300000, 500000, 800000, 1000000].map((val) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setTargetYuan(String(val))}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                      Number(targetYuan) === val
                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {val / 10000}万
                  </button>
                ))}
              </div>

              {/* 凑单进度仪表盘 */}
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-emerald-800">
                    已选 {selectedOrders.length} 单（{accountingSummary.customerCount} 户 ·{' '}
                    {formatVolume(accountingSummary.totalVol)} 方）
                  </span>
                  <span className="text-lg font-extrabold text-emerald-900 shrink-0">
                    ¥{formatMoney(accountingSummary.totalAmt)}
                  </span>
                </div>
                <div className="w-full h-2 bg-emerald-200/70 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-emerald-600 transition-all duration-300"
                    style={{ width: `${accountingSummary.pct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span
                    className={
                      accountingSummary.diff >= 0
                        ? 'text-emerald-700 font-bold'
                        : 'text-amber-700 font-bold'
                    }
                  >
                    {accountingSummary.diff >= 0
                      ? `已达标，超出目标 ¥${formatMoney(accountingSummary.diff)}`
                      : `距离目标还差 ¥${formatMoney(Math.abs(accountingSummary.diff))}`}
                  </span>
                  {selectedOrders.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds(new Set())}
                      className="text-slate-500 underline"
                    >
                      清空勾选
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* 清晰的三格明文筛选按钮：未报账 / 已报账 / 全部 */}
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { key: 'unreported' as const, label: `未报账 (${filteredUnreportedCount})` },
                  { key: 'reported' as const, label: `已报账 (${filteredReportedCount})` },
                  { key: 'all' as const, label: `全部 (${filteredOrders.length})` },
                ] as const
              ).map((tabItem) => (
                <button
                  key={tabItem.key}
                  type="button"
                  onClick={() => setReportFilter(tabItem.key)}
                  className={`py-2 rounded-xl text-xs font-bold border transition ${
                    reportFilter === tabItem.key
                      ? 'bg-emerald-50 border-emerald-500 text-emerald-800 shadow-2xs'
                      : 'bg-white border-slate-200 text-slate-600'
                  }`}
                >
                  {tabItem.label}
                </button>
              ))}
            </div>

            {/* 按客户分组折叠卡片：支持整户一键全选，或点开客户逐单抽选 */}
            {accountingGroups.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-sm">
                {reportFilter === 'unreported'
                  ? '没有未报账的单据了'
                  : reportFilter === 'reported'
                    ? '暂无已报账单据'
                    : '暂无单据记录'}
              </div>
            ) : (
              accountingGroups.map((g) => {
                const expanded = expandedAccountingKeys.has(g.key);
                const selectedInGroup = g.unreportedOrders.filter((o) => selectedIds.has(o.id)).length;
                const canSelectGroup = g.unreportedOrders.length > 0;
                const allSelected =
                  canSelectGroup && selectedInGroup === g.unreportedOrders.length;
                const partialSelected = selectedInGroup > 0 && !allSelected;

                return (
                  <div
                    key={g.key}
                    className={`rounded-2xl border shadow-xs overflow-hidden transition ${
                      selectedInGroup > 0
                        ? 'bg-emerald-50/40 border-emerald-400'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    {/* 客户汇总头部：左侧整户勾选框，中间客户概览，右侧展开选单 */}
                    <div className="p-3.5 flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => toggleSelectCustomerGroup(g)}
                        className="pt-0.5 shrink-0"
                        title={allSelected ? '取消全选该客户' : '全选该客户未报账单据'}
                      >
                        {allSelected ? (
                          <CheckSquare className="w-5 h-5 text-emerald-600" />
                        ) : partialSelected ? (
                          <MinusSquare className="w-5 h-5 text-emerald-600" />
                        ) : (
                          <Square
                            className={`w-5 h-5 ${
                              canSelectGroup ? 'text-slate-300' : 'text-slate-200'
                            }`}
                          />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleExpandAccountingGroup(g.key)}
                        className="flex-1 text-left min-w-0"
                      >
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-extrabold text-base text-slate-900 truncate">
                            {g.name}
                          </span>
                          <span className="px-2 py-0.5 bg-slate-100 text-slate-600 rounded-md text-[11px] font-semibold shrink-0">
                            {g.orders.length} 单
                          </span>
                          {selectedInGroup > 0 && (
                            <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-md text-[11px] font-bold shrink-0">
                              已选 {selectedInGroup}/{g.unreportedOrders.length}
                            </span>
                          )}
                        </div>
                        {g.phone && (
                          <div className="text-xs text-slate-500 flex items-center gap-1 mt-1">
                            <Phone className="w-3 h-3" />
                            {g.phone}
                          </div>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-slate-600">
                          <span className="whitespace-nowrap">
                            合计 <b className="text-slate-900">{formatVolume(g.totalVol)}</b> 方
                          </span>
                          <span className="whitespace-nowrap">
                            总额{' '}
                            <b className="text-emerald-700 text-sm">¥{formatMoney(g.totalAmt)}</b>
                          </span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleExpandAccountingGroup(g.key)}
                        className="px-2.5 py-1.5 bg-slate-100 active:bg-slate-200 rounded-xl text-xs font-semibold text-slate-600 flex items-center gap-0.5 shrink-0"
                      >
                        {expanded ? '收起' : '选单'}
                        {expanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>

                    {/* 展开后的该客户名下逐笔单据勾选区 */}
                    {expanded && (
                      <div className="bg-slate-50 border-t border-slate-100 divide-y divide-slate-200/70">
                        {g.orders.map((ord) => {
                          const calc = calculateOrder(ord);
                          const checked = selectedIds.has(ord.id) && !ord.reportedMonth;
                          return (
                            <div
                              key={ord.id}
                              onClick={() => toggleSelectOrder(ord)}
                              className={`px-3.5 py-2.5 flex items-center justify-between gap-2 cursor-pointer transition ${
                                ord.reportedMonth
                                  ? 'bg-slate-100/70 opacity-80'
                                  : checked
                                    ? 'bg-emerald-50/90'
                                    : 'bg-white/70'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                {checked ? (
                                  <CheckSquare className="w-5 h-5 text-emerald-600 shrink-0" />
                                ) : (
                                  <Square
                                    className={`w-5 h-5 shrink-0 ${
                                      ord.reportedMonth ? 'text-slate-200' : 'text-slate-300'
                                    }`}
                                  />
                                )}
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-sm font-bold text-slate-800">
                                      {ord.date}
                                    </span>
                                    {renderOrderExportBadge(ord)}
                                    {ord.reportedMonth && (
                                      <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-semibold">
                                        <CheckCircle2 className="w-3 h-3" />
                                        已报{ord.reportedMonth}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs text-slate-500 mt-0.5">
                                    {calc.totalCount}根 · {formatVolume(calc.totalVolume)}方 ·{' '}
                                    <span className="font-bold text-emerald-700">
                                      ¥{formatMoney(calc.finalAmount, Boolean(ord.integerAmount))}
                                    </span>
                                  </div>
                                </div>
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {ord.reportedMonth && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (confirm('取消该单据的「已报账」标记？')) {
                                        onMarkReported([ord.id], undefined);
                                      }
                                    }}
                                    className="px-2 py-1 bg-white border border-slate-200 rounded-lg text-[11px] font-semibold text-slate-600 inline-flex items-center gap-0.5"
                                  >
                                    <RotateCcw className="w-3 h-3" />
                                    撤回已报
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onEditOrder(ord);
                                  }}
                                  className="p-2 bg-white border border-slate-200 active:bg-slate-100 rounded-lg text-slate-600"
                                  title="核对或修改此单"
                                >
                                  <Eye className="w-4 h-4" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </>
        )}
      </div>

      {/* 按客户汇总多选态底部悬浮按钮 */}
      {showBottomMultiBar && (
        <div className="fixed bottom-16 inset-x-0 z-20 px-3 pb-2">
          <button
            type="button"
            disabled={packingZip || multiSelectStats.orderCount === 0}
            onClick={handleConfirmMultiCustomerExport}
            className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-extrabold rounded-2xl shadow-lg flex items-center justify-center gap-2 text-sm disabled:opacity-45"
          >
            <Download className="w-5 h-5 shrink-0" />
            <span className="truncate">
              {packingZip
                ? '正在批量生成表格...'
                : multiSelectStats.orderCount === 0
                  ? '请先勾选上方要导出的客户或表格'
                  : multiSelectStats.customerCount === 1
                    ? `导出这 1 户（${multiSelectStats.orderCount} 张 · ¥${formatMoney(multiSelectStats.totalAmt)}）`
                    : `导出已选（${multiSelectStats.customerCount} 户 · ${multiSelectStats.orderCount} 张 · ¥${formatMoney(multiSelectStats.totalAmt)}）`}
            </span>
          </button>
        </div>
      )}

      {/* 凑单模式底部悬浮发表格按钮 */}
      {showBottomZipBar && (
        <div className="fixed bottom-16 inset-x-0 z-20 px-3 pb-2">
          <button
            type="button"
            disabled={packingZip}
            onClick={handleExportAccountingExcel}
            className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white font-extrabold rounded-2xl shadow-lg flex items-center justify-center gap-2 text-sm"
          >
            <Download className="w-5 h-5" />
            {packingZip
              ? '正在生成报账 Excel 表格...'
              : `发表格给会计（${accountingSummary.customerCount}户 / ¥${formatMoney(accountingSummary.totalAmt)}）`}
          </button>
        </div>
      )}

      {/* 修改客户资料弹窗 */}
      {editingCus && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center">
          <form
            onSubmit={handleSaveCustomerEdit}
            className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-2xl p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-slate-900">修改客户资料</h3>
              <button
                type="button"
                onClick={() => setEditingCus(null)}
                className="p-1 text-slate-400"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">客户姓名</label>
              <input
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">联系电话</label>
              <input
                type="tel"
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                placeholder="输入新的手机号"
                className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-base font-bold"
              />
            </div>
            <div className="text-xs text-slate-500">
              保存后会自动同步更新该客户名下所有历史检码单的姓名和电话。
            </div>
            <button
              type="submit"
              disabled={savingCus}
              className="w-full py-3 bg-emerald-600 active:bg-emerald-700 text-white font-bold rounded-xl text-sm flex items-center justify-center gap-1.5"
            >
              <Check className="w-4 h-4" />
              {savingCus ? '保存中...' : '保存修改'}
            </button>
          </form>
        </div>
      )}

      {/* 按客户汇总 → 选单导出弹窗（多单客户自由勾选导出哪几张） */}
      {exportPickGroup && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-2xl max-h-[82vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900 truncate">
                  选择要导出的单据 · {exportPickGroup.name}
                </h3>
                <div className="text-xs text-slate-500 mt-0.5">
                  勾选的单据会合并导出为「{buildCustomerExcelFilename(exportPickGroup.name)}」
                </div>
              </div>
              <button
                type="button"
                onClick={() => setExportPickGroupKey(null)}
                className="p-1.5 text-slate-400 shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-xs gap-2">
              <span className="text-slate-600">
                已选 <b className="text-emerald-700">{exportPickSelectedOrders.length}</b> /{' '}
                {exportPickGroup.orders.length} 单 · 合计{' '}
                <b className="text-emerald-700">¥{formatMoney(exportPickTotalAmt)}</b>
              </span>
              <button
                type="button"
                onClick={() => {
                  const all = exportPickSelectedOrders.length === exportPickGroup.orders.length;
                  setExportPickIds(
                    all ? new Set() : new Set(exportPickGroup.orders.map((o) => o.id))
                  );
                }}
                className="font-bold text-emerald-700 shrink-0"
              >
                {exportPickSelectedOrders.length === exportPickGroup.orders.length
                  ? '全部取消'
                  : '全选'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {exportPickGroup.orders.map((ord) => {
                const calc = calculateOrder(ord);
                const checked = exportPickIds.has(ord.id);
                return (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => {
                      setExportPickIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(ord.id)) next.delete(ord.id);
                        else next.add(ord.id);
                        return next;
                      });
                    }}
                    className={`w-full px-4 py-3 flex items-center justify-between gap-3 text-left transition ${
                      checked ? 'bg-emerald-50/70' : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {checked ? (
                        <CheckSquare className="w-5 h-5 text-emerald-600 shrink-0" />
                      ) : (
                        <Square className="w-5 h-5 text-slate-300 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-bold text-slate-900">{ord.date}</span>
                          {renderOrderExportBadge(ord)}
                          {ord.reportedMonth && (
                            <span className="px-1.5 py-0.5 bg-blue-100 text-blue-700 rounded text-[10px] font-semibold">
                              已报{ord.reportedMonth}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {calc.totalCount} 根 · {formatVolume(calc.totalVolume)} 方
                        </div>
                      </div>
                    </div>
                    <span className="font-extrabold text-emerald-700 text-sm shrink-0">
                      ¥{formatMoney(calc.finalAmount, Boolean(ord.integerAmount))}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="p-3.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] border-t border-slate-200 grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setExportPickGroupKey(null)}
                className="py-3 bg-slate-100 active:bg-slate-200 text-slate-700 font-bold rounded-xl text-sm"
              >
                取消
              </button>
              <button
                type="button"
                disabled={exportPickSelectedOrders.length === 0}
                onClick={handleConfirmExportPicked}
                className="col-span-2 py-3 bg-emerald-600 active:bg-emerald-700 text-white font-extrabold rounded-xl text-sm disabled:opacity-40"
              >
                确认导出已选 ({exportPickSelectedOrders.length} 单)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 多户独立表格导出完成弹窗（支持去微信一次全选发 + 保留每户单独发给微信） */}
      {batchExportModal && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-2xl max-h-[86vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-4 py-3.5 border-b border-slate-200 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-slate-900">
                  {batchExportModal.savedToPublicFolder
                    ? `已全部存到手机（共 ${batchExportModal.items.length} 个表）`
                    : `已生成 ${batchExportModal.items.length} 个独立客户表格`}
                </h3>
                {!batchExportModal.savedToPublicFolder && (
                  <div className="text-xs text-slate-500 mt-0.5">
                    {batchExportModal.items[0]?.cacheUri
                      ? '请逐户点下方「发给微信」依次发送'
                      : '所有客户表格已自动下载到电脑下载文件夹'}
                  </div>
                )}
              </div>
              <button
                type="button"
                disabled={Boolean(sharingKey) || markingBatch}
                onClick={() => {
                  if (batchExportModal.source === 'accounting') {
                    const sent = batchExportModal.items.filter((x) => x.shared).length;
                    if (sent > 0) {
                      if (!confirm('已打开分享了部分表格但还没标记已报账，确定先关闭清单吗？'))
                        return;
                    }
                  }
                  setBatchExportModal(null);
                }}
                className="p-1.5 text-slate-400 shrink-0 disabled:opacity-40"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 真实写入公共目录成功时，才展示清晰的微信一次多发指引（绝不向老人撒谎） */}
            {batchExportModal.savedToPublicFolder && (
              <div className="mx-3.5 mt-3 p-3 bg-emerald-50 border border-emerald-200 rounded-xl space-y-1 text-xs text-emerald-900">
                <div className="font-extrabold">
                  去微信一次全发（最多同时选 9 个表）：
                </div>
                <div className="leading-relaxed">
                  打开微信聊天 → 点右下角 <b>+</b> → <b>文件</b> → <b>手机文件</b>，直接勾选最上面这{' '}
                  <b>{batchExportModal.items.length}</b> 个表一起发；也可在文件夹{' '}
                  <b>{batchExportModal.publicFolderLabel}</b> 里找到（只保留本次最新表）。
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 mt-2">
              {batchExportModal.items.map((item) => (
                <div
                  key={item.key}
                  className="px-4 py-3 flex items-center justify-between gap-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-slate-900 truncate">
                      {item.filename}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      {item.orderCount} 单 ·{' '}
                      <span className="font-bold text-emerald-700">
                        ¥{formatMoney(item.totalAmount)}
                      </span>
                    </div>
                  </div>
                  {item.cacheUri ? (
                    <button
                      type="button"
                      disabled={Boolean(sharingKey) || markingBatch}
                      onClick={() => handleShareBatchItem(item)}
                      className={`px-3 py-2 rounded-xl text-xs font-bold shrink-0 transition disabled:opacity-50 ${
                        item.shared
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-300'
                          : 'bg-emerald-600 active:bg-emerald-700 text-white shadow-xs'
                      }`}
                    >
                      {sharingKey === item.key
                        ? '打开中...'
                        : item.shared
                          ? '已打开分享 ✓'
                          : '发给微信'}
                    </button>
                  ) : (
                    <span className="px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-bold shrink-0">
                      已下载 ✓
                    </span>
                  )}
                </div>
              ))}
            </div>

            <div className="p-3.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] border-t border-slate-200 space-y-2">
              {batchExportModal.source === 'accounting' ? (
                <>
                  <button
                    type="button"
                    disabled={Boolean(sharingKey) || markingBatch}
                    onClick={handleConfirmMarkBatchReported}
                    className="w-full py-3 bg-emerald-600 active:bg-emerald-700 text-white font-extrabold rounded-xl text-sm shadow-xs disabled:opacity-50"
                  >
                    {markingBatch
                      ? '正在标记已报账...'
                      : `已全部发给会计，标记这 ${batchExportModal.allOrderIds.length} 单为已报账`}
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(sharingKey) || markingBatch}
                    onClick={() => setBatchExportModal(null)}
                    className="w-full py-2.5 bg-slate-100 active:bg-slate-200 text-slate-600 font-bold rounded-xl text-xs disabled:opacity-50"
                  >
                    暂不标记，先关闭
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={Boolean(sharingKey)}
                  onClick={() => setBatchExportModal(null)}
                  className="w-full py-3 bg-emerald-600 active:bg-emerald-700 text-white font-extrabold rounded-xl text-sm shadow-xs disabled:opacity-50"
                >
                  完成，关闭
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 批量导出进行中轻量遮罩（防并发误触并提示老人稍候） */}
      {packingZip && (
        <div className="fixed inset-0 z-50 bg-black/45 flex items-center justify-center p-6">
          <div className="bg-white rounded-2xl px-6 py-5 shadow-2xl text-center space-y-2 max-w-xs w-full">
            <div className="text-base font-extrabold text-slate-900">正在生成表格并存到手机</div>
            <div className="text-xs text-slate-500">请稍候 1~2 秒，马上就好...</div>
          </div>
        </div>
      )}

      {/* 批量导入手机电话簿弹窗 */}
      <PhoneContactsModal
        open={importModalOpen}
        onImport={onImportPhoneContacts}
        onClose={() => setImportModalOpen(false)}
      />
    </div>
  );
};
