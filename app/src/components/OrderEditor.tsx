import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Save,
  Share2,
  Sparkles,
  Trash2,
  UserCheck,
  ZoomIn,
  X,
} from 'lucide-react';
import type { AppSettings, Customer, PaperVolumeCheck, TimberOrder } from '../types';
import {
  calculateOrder,
  createDefaultItems,
  evaluatePaperVolumeWarnings,
  formatMoney,
  formatVolume,
  isValidCalendarDate,
  roundTo,
} from '../utils/timber';
import { generateOrderByTargetAmount, learnDiameterProfile } from '../utils/reverseOrder';
import { recognizeTimberSheet } from '../utils/ai';
import { exportCustomerOrders } from '../utils/excel';
import { trackEvent } from '../utils/telemetry';
import { CustomerPickerModal } from './CustomerPickerModal';
import { TablePreviewModal } from './TablePreviewModal';

interface Props {
  order: TimberOrder;
  customers: Customer[];
  settings: AppSettings;
  reverseMode?: boolean;
  historyOrders?: TimberOrder[];
  siblingOrders?: TimberOrder[];
  isRecognizing?: boolean;
  aiError?: string;
  aiHint?: string;
  aiSuspects?: Record<number, string>;
  aiSuspectSuggestions?: Record<number, number>;
  aiSuspectPriorities?: Record<number, number>;
  aiPaperVolumeChecks?: PaperVolumeCheck[];
  aiDateUncertain?: boolean;
  aiInitialCounts?: Record<number, number> | null;
  onCancelRecognize?: () => void;
  onSave: (order: TimberOrder, exitAfterSave?: boolean) => Promise<void>;
  onAutoSave?: (order: TimberOrder) => Promise<void>;
  onSwitchOrder?: (target: TimberOrder) => void;
  onCaptureNext?: () => void;
  onCustomerChanged?: (cus: {
    customerId?: string;
    customerName: string;
    customerPhone: string;
  }) => void;
  onDelete?: (orderId: string) => Promise<void>;
  onCancel: () => void;
  onRefreshCustomers: () => Promise<void>;
  onMarkExported?: (
    orderIds: string[],
    expectedVersions?: Record<string, number>
  ) => Promise<unknown>;
}

const buildOrderSig = (o: TimberOrder) =>
  JSON.stringify({
    c: o.customerId,
    n: o.customerName,
    p: o.customerPhone,
    d: o.date,
    i: o.items.map((x) => x.count),
    pr: o.prices,
    ded: o.deductions,
  });

export const OrderEditor: React.FC<Props> = ({
  order: initialOrder,
  customers,
  settings,
  reverseMode = false,
  historyOrders = [],
  siblingOrders = [],
  isRecognizing = false,
  aiError = '',
  aiSuspects = {},
  aiSuspectSuggestions = {},
  aiSuspectPriorities = {},
  aiPaperVolumeChecks = [],
  aiDateUncertain = false,
  aiInitialCounts = null,
  onCancelRecognize,
  onSave,
  onAutoSave,
  onSwitchOrder,
  onCaptureNext,
  onCustomerChanged,
  onDelete,
  onCancel,
  onRefreshCustomers,
  onMarkExported,
}) => {
  const [order, setOrder] = useState<TimberOrder>(initialOrder);
  const [showPhoto, setShowPhoto] = useState(Boolean(initialOrder.photoDataUrl));
  const [zoomPhoto, setZoomPhoto] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletedRef = React.useRef(false);
  const [reRecognizing, setReRecognizing] = useState(false);
  const [localError, setLocalError] = useState(aiError);
  const [localSuspects, setLocalSuspects] = useState<Record<number, string>>(aiSuspects);
  const [localSuspectSuggestions, setLocalSuspectSuggestions] =
    useState<Record<number, number>>(aiSuspectSuggestions);
  const [localSuspectPriorities, setLocalSuspectPriorities] =
    useState<Record<number, number>>(aiSuspectPriorities);
  const [localPaperVolumeChecks, setLocalPaperVolumeChecks] =
    useState<PaperVolumeCheck[]>(aiPaperVolumeChecks);
  const [dismissedVolumeWarning, setDismissedVolumeWarning] = useState(false);
  const [localDateUncertain, setLocalDateUncertain] = useState<boolean>(aiDateUncertain);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const recognizeSeqRef = React.useRef(0);
  const prevOrderIdRef = React.useRef<string>('');
  const wasExistingOrderRef = React.useRef<boolean>(false);
  const lastSavedSigRef = React.useRef<string>('');
  const lastPersistedUpdatedAtRef = React.useRef<number>(initialOrder.updatedAt);
  const saveChainRef = React.useRef<Promise<void>>(Promise.resolve());
  const blurTimerRef = React.useRef<number | null>(null);
  const scrollTimersRef = React.useRef<number[]>([]);
  const maxViewportHRef = React.useRef<number>(
    typeof window !== 'undefined'
      ? Math.max(window.innerHeight, window.visualViewport?.height || 0)
      : 0
  );
  const lastViewportWRef = React.useRef<number>(
    typeof window !== 'undefined'
      ? Math.round(window.visualViewport?.width || window.innerWidth)
      : 0
  );
  const kbOpenRef = React.useRef<boolean>(false);
  const savedTipTimerRef = React.useRef<number | null>(null);
  const sessionStartRef = React.useRef<number>(Date.now());
  const baselineCountsRef = React.useRef<Record<number, number> | null>(aiInitialCounts);
  const baselinePricesRef = React.useRef<string>(JSON.stringify(initialOrder.prices));
  const baselineDedRef = React.useRef<string>(JSON.stringify(initialOrder.deductions));
  const usedPreviewRef = React.useRef<boolean>(false);
  const usedExportRef = React.useRef<boolean>(false);
  const reRecognizeCountRef = React.useRef<number>(0);
  const sessionReportedRef = React.useRef<boolean>(false);
  const orderRef = React.useRef<TimberOrder>(initialOrder);
  orderRef.current = order;

  // 按金额生成模式：进入会话时一次性快照历史分布，编辑全程不受后台云同步刷新干扰
  const [reverseProfile] = useState(() => learnDiameterProfile(historyOrders));
  const [targetAmountInput, setTargetAmountInput] = useState<string>('');
  const [reversePriceInputs, setReversePriceInputs] = useState<{
    tier1: string;
    tier2: string;
    tier3: string;
  }>(() => ({
    tier1: String(initialOrder.prices.tier1 ?? ''),
    tier2: String(initialOrder.prices.tier2 ?? ''),
    tier3: String(initialOrder.prices.tier3 ?? ''),
  }));
  const [reverseLocked, setReverseLocked] = useState<boolean>(true);
  const [reverseSeed, setReverseSeed] = useState<number>(
    () => ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0) || 1
  );
  const [reverseStatus, setReverseStatus] = useState<'empty' | 'typing' | 'exact' | 'error'>('empty');
  const [reverseError, setReverseError] = useState<string>('');

  const reverseTimerRef = React.useRef<number | null>(null);
  const reverseSkipDebounceRef = React.useRef<boolean>(false);
  const reverseTargetRef = React.useRef<string>(targetAmountInput);
  const reversePricesRef = React.useRef(reversePriceInputs);
  const reverseLockedRef = React.useRef<boolean>(reverseLocked);
  const reverseSeedRef = React.useRef<number>(reverseSeed);
  const reverseStatusRef = React.useRef(reverseStatus);
  const reverseErrorRef = React.useRef<string>(reverseError);
  reverseTargetRef.current = targetAmountInput;
  reversePricesRef.current = reversePriceInputs;
  reverseLockedRef.current = reverseLocked;
  reverseSeedRef.current = reverseSeed;
  reverseStatusRef.current = reverseStatus;
  reverseErrorRef.current = reverseError;

  const applyReverseCalculation = React.useCallback(
    (
      targetStr: string,
      priceInputs: { tier1: string; tier2: string; tier3: string },
      deductions: TimberOrder['deductions'],
      seed: number
    ): TimberOrder => {
      const cleanTarget = targetStr.replace(/\D/g, '');
      const targetInt = Number(cleanTarget);
      if (!cleanTarget || !Number.isInteger(targetInt) || targetInt <= 0) {
        const cur = orderRef.current;
        const hasAny = cur.items.some((it) => it.count > 0);
        const nextOrder = hasAny ? { ...cur, items: createDefaultItems() } : cur;
        if (hasAny) {
          orderRef.current = nextOrder;
          setOrder(nextOrder);
        }
        reverseStatusRef.current = 'empty';
        reverseErrorRef.current = '';
        setReverseStatus('empty');
        setReverseError('');
        return nextOrder;
      }

      const parsedPrices = { tier1: 0, tier2: 0, tier3: 0 };
      let incomplete = false;
      for (const key of ['tier1', 'tier2', 'tier3'] as const) {
        const s = priceInputs[key].trim();
        if (!s) {
          incomplete = true;
          break;
        }
        const n = Number(s);
        if (!Number.isFinite(n) || n < 0 || (n > 0 && n < 100)) {
          incomplete = true;
          break;
        }
        parsedPrices[key] = n;
      }

      if (incomplete) {
        // 老人改单价删空或刚输到个/十位时暂缓重算，保持界面稳定不跳数
        reverseStatusRef.current = 'typing';
        reverseErrorRef.current = '请把单价填完整（至少 100 元/方，不计价填 0）';
        setReverseStatus('typing');
        setReverseError('请把单价填完整（至少 100 元/方，不计价填 0）');
        return orderRef.current;
      }

      const res = generateOrderByTargetAmount({
        targetAmount: targetInt,
        prices: parsedPrices,
        deductions,
        profile: reverseProfile,
        seed,
      });

      if (res.exact) {
        const nextOrder: TimberOrder = {
          ...orderRef.current,
          prices: parsedPrices,
          items: res.items,
        };
        orderRef.current = nextOrder;
        setOrder(nextOrder);
        reverseStatusRef.current = 'exact';
        reverseErrorRef.current = '';
        setReverseStatus('exact');
        setReverseError('');
        return nextOrder;
      }

      const clearedOrder: TimberOrder = {
        ...orderRef.current,
        prices: parsedPrices,
        items: createDefaultItems(),
      };
      orderRef.current = clearedOrder;
      setOrder(clearedOrder);
      const errMsg = res.reason || `凑不出正好 ¥${targetInt}，请调一下金额或单价`;
      reverseStatusRef.current = 'error';
      reverseErrorRef.current = errMsg;
      setReverseStatus('error');
      setReverseError(errMsg);
      return clearedOrder;
    },
    [reverseProfile]
  );

  const deductionsSig = useMemo(() => JSON.stringify(order.deductions), [order.deductions]);

  React.useEffect(() => {
    if (!reverseMode || !reverseLocked) return;
    if (reverseTimerRef.current !== null) {
      window.clearTimeout(reverseTimerRef.current);
      reverseTimerRef.current = null;
    }

    if (reverseSkipDebounceRef.current) {
      reverseSkipDebounceRef.current = false;
      applyReverseCalculation(
        targetAmountInput,
        reversePriceInputs,
        orderRef.current.deductions,
        reverseSeed
      );
      return;
    }

    reverseTimerRef.current = window.setTimeout(() => {
      reverseTimerRef.current = null;
      applyReverseCalculation(
        reverseTargetRef.current,
        reversePricesRef.current,
        orderRef.current.deductions,
        reverseSeedRef.current
      );
    }, 400);

    return () => {
      if (reverseTimerRef.current !== null) {
        window.clearTimeout(reverseTimerRef.current);
        reverseTimerRef.current = null;
      }
    };
  }, [
    reverseMode,
    reverseLocked,
    targetAmountInput,
    reversePriceInputs,
    deductionsSig,
    reverseSeed,
    applyReverseCalculation,
  ]);

  /** 若防抖定时器尚在等待，点击保存/预览/导出前立即同步算完最新结果 */
  const flushPendingReverse = React.useCallback((): TimberOrder => {
    if (!reverseMode || !reverseLockedRef.current) return orderRef.current;
    if (reverseTimerRef.current !== null) {
      window.clearTimeout(reverseTimerRef.current);
      reverseTimerRef.current = null;
      return applyReverseCalculation(
        reverseTargetRef.current,
        reversePricesRef.current,
        orderRef.current.deductions,
        reverseSeedRef.current
      );
    }
    return orderRef.current;
  }, [reverseMode, applyReverseCalculation]);

  const handleReverseTargetChange = (raw: string) => {
    // 只允许整数元，最多 8 位，杜绝老人误敲小数点或粘贴手机号
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 8);
    setTargetAmountInput(digitsOnly);
    setReverseLocked(true);
  };

  const handleReversePriceChange = (key: 'tier1' | 'tier2' | 'tier3', raw: string) => {
    const cleaned = raw.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 7);
    setReversePriceInputs((prev) => ({ ...prev, [key]: cleaned }));
    const trimmed = cleaned.trim();
    const num = Number(trimmed);
    if (!reverseLockedRef.current) {
      // 手改根数解除锁定后，改单价只按普通方式算金额，绝不覆盖手改根数
      setOrder((prev) => ({
        ...prev,
        prices: {
          ...prev.prices,
          [key]: trimmed === '' || !Number.isFinite(num) ? 0 : Math.max(0, num),
        },
      }));
    } else if (trimmed === '0' || (Number.isFinite(num) && num >= 100)) {
      setOrder((prev) => ({
        ...prev,
        prices: { ...prev.prices, [key]: num },
      }));
    }
  };

  const handleShuffleReverse = () => {
    if (!targetAmountInput.replace(/\D/g, '')) return;
    reverseSkipDebounceRef.current = true;
    setReverseLocked(true);
    setReverseSeed((prev) => ((Math.imul(prev, 1664525) + 1013904223) >>> 0) || 1);
  };

  React.useEffect(() => {
    if (aiInitialCounts) {
      baselineCountsRef.current = aiInitialCounts;
      baselinePricesRef.current = JSON.stringify(initialOrder.prices);
      baselineDedRef.current = JSON.stringify(initialOrder.deductions);
    }
  }, [aiInitialCounts, initialOrder.prices, initialOrder.deductions]);

  const reportOrderSession = React.useCallback((action: 'save' | 'export' | 'back' | 'switch' | 'next_photo') => {
    if (sessionReportedRef.current) return;
    const cur = orderRef.current;
    const base = baselineCountsRef.current;
    const editedDiameters: number[] = [];
    if (base) {
      for (const it of cur.items) {
        if ((it.count || 0) !== (base[it.diameter] || 0)) {
          editedDiameters.push(it.diameter);
        }
      }
    }
    sessionReportedRef.current = true;
    trackEvent('order_session', {
      source: cur.photoDataUrl ? 'photo' : 'manual',
      hasAiBaseline: Boolean(base),
      action,
      editedDiameters: editedDiameters.slice(0, 15),
      editedCount: editedDiameters.length,
      priceChanged: JSON.stringify(cur.prices) !== baselinePricesRef.current,
      deductionChanged: JSON.stringify(cur.deductions) !== baselineDedRef.current,
      usedPreview: usedPreviewRef.current,
      usedExport: usedExportRef.current,
      reRecognizeCount: reRecognizeCountRef.current,
      durationSec: Math.max(0, Math.round((Date.now() - sessionStartRef.current) / 1000)),
    });
  }, []);

  const pendingClearSuspectRef = React.useRef<Set<number>>(new Set());
  const stepClearTimersRef = React.useRef<Record<number, number>>({});

  const clearAllSuspectTimers = React.useCallback(() => {
    pendingClearSuspectRef.current.clear();
    Object.values(stepClearTimersRef.current).forEach((id) => window.clearTimeout(id));
    stepClearTimersRef.current = {};
  }, []);

  React.useEffect(() => {
    clearAllSuspectTimers();
    setLocalSuspects(aiSuspects);
    setLocalSuspectSuggestions(aiSuspectSuggestions);
    setLocalSuspectPriorities(aiSuspectPriorities);
  }, [aiSuspects, aiSuspectSuggestions, aiSuspectPriorities, clearAllSuspectTimers]);

  React.useEffect(() => {
    setLocalPaperVolumeChecks(aiPaperVolumeChecks);
    setDismissedVolumeWarning(false);
  }, [aiPaperVolumeChecks]);

  React.useEffect(() => {
    setLocalDateUncertain(aiDateUncertain);
  }, [aiDateUncertain]);

  /** 实时监测真实软键盘升降：解决安卓点键盘右上角“收起”不失焦导致底栏回不来，以及横竖屏旋转误判锁死底栏 */
  React.useEffect(() => {
    const checkViewport = () => {
      const curW = Math.round(window.visualViewport?.width || window.innerWidth);
      const curH = window.visualViewport?.height || window.innerHeight;

      // 屏幕宽度明显变化（旋转横竖屏或左右分屏）时重置高度基准
      if (Math.abs(curW - lastViewportWRef.current) > 40) {
        lastViewportWRef.current = curW;
        maxViewportHRef.current = curH;
        kbOpenRef.current = false;
        setKeyboardOpen(false);
        return;
      }

      const active = document.activeElement;
      const hasInputFocus =
        active instanceof HTMLElement &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);

      // 竖屏上下分屏/小窗模式（宽度不变但未聚焦任何输入框时高度骤降）：同步重置高度基准，绝不锁死底栏
      if (!hasInputFocus && !kbOpenRef.current && curH < maxViewportHRef.current) {
        maxViewportHRef.current = curH;
        return;
      }

      if (curH > maxViewportHRef.current) {
        maxViewportHRef.current = curH;
      }
      const isOpen = maxViewportHRef.current - curH > 120;
      const wasOpen = kbOpenRef.current;
      kbOpenRef.current = isOpen;
      setKeyboardOpen(isOpen);

      if (wasOpen && !isOpen) {
        setFocusedKey(null);
        setInputFocused(false);
        if (hasInputFocus && active instanceof HTMLElement) {
          active.blur();
        }
      }
    };

    window.visualViewport?.addEventListener('resize', checkViewport);
    window.addEventListener('resize', checkViewport);
    return () => {
      window.visualViewport?.removeEventListener('resize', checkViewport);
      window.removeEventListener('resize', checkViewport);
      if (savedTipTimerRef.current !== null) window.clearTimeout(savedTipTimerRef.current);
    };
  }, []);

  React.useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
      scrollTimersRef.current.forEach((id) => window.clearTimeout(id));
      clearAllSuspectTimers();
    };
  }, [clearAllSuspectTimers]);

  const clearSuspect = (diameter: number) => {
    pendingClearSuspectRef.current.delete(diameter);
    const tid = stepClearTimersRef.current[diameter];
    if (tid !== undefined) {
      window.clearTimeout(tid);
      delete stepClearTimersRef.current[diameter];
    }
    setLocalSuspects((prev) => {
      if (!prev[diameter]) return prev;
      const next = { ...prev };
      delete next[diameter];
      return next;
    });
    setLocalSuspectSuggestions((prev) => {
      if (prev[diameter] === undefined) return prev;
      const next = { ...prev };
      delete next[diameter];
      return next;
    });
    setLocalSuspectPriorities((prev) => {
      if (prev[diameter] === undefined) return prev;
      const next = { ...prev };
      delete next[diameter];
      return next;
    });
  };

  const applySuggestedCount = (idx: number, diameter: number, suggestedCount: number) => {
    unlockReverseIfNeeded();
    setOrder((prev) => {
      const next = [...prev.items];
      if (next[idx]) {
        next[idx] = { ...next[idx], count: Math.max(0, Math.round(suggestedCount)) };
      }
      return { ...prev, items: next };
    });
    clearSuspect(diameter);
  };

  // 按严重程度降序排列：优先定位写串径级/正字与方数共同打脸手写的行，轻微正字1笔差异排在后面
  const suspectDiametersList = useMemo(
    () =>
      Object.keys(localSuspects)
        .map(Number)
        .filter((d) => Number.isFinite(d))
        .sort((a, b) => {
          const pa = localSuspectPriorities[a] ?? 0;
          const pb = localSuspectPriorities[b] ?? 0;
          if (pa !== pb) return pb - pa;
          return a - b;
        }),
    [localSuspects, localSuspectPriorities]
  );

  const scrollToSuspectRow = (diameter: number) => {
    const el = document.querySelector(`[data-diameter="${diameter}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };

  /** 点击任意输入框时：自动全选、高亮当前行、隐藏底栏、并在软键盘弹出后将该行稳稳滚到屏幕正中央 */
  const handleInputFocus = (key: string, e: React.FocusEvent<HTMLInputElement>) => {
    if (blurTimerRef.current !== null) {
      window.clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    scrollTimersRef.current.forEach((id) => window.clearTimeout(id));
    scrollTimersRef.current = [];

    setFocusedKey(key);
    setInputFocused(true);

    const el = e.currentTarget;
    const rowEl = (el.closest('[data-edit-row]') as HTMLElement | null) || el;

    const selectTimer = window.setTimeout(() => {
      if (document.activeElement === el) {
        try {
          el.select();
        } catch {
          // 忽略部分 WebView 不支持 number 类型 select() 的情况
        }
      }
    }, 0);

    // 分别在键盘展开中(260ms)和完全展开后(460ms)把当前编辑行居中，防止被键盘挡住或页面乱跳
    const t1 = window.setTimeout(() => {
      if (document.activeElement === el) {
        rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 260);

    const t2 = window.setTimeout(() => {
      if (document.activeElement === el) {
        rowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 460);

    scrollTimersRef.current = [selectTimer, t1, t2];
  };

  const handleInputBlur = () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
    blurTimerRef.current = window.setTimeout(() => {
      setFocusedKey(null);
      setInputFocused(false);
      blurTimerRef.current = null;
    }, 150);
  };

  React.useEffect(() => {
    setOrder(initialOrder);
    if (initialOrder.photoDataUrl) setShowPhoto(true);
    if (prevOrderIdRef.current !== initialOrder.id) {
      prevOrderIdRef.current = initialOrder.id;
      const hasCount = initialOrder.items.some((x) => x.count > 0);
      wasExistingOrderRef.current = hasCount && !isRecognizing;
      // 打开已有历史单据时记录初始签名（未修改不白存）；新开/拍照单据置空签名以便识别完立刻自动保存
      lastSavedSigRef.current = wasExistingOrderRef.current ? buildOrderSig(initialOrder) : '';
      lastPersistedUpdatedAtRef.current = initialOrder.updatedAt;
      setAutoSaveState('idle');
    }
  }, [initialOrder, isRecognizing]);

  React.useEffect(() => {
    setLocalError(aiError);
  }, [aiError]);

  const aiBusy = isRecognizing || reRecognizing;

  React.useEffect(() => {
    if (!aiBusy) {
      setElapsedSec(0);
      return;
    }
    setElapsedSec(1);
    const timer = setInterval(() => setElapsedSec((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [aiBusy]);

  const isInt = Boolean(order.integerAmount);
  const fmtAmt = (n: number) => formatMoney(n, isInt);

  const calc = useMemo(() => calculateOrder(order), [order]);

  const paperVolumeWarnings = useMemo(
    () => (dismissedVolumeWarning ? [] : evaluatePaperVolumeWarnings(localPaperVolumeChecks, calc)),
    [dismissedVolumeWarning, localPaperVolumeChecks, calc]
  );

  const canAutoSave = (o: TimberOrder, totalCount: number) =>
    Boolean(o.customerName.trim()) && totalCount > 0 && isValidCalendarDate(o.date);

  /** 串行化写入：保证同一单据的自动保存、切后台保存、返回保存严格按顺序执行，仅在落盘成功后更新签名 */
  const enqueueAutoSave = React.useCallback(
    (snapshot: TimberOrder, sig: string): Promise<void> => {
      if (!onAutoSave || deletedRef.current) return Promise.resolve();
      const nextRun = saveChainRef.current
        .catch(() => {})
        .then(async () => {
          if (deletedRef.current || sig === lastSavedSigRef.current) return;
          setAutoSaveState('saving');
          const now = Date.now();
          await onAutoSave({ ...snapshot, note: '', updatedAt: now });
          lastSavedSigRef.current = sig;
          lastPersistedUpdatedAtRef.current = now;
          setAutoSaveState('saved');
        });
      saveChainRef.current = nextRun;
      return nextRun;
    },
    [onAutoSave]
  );

  /** 无感自动保存：选好客户且有根数后，改动停顿 0.7 秒自动存库并同步云端（按金额生成草稿关闭自动保存，需用户手动点保存/导出） */
  React.useEffect(() => {
    if (reverseMode) return;
    if (!onAutoSave || aiBusy || saving || exporting || deleting || deletedRef.current) return;
    if (!canAutoSave(order, calc.totalCount)) return;
    const sig = buildOrderSig(order);
    if (sig === lastSavedSigRef.current) return;

    const timer = setTimeout(() => {
      if (deletedRef.current) return;
      enqueueAutoSave(order, sig).catch(() => {
        setAutoSaveState('idle');
      });
    }, 700);

    return () => clearTimeout(timer);
  }, [reverseMode, order, calc.totalCount, aiBusy, saving, exporting, deleting, onAutoSave, enqueueAutoSave]);

  const activeSaveRef = React.useRef(false);
  activeSaveRef.current = saving || exporting || deleting;

  const handleAbortBusy = React.useCallback(() => {
    recognizeSeqRef.current += 1;
    setReRecognizing(false);
    if (isRecognizing && onCancelRecognize) {
      onCancelRecognize();
    }
  }, [isRecognizing, onCancelRecognize]);

  /** 切后台/切微信时若还有未落盘的改动，立刻排队落盘（按金额生成草稿不静默落盘） */
  React.useEffect(() => {
    const flushOnHide = () => {
      if (reverseMode) return;
      if (document.visibilityState !== 'hidden' || !onAutoSave || aiBusy || activeSaveRef.current) return;
      const cur = orderRef.current;
      const curCount = cur.items.reduce((s, it) => s + (Number(it.count) || 0), 0);
      if (!canAutoSave(cur, curCount)) return;
      const sig = buildOrderSig(cur);
      if (sig === lastSavedSigRef.current) return;
      enqueueAutoSave(cur, sig).catch(() => {
        setAutoSaveState('idle');
      });
    };
    document.addEventListener('visibilitychange', flushOnHide);
    return () => document.removeEventListener('visibilitychange', flushOnHide);
  }, [reverseMode, onAutoSave, aiBusy, enqueueAutoSave]);

  const handleBackClick = React.useCallback(async () => {
    // 正在主动保存 / 导出 / 切单期间锁定返回，避免异步落盘竞态丢改
    if (activeSaveRef.current) return;

    // 优先关闭弹出层与 AI 等待/报错全屏遮罩，绝不穿透直接丢单
    if (zoomPhoto) {
      setZoomPhoto(false);
      return;
    }
    if (previewOpen) {
      setPreviewOpen(false);
      return;
    }
    if (pickerOpen) {
      setPickerOpen(false);
      return;
    }
    if (aiBusy) {
      handleAbortBusy();
      return;
    }
    if (localError) {
      setLocalError('');
      return;
    }

    const cur = orderRef.current;
    const curCount = cur.items.reduce((s, it) => s + (Number(it.count) || 0), 0);

    // 按金额生成模式不静默自动保存：若已有生成内容且尚未手动保存，返回前弹窗确认防误丢
    if (reverseMode) {
      if (curCount > 0 && buildOrderSig(cur) !== lastSavedSigRef.current) {
        const discard = confirm(
          '这张生成的单子还没有保存，直接返回会丢失。\n点「取消」留下来点底部「仅保存」，点「确定」不保存直接返回。'
        );
        if (!discard) return;
      }
      reportOrderSession('back');
      onCancel();
      return;
    }

    // 已有历史单据如果被清零为 0 根，弹窗提醒避免静默丢弃修改
    if (wasExistingOrderRef.current && curCount === 0 && !aiBusy) {
      const discard = confirm(
        '这张已有单据的根数已被全部清零（0根）。\n点「确定」放弃本次清零直接返回，点「取消」留在当前页修改。'
      );
      if (!discard) return;
      onCancel();
      return;
    }

    // 若已有木头根数，但未选客户或日期无效，无法自动保存，返回前必须弹窗拦截防止误丢单
    if (!aiBusy && curCount > 0 && !canAutoSave(cur, curCount)) {
      const missingCustomer = !cur.customerName.trim();
      const discard = confirm(
        missingCustomer
          ? `这张单子已有 ${curCount} 根木头，但还没选客户姓名，直接返回会丢失这张单子。\n点「取消」留下来选客户，点「确定」放弃这张单子直接返回。`
          : '这张单子的进货日期无效，无法自动保存，直接返回会丢失本次修改。\n点「取消」留下来修正日期，点「确定」放弃修改直接返回。'
      );
      if (!discard) {
        if (missingCustomer) setPickerOpen(true);
        return;
      }
      onCancel();
      return;
    }

    // 异步落盘退出期间占用保存锁，禁止继续编辑或连点返回导致最后一次修改丢盘
    setSaving(true);
    try {
      // 先等待在途自动保存结束，再检查最新内容是否需要兜底保存
      try {
        await saveChainRef.current;
      } catch {
        // 稍后下方会重新尝试保存当前最新内容
      }

      const latestCur = orderRef.current;
      const latestCount = latestCur.items.reduce((s, it) => s + (Number(it.count) || 0), 0);
      if (onAutoSave && !aiBusy && !deletedRef.current && canAutoSave(latestCur, latestCount)) {
        const sig = buildOrderSig(latestCur);
        if (sig !== lastSavedSigRef.current) {
          try {
            await enqueueAutoSave(latestCur, sig);
          } catch (e) {
            alert(
              `自动保存失败：${e instanceof Error ? e.message : '请重试'}\n已为你留在当前页，请点「仅保存」重试。`
            );
            return;
          }
        }
      }
      reportOrderSession('back');
      onCancel();
    } finally {
      setSaving(false);
    }
  }, [
    zoomPhoto,
    previewOpen,
    pickerOpen,
    aiBusy,
    localError,
    handleAbortBusy,
    onAutoSave,
    enqueueAutoSave,
    onCancel,
    reportOrderSession,
    reverseMode,
  ]);

  // 监听来自 App.tsx 的安卓物理返回键 / 华为侧滑返回事件
  React.useEffect(() => {
    const onNativeBack = () => {
      handleBackClick();
    };
    window.addEventListener('yonghong:editor-back', onNativeBack);
    return () => window.removeEventListener('yonghong:editor-back', onNativeBack);
  }, [handleBackClick]);

  const unlockReverseIfNeeded = () => {
    if (!reverseMode) return;
    if (reverseTimerRef.current !== null) {
      window.clearTimeout(reverseTimerRef.current);
      reverseTimerRef.current = null;
    }
    if (reverseLockedRef.current) {
      reverseLockedRef.current = false;
      setReverseLocked(false);
      reverseErrorRef.current = '';
      setReverseError('');
      // 解锁时把输入框中当前显示的三档单价同步回写到 order.prices，杜绝删空/改小后界面与算账不一致
      const rawPrices = reversePricesRef.current;
      const parseUnlockedPrice = (s: string) => {
        const trimmed = s.trim();
        const n = Number(trimmed);
        return trimmed === '' || !Number.isFinite(n) ? 0 : Math.max(0, n);
      };
      const syncedPrices = {
        tier1: parseUnlockedPrice(rawPrices.tier1),
        tier2: parseUnlockedPrice(rawPrices.tier2),
        tier3: parseUnlockedPrice(rawPrices.tier3),
      };
      setOrder((prev) => {
        const next = { ...prev, prices: syncedPrices };
        orderRef.current = next;
        return next;
      });
    }
  };

  const updateCount = (idx: number, val: string) => {
    unlockReverseIfNeeded();
    const trimmed = val.trim();
    const num = Math.max(0, Math.round(Number(val) || 0));
    const curItem = orderRef.current.items[idx];
    const diameter = curItem?.diameter;
    const prevCount = curItem?.count || 0;
    if (diameter !== undefined && localSuspects[diameter]) {
      if (trimmed === '') {
        // 退格删空准备改数时保留黄框提醒，方便老人全程对照正字提示
        pendingClearSuspectRef.current.delete(diameter);
      } else if (num !== prevCount) {
        // 输入有效新值后标记待失焦清除，不打断当前输入对照
        pendingClearSuspectRef.current.add(diameter);
      }
    }
    setOrder((prev) => {
      const next = [...prev.items];
      next[idx] = { ...next[idx], count: num };
      return { ...prev, items: next };
    });
  };

  const stepCount = (idx: number, delta: number) => {
    unlockReverseIfNeeded();
    const curItem = orderRef.current.items[idx];
    const diameter = curItem?.diameter;
    const prevCount = curItem?.count || 0;
    const nextCount = Math.max(0, prevCount + delta);
    if (diameter !== undefined && nextCount !== prevCount && localSuspects[diameter]) {
      // 仅在根数真正变化后 800ms 停顿再清黄框，杜绝 0 根点减号误消及连点 +/- 时页面上跳点错行
      const oldTid = stepClearTimersRef.current[diameter];
      if (oldTid !== undefined) window.clearTimeout(oldTid);
      stepClearTimersRef.current[diameter] = window.setTimeout(() => {
        delete stepClearTimersRef.current[diameter];
        clearSuspect(diameter);
      }, 800);
    }
    setOrder((prev) => {
      const next = [...prev.items];
      next[idx] = { ...next[idx], count: Math.max(0, (next[idx].count || 0) + delta) };
      return { ...prev, items: next };
    });
  };

  const handleReRecognize = async () => {
    if (!order.photoDataUrl) return;
    const seq = ++recognizeSeqRef.current;
    const startedAt = Date.now();
    reRecognizeCountRef.current += 1;
    setReRecognizing(true);
    setLocalError('');
    try {
      const res = await recognizeTimberSheet(order.photoDataUrl, settings, { highRes: true });
      if (recognizeSeqRef.current !== seq) return;
      const nextCounts: Record<number, number> = {};
      for (const it of orderRef.current.items) {
        nextCounts[it.diameter] = res.counts[it.diameter] ?? 0;
      }
      const curBeforeApply = orderRef.current;
      const nextPrices = {
        tier1: res.prices?.tier1 ?? curBeforeApply.prices.tier1,
        tier2: res.prices?.tier2 ?? curBeforeApply.prices.tier2,
        tier3: res.prices?.tier3 ?? curBeforeApply.prices.tier3,
      };
      const nextDeductions = {
        ...curBeforeApply.deductions,
        handlingLabel: '归堆费',
        handlingMode: 'fixed' as const,
        handlingValue: res.handlingFixed !== undefined ? Math.abs(res.handlingFixed) : 0,
      };
      baselineCountsRef.current = nextCounts;
      baselinePricesRef.current = JSON.stringify(nextPrices);
      baselineDedRef.current = JSON.stringify(nextDeductions);
      clearAllSuspectTimers();
      setLocalSuspects(res.suspectDiameters || {});
      setLocalSuspectSuggestions(res.suspectSuggestions || {});
      setLocalSuspectPriorities(res.suspectPriorities || {});
      setLocalPaperVolumeChecks(res.paperVolumeChecks || []);
      setDismissedVolumeWarning(false);
      setLocalDateUncertain(Boolean(res.dateUncertain || !res.date));
      setOrder((prev) => ({
        ...prev,
        date: res.date || prev.date,
        items: prev.items.map((it) => ({
          ...it,
          count: res.counts[it.diameter] ?? 0,
        })),
        prices: nextPrices,
        deductions: nextDeductions,
      }));
      trackEvent('ai_recognize', {
        ok: true,
        isRetry: true,
        ms: Date.now() - startedAt,
        suspectCount: Object.keys(res.suspectDiameters || {}).length,
      });
    } catch (e) {
      if (recognizeSeqRef.current !== seq) return;
      setLocalError(e instanceof Error ? e.message : '识别失败');
      trackEvent('ai_recognize', {
        ok: false,
        isRetry: true,
        ms: Date.now() - startedAt,
      });
    } finally {
      if (recognizeSeqRef.current === seq) {
        setReRecognizing(false);
      }
    }
  };

  const stageText =
    elapsedSec <= 4
      ? '正在上传照片并读取手写数字...'
      : elapsedSec <= 12
        ? '正在逐行核对各径级根数与单价...'
        : elapsedSec <= 22
          ? '接口稍忙，AI 正在努力计算中...'
          : '响应较慢，可继续等待或点下方跳过手动填';

  const progressPct = Math.min(92, Math.round((elapsedSec / 25) * 92));

  const validateBeforeSave = (target: TimberOrder = orderRef.current): boolean => {
    if (reverseMode && reverseLockedRef.current) {
      const cleanTarget = reverseTargetRef.current.replace(/\D/g, '');
      const expectAmt = Number(cleanTarget);
      if (!cleanTarget || !Number.isInteger(expectAmt) || expectAmt <= 0) {
        alert('请先在最上方输入目标金额（例如 65262）');
        return false;
      }
      if (reverseStatusRef.current === 'typing') {
        alert('请先把三档单价填完整（至少 100 元/方，不计价填 0）');
        return false;
      }
      if (reverseStatusRef.current !== 'exact') {
        alert(reverseErrorRef.current || `当前条件凑不出正好 ¥${expectAmt}，请调整金额或单价`);
        return false;
      }
      const realAmt = calculateOrder(target).finalAmount;
      if (realAmt !== expectAmt) {
        alert(`当前实付金额（¥${realAmt}）与目标金额（¥${expectAmt}）不一致，请调整后再保存`);
        return false;
      }
    }
    if (!target.customerName.trim()) {
      alert('请先选择或填写客户姓名');
      setPickerOpen(true);
      return false;
    }
    if (!isValidCalendarDate(target.date)) {
      alert('进货日期无效，请重新选择正确的日期');
      return false;
    }
    const totalCnt = target.items.reduce((s, it) => s + (Number(it.count) || 0), 0);
    if (totalCnt <= 0) {
      return confirm('当前单子总根数是 0 根，确定要保存这张空单吗？\n（如果还没填数字，请点「取消」）');
    }
    return true;
  };

  const persistCurrentOrder = async (): Promise<TimberOrder | null> => {
    if (deletedRef.current) return null;
    const initial = flushPendingReverse();
    if (!validateBeforeSave(initial)) return null;
    // 先等在途自动保存结束，再基于最新快照把本次主动保存串入 saveChainRef 防止并发双写
    let savedResult: TimberOrder | null = null;
    const task = saveChainRef.current
      .catch(() => {})
      .then(async () => {
        if (deletedRef.current) return;
        const latest = orderRef.current;
        const sig = buildOrderSig(latest);
        if (sig !== lastSavedSigRef.current) {
          const now = Date.now();
          const updated: TimberOrder = { ...latest, note: '', updatedAt: now };
          await onSave(updated, false);
          lastSavedSigRef.current = sig;
          lastPersistedUpdatedAtRef.current = now;
          savedResult = updated;
        } else {
          savedResult = { ...latest, note: '', updatedAt: lastPersistedUpdatedAtRef.current };
        }
      });
    saveChainRef.current = task.catch(() => {});
    await task;
    if (!deletedRef.current) {
      setAutoSaveState('saved');
    }
    return savedResult;
  };

  const handleSaveOnly = async () => {
    setSaving(true);
    try {
      const saved = await persistCurrentOrder();
      if (!saved) return;
      setJustSaved(true);
      if (savedTipTimerRef.current !== null) window.clearTimeout(savedTipTimerRef.current);
      savedTipTimerRef.current = window.setTimeout(() => setJustSaved(false), 2000);
    } catch (e) {
      alert(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndExport = async () => {
    setExporting(true);
    try {
      const updated = await persistCurrentOrder();
      if (!updated) return;
      usedExportRef.current = true;
      setPreviewOpen(false);
      const res = await exportCustomerOrders({ name: updated.customerName }, [updated]);
      if (!res.canceled) {
        try {
          await onMarkExported?.([updated.id], { [updated.id]: updated.updatedAt });
        } catch {
          // 标记失败不影响已成功导出的流程
        }
        trackEvent('export_excel', { mode: 'editor_single', orderCount: 1, customerCount: 1 });
        if (!res.shared) {
          alert(`已导出 Excel：${res.savedPath}`);
        }
      }
    } catch (e) {
      alert(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
    }
  };

  const handleSwitchSibling = async (target: TimberOrder) => {
    if (aiBusy || saving || exporting || deleting || !onSwitchOrder) return;
    setSaving(true);
    try {
      const saved = await persistCurrentOrder();
      if (!saved) return;
      reportOrderSession('switch');
      onSwitchOrder(target);
    } catch (e) {
      alert(`保存当前单据失败，无法切换：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAndCaptureNext = async () => {
    if (aiBusy || saving || exporting || deleting || !onCaptureNext) return;
    setSaving(true);
    try {
      const saved = await persistCurrentOrder();
      if (!saved) return;
      reportOrderSession('next_photo');
      onCaptureNext();
    } catch (e) {
      alert(`保存当前单据失败，请重试：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrentOrder = async () => {
    if (aiBusy || saving || exporting || deleting || !onDelete) return;
    const cur = orderRef.current;
    const confirmMsg = cur.reportedMonth
      ? `⚠️ 这张单子已标记为「${cur.reportedMonth} 已报账」，确定真的要删除吗？\n删除后本地和云端都会彻底清除，无法恢复。`
      : '确定不要 / 删除这张检码单吗？\n删除后不会留在账本里（云端也会同步清除）。';
    if (!confirm(confirmMsg)) return;

    // 先置删除标记并中止在途识别，等在途自动保存队列结清后再删，彻底杜绝删完又被自动保存复活
    deletedRef.current = true;
    setDeleting(true);
    recognizeSeqRef.current += 1;
    setReRecognizing(false);
    onCancelRecognize?.();
    try {
      await saveChainRef.current.catch(() => {});
      await onDelete(cur.id);
    } catch (e) {
      deletedRef.current = false;
      setDeleting(false);
      alert(`删除失败，请重试：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const siblingIdx = useMemo(
    () => siblingOrders.findIndex((o) => o.id === order.id),
    [siblingOrders, order.id]
  );
  const hasSiblings =
    !reverseMode && siblingOrders.length >= 2 && siblingIdx >= 0 && Boolean(onSwitchOrder);

  const tierGroups = [
    {
      key: 'tier1' as const,
      title: '小材 (4 ~ 8 cm)',
      indices: [0, 1, 2],
      vol: calc.tier1Volume,
      amt: calc.tier1Amount,
    },
    {
      key: 'tier2' as const,
      title: '中材 (10 ~ 12 cm)',
      indices: [3, 4],
      vol: calc.tier2Volume,
      amt: calc.tier2Amount,
    },
    {
      key: 'tier3' as const,
      title: '大材 (14 ~ 32 cm)',
      indices: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
      vol: calc.tier3Volume,
      amt: calc.tier3Amount,
    },
  ];

  return (
    <div className={`min-h-screen bg-slate-50 ${inputFocused || keyboardOpen ? 'pb-72' : 'pb-28'}`}>
      {/* 顶部栏 */}
      <div className="sticky top-0 z-30 bg-emerald-700 text-white shadow-md">
        <div className="flex items-center justify-between px-3 py-3">
          <button
            type="button"
            onClick={handleBackClick}
            className="flex items-center gap-1 px-2 py-1 rounded-lg active:bg-emerald-800 text-sm font-medium"
          >
            <ArrowLeft className="w-5 h-5" />
            返回
          </button>
          <div className="text-center min-w-0">
            <div className="font-bold text-base truncate leading-tight">
              {reverseMode ? '按金额生成单子' : '核对检码单'}
            </div>
            {!reverseMode && autoSaveState === 'saving' && (
              <div className="text-[10px] text-emerald-200">正在自动保存...</div>
            )}
            {!reverseMode && autoSaveState === 'saved' && (
              <div className="text-[10px] text-emerald-200">已自动保存 ✓</div>
            )}
          </div>
          <button
            type="button"
            disabled={saving || exporting || deleting}
            onClick={() => setPickerOpen(true)}
            className="flex items-center gap-1 px-2.5 py-1 bg-emerald-600 rounded-lg text-xs font-semibold disabled:opacity-50"
          >
            <UserCheck className="w-4 h-4" />
            {order.customerName || '选客户'}
          </button>
        </div>

        {/* 实时汇总条 */}
        <div className="grid grid-cols-4 bg-emerald-800/80 px-2 py-2 text-center border-t border-emerald-600/40">
          <div>
            <div className="text-[10px] text-emerald-200">总根数</div>
            <div className="text-sm font-bold">{calc.totalCount} 根</div>
          </div>
          <div>
            <div className="text-[10px] text-emerald-200">总方数</div>
            <div className="text-sm font-bold">{formatVolume(calc.totalVolume)}</div>
          </div>
          <div>
            <div className="text-[10px] text-emerald-200">10cm以上</div>
            <div className="text-sm font-bold text-emerald-100">
              {formatVolume(calc.volume10Plus)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-emerald-200">实付总值</div>
            <div className="text-sm font-extrabold text-amber-300">
              ¥{fmtAmt(calc.finalAmount)}
            </div>
          </div>
        </div>

        {/* 同客户有多张单据时自动显示极简翻页条，1 张单时隐藏不占空间 */}
        {hasSiblings && (
          <div className="bg-emerald-900/75 px-3 py-1.5 flex items-center justify-between text-xs border-t border-emerald-600/30">
            <button
              type="button"
              disabled={aiBusy || saving || exporting || deleting || siblingIdx <= 0}
              onClick={() => handleSwitchSibling(siblingOrders[siblingIdx - 1])}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg bg-white/10 active:bg-white/20 disabled:opacity-35 font-semibold"
            >
              <ChevronLeft className="w-4 h-4" />
              上一张
            </button>
            <span className="text-emerald-100 font-semibold">
              第 {siblingIdx + 1}/{siblingOrders.length} 张 · {order.date}
            </span>
            <button
              type="button"
              disabled={aiBusy || saving || exporting || deleting || siblingIdx >= siblingOrders.length - 1}
              onClick={() => handleSwitchSibling(siblingOrders[siblingIdx + 1])}
              className="flex items-center gap-0.5 px-2 py-1 rounded-lg bg-white/10 active:bg-white/20 disabled:opacity-35 font-semibold"
            >
              下一张
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      {/* 屏幕正中央 AI 识别等待弹窗（识别完自动消失，不再露出满屏 0 让人误以为软件坏了） */}
      {aiBusy && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-6">
          <div className="w-full max-w-xs bg-white rounded-3xl p-6 shadow-2xl text-center space-y-4">
            <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-50 border border-emerald-100 flex items-center justify-center">
              <Loader2 className="w-9 h-9 text-emerald-600 animate-spin" />
            </div>
            <div>
              <div className="text-lg font-extrabold text-slate-900">AI 正在识别手写单</div>
              <div className="text-xs text-slate-500 mt-1">{stageText}</div>
            </div>
            <div className="space-y-1.5">
              <div className="text-3xl font-extrabold text-emerald-700 tabular-nums">
                {elapsedSec}
                <span className="text-sm font-bold text-slate-400 ml-1">秒</span>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-700"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div className="text-[11px] text-slate-400">一般 5~15 秒完成，请稍候</div>
            </div>
            <button
              type="button"
              onClick={handleAbortBusy}
              className="w-full py-2.5 bg-slate-100 active:bg-slate-200 text-slate-600 rounded-xl text-xs font-bold"
            >
              跳过等待，先手动填写
            </button>
          </div>
        </div>
      )}

      {/* 屏幕正中央识别失败弹窗（避免顶部报错被滑走看不见） */}
      {!aiBusy && localError && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-6">
          <div className="w-full max-w-xs bg-white rounded-3xl p-5 shadow-2xl space-y-4">
            <div className="text-base font-extrabold text-amber-800 text-center">
              本次 AI 识别未成功
            </div>
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 leading-relaxed break-words">
              {localError}
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setLocalError('')}
                className="py-2.5 bg-slate-100 active:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold"
              >
                自己手动填
              </button>
              <button
                type="button"
                onClick={() => {
                  setLocalError('');
                  handleReRecognize();
                }}
                className="py-2.5 bg-emerald-600 active:bg-emerald-700 text-white rounded-xl text-xs font-bold"
              >
                重新识别
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 核对页顶部：纸面总方数对账预警（补齐漏行后自动消失，防整行漏读 0 标黄） */}
      {!reverseMode && !aiBusy && paperVolumeWarnings.length > 0 && (
        <div className="mx-3 mt-3 bg-rose-50 border border-rose-300 rounded-2xl px-3.5 py-2.5 flex items-start justify-between gap-2 shadow-xs">
          <div className="space-y-1 text-xs text-rose-900 font-bold leading-snug">
            {paperVolumeWarnings.map((w, idx) => (
              <div key={`${w.scope}_${idx}`}>⚠ {w.message}</div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setDismissedVolumeWarning(true)}
            className="shrink-0 px-2 py-1 bg-white/80 active:bg-rose-100 border border-rose-200 text-rose-800 rounded-lg text-[11px] font-extrabold"
          >
            知道了
          </button>
        </div>
      )}

      {/* 核对页顶部正字/方数不一致汇总提醒（非 sticky 防顶栏过高，仅在存在对不上时出现） */}
      {!reverseMode && !aiBusy && suspectDiametersList.length > 0 && (
        <button
          type="button"
          onClick={() => scrollToSuspectRow(suspectDiametersList[0])}
          className="mx-3 mt-3 w-[calc(100%-1.5rem)] text-left bg-amber-50 active:bg-amber-100 border border-amber-300 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 shadow-xs"
        >
          <div className="text-xs text-amber-900 font-bold leading-snug">
            ⚠ 有 {suspectDiametersList.length} 处（
            {suspectDiametersList.map((d) => `${d}cm`).join('、')}
            ）与正字或纸上方数对不上，请核对下方标黄行
          </div>
          <span className="shrink-0 px-2 py-1 bg-amber-200/80 text-amber-950 rounded-lg text-[11px] font-extrabold">
            去核对 ↓
          </span>
        </button>
      )}

      {/* 原图对照区 */}
      {order.photoDataUrl && (
        <div className="mx-3 mt-3 bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden">
          <div className="flex items-center justify-between px-3.5 py-2.5 bg-slate-50 border-b border-slate-100">
            <button
              type="button"
              onClick={() => setShowPhoto((v) => !v)}
              className="flex items-center gap-1.5 text-sm font-bold text-slate-700"
            >
              <ImageIcon className="w-4 h-4 text-emerald-600" />
              手写单原图对照
              {showPhoto ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={aiBusy || saving || exporting || deleting}
                onClick={handleReRecognize}
                className="flex items-center gap-1 px-2.5 py-1 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-semibold disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                重识
              </button>
              <button
                type="button"
                onClick={() => setZoomPhoto(true)}
                className="flex items-center gap-1 px-2.5 py-1 bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold"
              >
                <ZoomIn className="w-3.5 h-3.5" />
                放大
              </button>
            </div>
          </div>
          {showPhoto && (
            <div
              onClick={() => setZoomPhoto(true)}
              className="max-h-56 overflow-y-auto bg-slate-900 flex justify-center cursor-pointer"
            >
              <img src={order.photoDataUrl} alt="手写单原图" className="w-full object-contain" />
            </div>
          )}
        </div>
      )}

      {/* 按金额生成控制卡（仅按金额生成模式展示：极简一套输入，不重复堆叠） */}
      {reverseMode && (
        <div className="mx-3 mt-3 bg-white rounded-2xl shadow-xs border-2 border-emerald-200 p-3.5 space-y-3">
          {/* 目标总金额（整数元）+ 换一批 */}
          <div data-edit-row="true" className="scroll-mt-28 space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-sm font-extrabold text-slate-800">
                目标总金额（元）
              </label>
              <button
                type="button"
                disabled={!targetAmountInput || saving || exporting || deleting}
                onClick={handleShuffleReverse}
                className="px-3 py-1.5 bg-emerald-50 active:bg-emerald-100 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold flex items-center gap-1 disabled:opacity-40"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                换一批
              </button>
            </div>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={targetAmountInput}
              placeholder="输入整数金额，例如 65262"
              onFocus={(e) => handleInputFocus('reverse-target', e)}
              onBlur={handleInputBlur}
              onChange={(e) => handleReverseTargetChange(e.target.value)}
              className={`w-full px-3.5 py-3 rounded-xl border-2 text-2xl font-extrabold tracking-wide text-emerald-900 bg-emerald-50/40 placeholder:text-base placeholder:font-medium placeholder:text-slate-400 focus:outline-none ${
                focusedKey === 'reverse-target'
                  ? 'border-emerald-600 bg-white ring-2 ring-emerald-200'
                  : 'border-emerald-200'
              }`}
            />
          </div>

          {/* 唯一一套三档单价（改完后 4-32 根数自动重算） */}
          <div data-edit-row="true" className="scroll-mt-28 space-y-1.5">
            <div className="text-xs font-bold text-slate-600">
              三档单价（元/方，可点数字修改）
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { key: 'tier1' as const, label: '小材(4-8)' },
                  { key: 'tier2' as const, label: '中材(10-12)' },
                  { key: 'tier3' as const, label: '大材(14以上)' },
                ] as const
              ).map((t) => {
                const priceKey = `reverse-price-${t.key}`;
                const isPriceFocused = focusedKey === priceKey;
                return (
                  <div
                    key={t.key}
                    className={`p-2 rounded-xl bg-slate-50 border transition-colors ${
                      isPriceFocused
                        ? 'border-emerald-600 bg-white ring-2 ring-emerald-200'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-slate-600 text-center mb-1">
                      {t.label}
                    </div>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={reversePriceInputs[t.key]}
                      placeholder="0"
                      onFocus={(e) => handleInputFocus(priceKey, e)}
                      onBlur={handleInputBlur}
                      onChange={(e) => handleReversePriceChange(t.key, e.target.value)}
                      className="w-full py-1.5 px-1 bg-white border border-slate-200 rounded-lg text-center font-extrabold text-emerald-800 text-base focus:outline-none"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* 极简单行状态提示 */}
          {!reverseLocked ? (
            <div className="px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-xs font-semibold text-blue-800">
              已手动微调根数（改单价不再覆盖；改上方金额或点「换一批」可重算）
            </div>
          ) : reverseStatus === 'exact' ? (
            <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-800">
              ✓ 已算好，实付正好 ¥{fmtAmt(calc.finalAmount)}（共 {calc.totalCount} 根 · {formatVolume(calc.totalVolume)} 方）
            </div>
          ) : reverseStatus === 'error' ? (
            <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">
              ⚠ {reverseError}
            </div>
          ) : reverseStatus === 'typing' ? (
            <div className="px-3 py-2 rounded-xl bg-slate-100 text-xs font-medium text-slate-600">
              {reverseError || '输入完成后自动重算...'}
            </div>
          ) : (
            <div className="px-3 py-2 rounded-xl bg-slate-50 text-xs text-slate-500">
              输入上方总金额，下面会自动配好 4-32 各规格根数
            </div>
          )}
        </div>
      )}

      {/* 基本信息卡片（已移除备注栏） */}
      <div className="mx-3 mt-3 bg-white rounded-2xl shadow-xs border border-slate-200 p-3.5">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">客户姓名与电话</label>
            <button
              type="button"
              onClick={() => setPickerOpen(true)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-left text-sm font-bold text-slate-900 truncate"
            >
              {order.customerName ? (
                <>
                  {order.customerName}
                  {order.customerPhone ? (
                    <span className="block text-[11px] font-normal text-slate-500">
                      {order.customerPhone}
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-red-500">点击选择客户 *</span>
              )}
            </button>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">进货日期</label>
            <input
              type="date"
              value={order.date}
              onChange={(e) => {
                setLocalDateUncertain(false);
                setOrder({ ...order, date: e.target.value });
              }}
              className={`w-full px-3 py-2.5 rounded-xl text-sm font-semibold text-slate-900 border ${
                localDateUncertain
                  ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-200'
                  : 'bg-slate-50 border-slate-200'
              }`}
            />
            {localDateUncertain && (
              <div className="mt-1 text-[11px] font-semibold text-amber-700">
                ⚠ 未认出纸上日期，请核对
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 三档径级明细表（单价已统一集中移到底部汇总卡片下方，便于一次修改） */}
      <fieldset
        disabled={aiBusy || saving || exporting || deleting}
        className="mx-3 mt-3 space-y-3 disabled:opacity-60"
      >
        {tierGroups.map((group) => (
          <div
            key={group.key}
            className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden"
          >
            {/* 简洁的单行档位标题栏 */}
            <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="text-sm font-bold text-slate-800">{group.title}</div>
              <div className="text-xs text-slate-500 shrink-0">
                小计 <span className="font-bold text-slate-800">{formatVolume(group.vol)}</span> 方 ·{' '}
                <span className="font-bold text-emerald-700">¥{fmtAmt(group.amt)}</span>
              </div>
            </div>

            {/* 径级行 */}
            <div className="divide-y divide-slate-100">
              {group.indices.map((idx) => {
                const item = order.items[idx];
                const vol = calc.rowVolumes[idx];
                const rowKey = `row-${item.diameter}`;
                const isRowFocused = focusedKey === rowKey;
                const suspectMsg = localSuspects[item.diameter];

                return (
                  <div
                    key={item.diameter}
                    data-edit-row="true"
                    data-diameter={item.diameter}
                    className={`scroll-mt-28 px-3.5 py-2 transition-colors ${
                      isRowFocused
                        ? 'bg-emerald-50 ring-2 ring-inset ring-emerald-500'
                        : suspectMsg
                          ? 'bg-amber-50 border-l-4 border-l-amber-400'
                          : item.count > 0
                            ? 'bg-emerald-50/40'
                            : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <div className="w-24">
                        <span
                          className={`inline-block w-11 font-extrabold text-base ${
                            isRowFocused ? 'text-emerald-800' : 'text-slate-900'
                          }`}
                        >
                          {item.diameter}
                        </span>
                        <span className="text-[11px] text-slate-400">{item.unitVolume}</span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => stepCount(idx, -1)}
                          className="w-8 h-8 rounded-lg bg-slate-100 active:bg-slate-200 font-bold text-slate-600 text-lg flex items-center justify-center"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          inputMode="numeric"
                          value={item.count === 0 ? '' : item.count}
                          placeholder="0"
                          onFocus={(e) => handleInputFocus(rowKey, e)}
                          onBlur={() => {
                            handleInputBlur();
                            if (pendingClearSuspectRef.current.has(item.diameter)) {
                              clearSuspect(item.diameter);
                            }
                          }}
                          onChange={(e) => updateCount(idx, e.target.value)}
                          className={`w-16 h-9 text-center rounded-lg border text-base font-bold transition-colors ${
                            isRowFocused
                              ? 'border-emerald-600 bg-white text-emerald-950 ring-2 ring-emerald-200'
                              : suspectMsg
                                ? 'border-amber-400 bg-white text-amber-900'
                                : item.count > 0
                                  ? 'border-emerald-400 bg-white text-emerald-900'
                                  : 'border-slate-200 bg-slate-50 text-slate-500'
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => stepCount(idx, 1)}
                          className="w-8 h-8 rounded-lg bg-slate-100 active:bg-slate-200 font-bold text-slate-600 text-lg flex items-center justify-center"
                        >
                          +
                        </button>
                      </div>

                      <div className="w-20 text-right">
                        <div className="text-sm font-bold text-slate-800">
                          {vol > 0 ? formatVolume(vol) : '-'}
                        </div>
                        <div className="text-[10px] text-slate-400">方</div>
                      </div>
                    </div>

                    {suspectMsg && (
                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-800 bg-amber-100/70 rounded-lg px-2 py-1">
                        <span>⚠ {suspectMsg}</span>
                        <div className="shrink-0 flex items-center gap-1.5">
                          {localSuspectSuggestions[item.diameter] !== undefined &&
                            localSuspectSuggestions[item.diameter] !== item.count && (
                              <button
                                type="button"
                                onClick={() =>
                                  applySuggestedCount(
                                    idx,
                                    item.diameter,
                                    localSuspectSuggestions[item.diameter]
                                  )
                                }
                                className="px-1.5 py-0.5 bg-amber-600 text-white rounded font-semibold active:bg-amber-700"
                              >
                                改为{localSuspectSuggestions[item.diameter]}根
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => clearSuspect(item.diameter)}
                            className="px-1.5 py-0.5 bg-white text-amber-800 border border-amber-300 rounded font-semibold active:bg-amber-50"
                          >
                            确认无误
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </fieldset>

      {/* 底部统计与扣费结算卡片 */}
      <fieldset
        disabled={aiBusy || saving || exporting || deleting}
        className="mx-3 mt-3 bg-white rounded-2xl shadow-xs border border-slate-200 p-3.5 space-y-3.5 disabled:opacity-60"
      >
        {/* 专门的醒目统计数字区：总根数、14cm以上占比、总方数、10cm以上方数 + 三档分项方数 */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-100">
            <div className="text-xs text-emerald-700 font-medium">总根数（共几根木头）</div>
            <div className="text-xl font-extrabold text-emerald-900 mt-0.5">
              {calc.totalCount} <span className="text-xs font-bold">根</span>
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-100">
            <div className="text-xs text-blue-700 font-medium">14cm以上占比</div>
            <div className="text-xl font-extrabold text-blue-900 mt-0.5">
              {roundTo(calc.ratio14Plus * 100, 2).toFixed(2)}%
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="text-xs text-slate-500">总方数</div>
            <div className="text-base font-extrabold text-slate-900 mt-0.5">
              {formatVolume(calc.totalVolume)} 方
            </div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="text-xs text-slate-500">10cm以上方数</div>
            <div className="text-base font-extrabold text-slate-900 mt-0.5">
              {formatVolume(calc.volume10Plus)} 方
            </div>
          </div>
        </div>

        {/* 三档分项方数：4-8、10-12、14以上 */}
        <div className="grid grid-cols-3 gap-2">
          <div className="p-2 rounded-xl bg-slate-50 border border-slate-200/80 text-center">
            <div className="text-[11px] text-slate-500">4-8cm</div>
            <div className="text-sm font-extrabold text-slate-900 mt-0.5">
              {formatVolume(calc.tier1Volume)} 方
            </div>
          </div>
          <div className="p-2 rounded-xl bg-slate-50 border border-slate-200/80 text-center">
            <div className="text-[11px] text-slate-500">10-12cm</div>
            <div className="text-sm font-extrabold text-slate-900 mt-0.5">
              {formatVolume(calc.tier2Volume)} 方
            </div>
          </div>
          <div className="p-2 rounded-xl bg-slate-50 border border-slate-200/80 text-center">
            <div className="text-[11px] text-slate-500">14cm以上</div>
            <div className="text-sm font-extrabold text-slate-900 mt-0.5">
              {formatVolume(calc.tier3Volume)} 方
            </div>
          </div>
        </div>

        {/* 三档单价集中修改区（普通模式显示；按金额生成模式已在顶部放唯一一套单价，此处隐藏不重复） */}
        {!reverseMode && (
          <div
            data-edit-row="true"
            className="scroll-mt-28 p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-200/80 space-y-2"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-900">三档单价设置（元/方）</span>
              <span className="text-[11px] text-emerald-700">点击数字直接修改</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { key: 'tier1' as const, label: '小材(4-8)', amt: calc.tier1Amount },
                  { key: 'tier2' as const, label: '中材(10-12)', amt: calc.tier2Amount },
                  { key: 'tier3' as const, label: '大材(14以上)', amt: calc.tier3Amount },
                ] as const
              ).map((t) => {
                const priceKey = `price-${t.key}`;
                const isPriceFocused = focusedKey === priceKey;
                return (
                  <div
                    key={t.key}
                    className={`p-2 rounded-xl bg-white border transition-colors ${
                      isPriceFocused
                        ? 'border-emerald-600 ring-2 ring-emerald-200'
                        : 'border-emerald-200'
                    }`}
                  >
                    <div className="text-[11px] font-semibold text-slate-600 text-center mb-1">
                      {t.label}
                    </div>
                    <input
                      type="number"
                      inputMode="decimal"
                      value={order.prices[t.key] || ''}
                      placeholder="0"
                      onFocus={(e) => handleInputFocus(priceKey, e)}
                      onBlur={handleInputBlur}
                      onChange={(e) => {
                        const v = Number(e.target.value) || 0;
                        setOrder((prev) => ({
                          ...prev,
                          prices: { ...prev.prices, [t.key]: v },
                        }));
                      }}
                      className="w-full py-1.5 px-1 bg-slate-50 border border-slate-200 rounded-lg text-center font-extrabold text-emerald-800 text-base"
                    />
                    <div className="text-[10px] text-emerald-700 font-bold text-center mt-1 truncate">
                      ¥{fmtAmt(t.amt)}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-sm pt-1 border-t border-slate-100">
          <span className="text-slate-600 font-semibold">木材小计</span>
          <span className="font-extrabold text-slate-900 text-base">
            ¥{fmtAmt(calc.woodTotalAmount)}
          </span>
        </div>

        {/* 扣费1：归堆费（默认按方，保留按方/固定金额切换，重复点击当前模式不清零） */}
        <div data-edit-row="true" className="scroll-mt-28 p-2.5 bg-slate-50 rounded-xl space-y-2">
          <div className="flex items-center justify-between gap-2">
            <input
              type="text"
              value={order.deductions.handlingLabel}
              onFocus={(e) => handleInputFocus('handling-label', e)}
              onBlur={handleInputBlur}
              onChange={(e) =>
                setOrder({
                  ...order,
                  deductions: { ...order.deductions, handlingLabel: e.target.value },
                })
              }
              className="w-24 px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-bold"
            />
            <div className="flex rounded-lg overflow-hidden border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => {
                  if (order.deductions.handlingMode === 'per_cubic') return;
                  setOrder({
                    ...order,
                    deductions: {
                      ...order.deductions,
                      handlingMode: 'per_cubic',
                      handlingValue: Math.abs(settings.defaultHandlingRate),
                    },
                  });
                }}
                className={`px-2.5 py-1 font-medium ${
                  order.deductions.handlingMode === 'per_cubic'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white text-slate-600'
                }`}
              >
                按方
              </button>
              <button
                type="button"
                onClick={() => {
                  if (order.deductions.handlingMode === 'fixed') return;
                  setOrder({
                    ...order,
                    deductions: {
                      ...order.deductions,
                      handlingMode: 'fixed',
                      handlingValue: 0,
                    },
                  });
                }}
                className={`px-2.5 py-1 font-medium ${
                  order.deductions.handlingMode === 'fixed'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white text-slate-600'
                }`}
              >
                固定金额
              </button>
            </div>
            <span className="text-sm font-extrabold text-rose-600">
              {fmtAmt(calc.handlingAmount)}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span>
              {order.deductions.handlingMode === 'per_cubic'
                ? '每方扣款(填正数):'
                : '扣款金额(填正数):'}
            </span>
            <input
              type="number"
              inputMode="decimal"
              value={Math.abs(order.deductions.handlingValue) || ''}
              placeholder="0"
              onFocus={(e) => handleInputFocus('handling-val', e)}
              onBlur={handleInputBlur}
              onChange={(e) =>
                setOrder({
                  ...order,
                  deductions: {
                    ...order.deductions,
                    handlingValue: Math.abs(Number(e.target.value) || 0),
                  },
                })
              }
              className="w-24 px-2 py-1 bg-white border border-slate-200 rounded-lg text-right font-bold"
            />
            <span>元</span>
          </div>
        </div>

        {/* 扣费2：烂木头（默认按根，保留按根/固定金额切换，重复点击当前模式不清零） */}
        <div data-edit-row="true" className="scroll-mt-28 p-2.5 bg-slate-50 rounded-xl space-y-2">
          <div className="flex items-center justify-between gap-2">
            <input
              type="text"
              value={order.deductions.rotLabel}
              onFocus={(e) => handleInputFocus('rot-label', e)}
              onBlur={handleInputBlur}
              onChange={(e) =>
                setOrder({
                  ...order,
                  deductions: { ...order.deductions, rotLabel: e.target.value },
                })
              }
              className="w-24 px-2 py-1 bg-white border border-slate-200 rounded-lg text-xs font-bold"
            />
            <div className="flex rounded-lg overflow-hidden border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => {
                  if (order.deductions.rotMode === 'per_piece') return;
                  setOrder({
                    ...order,
                    deductions: { ...order.deductions, rotMode: 'per_piece' },
                  });
                }}
                className={`px-2.5 py-1 font-medium ${
                  order.deductions.rotMode === 'per_piece'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white text-slate-600'
                }`}
              >
                按根
              </button>
              <button
                type="button"
                onClick={() => {
                  if (order.deductions.rotMode === 'fixed') return;
                  setOrder({
                    ...order,
                    deductions: { ...order.deductions, rotMode: 'fixed' },
                  });
                }}
                className={`px-2.5 py-1 font-medium ${
                  order.deductions.rotMode === 'fixed'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-white text-slate-600'
                }`}
              >
                固定金额
              </button>
            </div>
            <span className="text-sm font-extrabold text-rose-600">
              {fmtAmt(calc.rotAmount)}
            </span>
          </div>

          {order.deductions.rotMode === 'per_piece' ? (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span>根数:</span>
              <input
                type="number"
                inputMode="numeric"
                value={order.deductions.rotCount || ''}
                placeholder="0"
                onFocus={(e) => handleInputFocus('rot-count', e)}
                onBlur={handleInputBlur}
                onChange={(e) =>
                  setOrder({
                    ...order,
                    deductions: {
                      ...order.deductions,
                      rotCount: Math.max(0, Math.round(Number(e.target.value) || 0)),
                    },
                  })
                }
                className="w-16 px-2 py-1 bg-white border border-slate-200 rounded-lg text-center font-bold"
              />
              <span>× 单价:</span>
              <input
                type="number"
                inputMode="decimal"
                value={Math.abs(order.deductions.rotUnitPrice) || ''}
                placeholder="25"
                onFocus={(e) => handleInputFocus('rot-price', e)}
                onBlur={handleInputBlur}
                onChange={(e) =>
                  setOrder({
                    ...order,
                    deductions: {
                      ...order.deductions,
                      rotUnitPrice: Math.abs(Number(e.target.value) || 0),
                    },
                  })
                }
                className="w-16 px-2 py-1 bg-white border border-slate-200 rounded-lg text-center font-bold"
              />
              <span>元/根</span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-xs text-slate-600">
              <span>扣款金额(填正数):</span>
              <input
                type="number"
                inputMode="decimal"
                value={Math.abs(order.deductions.rotFixedAmount) || ''}
                placeholder="0"
                onFocus={(e) => handleInputFocus('rot-fixed', e)}
                onBlur={handleInputBlur}
                onChange={(e) =>
                  setOrder({
                    ...order,
                    deductions: {
                      ...order.deductions,
                      rotFixedAmount: Math.abs(Number(e.target.value) || 0),
                    },
                  })
                }
                className="w-24 px-2 py-1 bg-white border border-slate-200 rounded-lg text-right font-bold"
              />
              <span>元</span>
            </div>
          )}
        </div>

        {/* 实付总值高亮展示 */}
        <div className="pt-2 border-t border-slate-200 space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-slate-700">实付总值（四舍五入）</span>
            <span className="text-2xl font-extrabold text-emerald-700">
              ¥{fmtAmt(calc.finalAmount)}
            </span>
          </div>
          {reverseMode &&
            reverseLocked &&
            reverseStatus === 'exact' &&
            (calc.handlingAmount < 0 || calc.rotAmount < 0) && (
              <div className="text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5">
                已自动多配木头抵消扣费，最终实付仍保持 ¥{fmtAmt(calc.finalAmount)}
              </div>
            )}
        </div>
      </fieldset>

      {/* 页面最末尾：顺手连拍下一张 + 克制的删除当前单子入口（不挤占底部固定 3 按钮，防止误触） */}
      {(onCaptureNext || onDelete) && (
        <div className="mx-3 mt-3 space-y-2.5">
          {onCaptureNext && (
            <button
              type="button"
              disabled={aiBusy || saving || exporting || deleting}
              onClick={handleSaveAndCaptureNext}
              className="w-full py-3.5 bg-white active:bg-emerald-50 border-2 border-dashed border-emerald-400 text-emerald-800 font-extrabold rounded-2xl text-sm flex items-center justify-center gap-2 shadow-2xs disabled:opacity-50"
            >
              <Camera className="w-5 h-5 text-emerald-600" />
              保存并拍下一张
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              disabled={aiBusy || saving || exporting || deleting}
              onClick={handleDeleteCurrentOrder}
              className="w-full py-3 bg-white active:bg-rose-50 border border-rose-200 text-rose-600 font-bold rounded-2xl text-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Trash2 className="w-4 h-4" />
              {deleting ? '正在删除...' : '删除这张单子'}
            </button>
          )}
        </div>
      )}

      {/* 底部操作栏：仅在真实软键盘弹起时隐藏，点键盘收起箭头瞬间 0 秒恢复 */}
      {!keyboardOpen && (
        <div className="fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 px-3 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] grid grid-cols-3 gap-2 shadow-lg">
          <button
            type="button"
            disabled={aiBusy || saving || exporting || deleting}
            onClick={handleSaveOnly}
            className={`py-3 font-bold rounded-xl text-xs sm:text-sm flex items-center justify-center gap-1 disabled:opacity-50 transition-colors ${
              justSaved
                ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                : 'bg-slate-100 active:bg-slate-200 text-slate-800'
            }`}
          >
            <Save className="w-4 h-4 shrink-0" />
            {saving ? '保存中' : justSaved ? '已保存 ✓' : '仅保存'}
          </button>
          <button
            type="button"
            disabled={aiBusy || saving || exporting || deleting}
            onClick={() => {
              const latest = flushPendingReverse();
              if (validateBeforeSave(latest)) {
                usedPreviewRef.current = true;
                setPreviewOpen(true);
              }
            }}
            className="py-3 bg-blue-600 active:bg-blue-700 text-white font-bold rounded-xl text-xs sm:text-sm flex items-center justify-center gap-1 shadow-xs disabled:opacity-50"
          >
            <Eye className="w-4 h-4 shrink-0" />
            预览表格
          </button>
          <button
            type="button"
            disabled={aiBusy || saving || exporting || deleting}
            onClick={handleSaveAndExport}
            className="py-3 bg-emerald-600 active:bg-emerald-700 text-white font-bold rounded-xl text-xs sm:text-sm flex items-center justify-center gap-1 shadow-xs disabled:opacity-50"
          >
            <Share2 className="w-4 h-4 shrink-0" />
            {aiBusy ? '识别中' : exporting ? '生成中' : '导出Excel'}
          </button>
        </div>
      )}

      {/* 全屏缩放原图弹窗 */}
      {zoomPhoto && order.photoDataUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/95 flex flex-col"
          onClick={() => setZoomPhoto(false)}
        >
          <div className="flex justify-end p-4">
            <button
              type="button"
              className="p-2 bg-white/20 text-white rounded-full"
              onClick={() => setZoomPhoto(false)}
            >
              <X className="w-6 h-6" />
            </button>
          </div>
          <div className="flex-1 overflow-auto flex items-center justify-center p-2">
            <img src={order.photoDataUrl} alt="手写单放大图" className="max-w-none w-full" />
          </div>
        </div>
      )}

      {/* 1:1 表格预览弹窗 */}
      <TablePreviewModal
        open={previewOpen}
        order={order}
        calc={calc}
        exporting={exporting}
        onClose={() => setPreviewOpen(false)}
        onConfirmExport={handleSaveAndExport}
      />

      {/* 客户选择弹窗 */}
      <CustomerPickerModal
        open={pickerOpen}
        customers={customers}
        initialName={order.customerName}
        initialPhone={order.customerPhone}
        onSelect={async (c) => {
          setOrder((prev) => ({
            ...prev,
            customerId: c.id,
            customerName: c.name,
            customerPhone: c.phone,
          }));
          onCustomerChanged?.({
            customerId: c.id,
            customerName: c.name,
            customerPhone: c.phone,
          });
          setPickerOpen(false);
          await onRefreshCustomers();
        }}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
};
