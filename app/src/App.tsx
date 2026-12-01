import React, { useEffect, useRef, useState } from 'react';
import {
  Calculator,
  Camera,
  Cloud,
  FilePlus2,
  FolderOpen,
  Image as ImageIcon,
  RefreshCw,
  Settings,
  Trees,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Camera as CapCamera, CameraResultType, CameraSource } from '@capacitor/camera';
import type {
  AppSettings,
  CloudSession,
  Customer,
  PaperVolumeCheck,
  TimberOrder,
} from './types';
import {
  DEFAULT_SETTINGS,
  calculateOrder,
  createDefaultDeductions,
  createDefaultItems,
  formatMoney,
  formatVolume,
  getOrderExportStatus,
  getTodayStr,
} from './utils/timber';
import {
  batchImportCustomers,
  deleteCustomerAndOrders,
  deleteOrder,
  generateId,
  listCustomers,
  listOrders,
  loadCloudSession,
  loadSettings,
  markOrdersExported,
  markOrdersReported,
  saveOrder,
  saveSettings,
  updateCustomerAndOrders,
} from './utils/db';
import { syncWithCloud } from './utils/cloud';
import { compressImageToDataUrl, recognizeTimberSheet } from './utils/ai';
import { NativeCamera } from './utils/nativeCamera';
import { flushTelemetry, trackEvent } from './utils/telemetry';
import { CameraCaptureModal } from './components/CameraCaptureModal';
import { CustomerPickerModal } from './components/CustomerPickerModal';
import { OrderEditor } from './components/OrderEditor';
import { HistoryTab } from './components/HistoryTab';
import { SettingsTab } from './components/SettingsTab';

type TabKey = 'home' | 'history' | 'settings';

export default function App() {
  const [tab, setTab] = useState<TabKey>('home');
  const [accountingTrigger, setAccountingTrigger] = useState(0);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [orders, setOrders] = useState<TimberOrder[]>([]);
  const [cloudSession, setCloudSession] = useState<CloudSession | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncStatus, setSyncStatus] = useState<'idle' | 'ok' | 'offline'>('idle');

  // 当前正在编辑/核对的单据
  const [editingOrder, setEditingOrder] = useState<TimberOrder | null>(null);
  const [isReverseSession, setIsReverseSession] = useState(false);
  const [returnTab, setReturnTab] = useState<TabKey>('history');
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiHint, setAiHint] = useState('');
  const [aiSuspects, setAiSuspects] = useState<Record<number, string>>({});
  const [aiSuspectSuggestions, setAiSuspectSuggestions] = useState<Record<number, number>>({});
  const [aiSuspectPriorities, setAiSuspectPriorities] = useState<Record<number, number>>({});
  const [aiPaperVolumeChecks, setAiPaperVolumeChecks] = useState<PaperVolumeCheck[]>([]);
  const [aiDateUncertain, setAiDateUncertain] = useState(false);
  const [aiInitialCounts, setAiInitialCounts] = useState<Record<number, number> | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  // 核对页内改/选客户时，轻量同步客户归属以刷新同客户翻页条（不覆盖 editingOrder 防冲掉未保存修改）
  const [editingCustomerOverride, setEditingCustomerOverride] = useState<{
    customerId?: string;
    customerName: string;
    customerPhone: string;
  } | null>(null);

  // 拍完照后立即弹出客户选择框
  const [pendingCustomerPicker, setPendingCustomerPicker] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const aiJobIdRef = useRef(0);
  const capturingPhotoRef = useRef(false);
  const startWithPhotoRef = useRef<
    (rawDataUrl: string, options?: { skipRecompress?: boolean }) => Promise<void>
  >(async () => {});
  const editingOrderRef = useRef<TimberOrder | null>(null);
  const pendingPickerRef = useRef(false);
  const cameraOpenRef = useRef(false);
  const historyModalOpenRef = useRef(false);
  const tabRef = useRef<TabKey>('home');
  editingOrderRef.current = editingOrder;
  pendingPickerRef.current = pendingCustomerPicker;
  cameraOpenRef.current = cameraOpen;
  tabRef.current = tab;

  // 每次切换底部标签或进出核对页时自动回到页面顶部，避免返回首页停在半截腰
  const isEditing = Boolean(editingOrder);
  const editingOrderId = editingOrder?.id || '';
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [tab, isEditing]);

  useEffect(() => {
    setEditingCustomerOverride(null);
  }, [editingOrderId]);

  const refreshAll = async () => {
    const [s, c, o, cs] = await Promise.all([
      loadSettings(),
      listCustomers(),
      listOrders(),
      loadCloudSession(),
    ]);
    setSettings(s);
    setCustomers(c);
    setOrders(o);
    setCloudSession(cs);
  };

  /** 静默后台同步云端（断网不打扰用户，有网自动合并最新数据） */
  const triggerSilentSync = async () => {
    const cs = await loadCloudSession();
    if (!cs?.token) return;
    setSyncing(true);
    try {
      const syncedAt = await syncWithCloud(false);
      await refreshAll();
      setSyncStatus(syncedAt ? 'ok' : 'offline');
    } finally {
      setSyncing(false);
    }
  };

  /** 手动点击同步（会提示成功/失败原因） */
  const handleManualSync = async () => {
    setSyncing(true);
    try {
      await syncWithCloud(true);
      await refreshAll();
      setSyncStatus('ok');
      alert('云端同步完成！');
    } catch (e) {
      setSyncStatus('offline');
      alert(`同步失败：${e instanceof Error ? e.message : '请检查网络'}`);
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    trackEvent('open_app', {});
    refreshAll().then(() => {
      triggerSilentSync();
      void flushTelemetry();
    });

    // 切回 App 前台时自动同步 + 切后台/恢复信号时顺手补传离线使用轨迹
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerSilentSync();
        void flushTelemetry();
      } else if (document.visibilityState === 'hidden') {
        void flushTelemetry();
      }
    };
    const handleOnline = () => {
      triggerSilentSync();
      void flushTelemetry();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', handleOnline);

    // 接管安卓物理返回键 / 华为侧滑返回手势（严格按层级拦截，杜绝穿透关错页）
    let backListener: { remove: () => Promise<void> } | null = null;
    let restoredListener: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      CapApp.addListener('backButton', () => {
        if (cameraOpenRef.current) {
          window.dispatchEvent(new CustomEvent('yonghong:camera-back'));
          return;
        }
        if (pendingPickerRef.current) {
          setPendingCustomerPicker(false);
          return;
        }
        if (editingOrderRef.current) {
          window.dispatchEvent(new CustomEvent('yonghong:editor-back'));
          return;
        }
        if (historyModalOpenRef.current) {
          window.dispatchEvent(new CustomEvent('yonghong:history-back'));
          return;
        }
        if (tabRef.current !== 'home') {
          setTab('home');
          return;
        }
        CapApp.minimizeApp();
      }).then((h) => {
        backListener = h;
      });

      // 低内存安卓机拍照期间若后台回收了主界面，恢复后直接接住原生相机返回的照片防止丢图
      CapApp.addListener('appRestoredResult', (event) => {
        const data = (event?.data || {}) as { dataUrl?: string };
        if (
          event?.success &&
          (event.pluginId === 'NativeCamera' || event.pluginId === 'Camera') &&
          typeof data.dataUrl === 'string' &&
          data.dataUrl.startsWith('data:image/')
        ) {
          void startWithPhotoRef.current(data.dataUrl, {
            skipRecompress: event.pluginId === 'NativeCamera',
          });
        }
      }).then((h) => {
        restoredListener = h;
      });
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', handleOnline);
      backListener?.remove();
      restoredListener?.remove();
    };
  }, []);

  /** 创建一个空白单据对象 */
  const buildBlankOrder = (photoDataUrl?: string): TimberOrder => {
    const now = Date.now();
    return {
      id: generateId('ord'),
      customerId: '',
      customerName: '',
      customerPhone: '',
      date: getTodayStr(),
      companyName: settings.companyName,
      items: createDefaultItems(),
      prices: { ...settings.defaultPrices },
      deductions: createDefaultDeductions(settings),
      roundDown: false,
      integerAmount: true,
      note: '',
      photoDataUrl,
      createdAt: now,
      updatedAt: now,
    };
  };

  /** 拿到照片后：立刻弹客户选择框 + 后台同步跑 AI 识别，零等待！ */
  const startWithPhoto = async (rawDataUrl: string, options?: { skipRecompress?: boolean }) => {
    // 压缩前先生成任务编号，防止异步压缩期间切换手动开单被旧任务覆盖
    const jobId = ++aiJobIdRef.current;
    // 原生相机已输出 2400px q92 规范高清图时直接沿用，跳过前端二次有损重压；相册/网页大图压缩至 2200px 0.88
    let savedPhoto = rawDataUrl;
    if (!options?.skipRecompress) {
      try {
        savedPhoto = await compressImageToDataUrl(rawDataUrl, 2200, 0.88);
      } catch {
        savedPhoto = rawDataUrl;
      }
    }
    if (aiJobIdRef.current !== jobId) return;

    const draft = buildBlankOrder(savedPhoto);
    draft.source = 'photo';
    setAiError('');
    setAiHint('');
    setAiSuspects({});
    setAiSuspectSuggestions({});
    setAiSuspectPriorities({});
    setAiPaperVolumeChecks([]);
    setAiDateUncertain(false);
    setAiInitialCounts(null);
    setReturnTab('history');
    setIsReverseSession(false);
    setEditingOrder(draft);
    setPendingCustomerPicker(true);

    // 后台同时启动 AI 识别（带任务号，取消/退出后丢弃过期结果防止覆盖）
    setIsRecognizing(true);
    const aiStart = Date.now();
    try {
      const res = await recognizeTimberSheet(savedPhoto, settings);
      if (aiJobIdRef.current !== jobId) return;
      const initialMap: Record<number, number> = {};
      for (const it of draft.items) {
        initialMap[it.diameter] = res.counts[it.diameter] ?? 0;
      }
      setAiInitialCounts(initialMap);
      setAiSuspects(res.suspectDiameters || {});
      setAiSuspectSuggestions(res.suspectSuggestions || {});
      setAiSuspectPriorities(res.suspectPriorities || {});
      setAiPaperVolumeChecks(res.paperVolumeChecks || []);
      setAiDateUncertain(Boolean(res.dateUncertain || !res.date));
      setEditingOrder((prev) => {
        if (!prev || prev.id !== draft.id) return prev;
        return {
          ...prev,
          date: res.date || prev.date,
          items: prev.items.map((it) => ({
            ...it,
            count: res.counts[it.diameter] ?? 0,
          })),
          prices: {
            tier1: res.prices?.tier1 ?? prev.prices.tier1,
            tier2: res.prices?.tier2 ?? prev.prices.tier2,
            tier3: res.prices?.tier3 ?? prev.prices.tier3,
          },
          deductions: {
            ...prev.deductions,
            handlingLabel: '归堆费',
            handlingMode: 'fixed',
            handlingValue: res.handlingFixed !== undefined ? Math.abs(res.handlingFixed) : 0,
          },
        };
      });
      trackEvent('ai_recognize', {
        ok: true,
        isRetry: false,
        ms: Date.now() - aiStart,
        suspectCount: Object.keys(res.suspectDiameters || {}).length,
      });
      if (res.deductionNote) {
        setAiHint(res.deductionNote);
      }
    } catch (e) {
      if (aiJobIdRef.current !== jobId) return;
      setAiError(e instanceof Error ? e.message : '识别失败');
      trackEvent('ai_recognize', {
        ok: false,
        isRetry: false,
        ms: Date.now() - aiStart,
      });
    } finally {
      if (aiJobIdRef.current === jobId) {
        setIsRecognizing(false);
      }
    }
  };

  const openNativeCameraOrGallery = async (source: 'camera' | 'gallery') => {
    if (Capacitor.isNativePlatform()) {
      try {
        const photo = await CapCamera.getPhoto({
          quality: 90,
          allowEditing: false,
          resultType: CameraResultType.DataUrl,
          source: source === 'camera' ? CameraSource.Camera : CameraSource.Photos,
        });
        if (photo.dataUrl) {
          await startWithPhoto(photo.dataUrl);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!msg.toLowerCase().includes('cancel')) {
          alert(`获取照片失败：${msg}`);
        }
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  startWithPhotoRef.current = startWithPhoto;

  const handleCapture = async (source: 'camera' | 'gallery') => {
    if (capturingPhotoRef.current) return;
    capturingPhotoRef.current = true;
    try {
      if (source === 'camera') {
        // Android 真机优先使用原生 CameraX 极简底部拍照页（4:3 完整视野 + 静态高清自动对焦 + 底部大按钮）
        if (Capacitor.isNativePlatform()) {
          let capturedDataUrl = '';
          let shouldFallback = false;
          try {
            const res = await NativeCamera.capture();
            if (res?.dataUrl) {
              capturedDataUrl = res.dataUrl;
            } else if (res?.permissionDenied) {
              alert('请允许相机权限后再拍照（可在手机「设置 → 应用管理 → 永鸿木业检码单」中开启相机权限）');
              return;
            } else if (res?.canceled) {
              return;
            } else {
              shouldFallback = true;
            }
          } catch {
            shouldFallback = true;
          }

          if (capturedDataUrl) {
            await startWithPhoto(capturedDataUrl, { skipRecompress: true });
            return;
          }
          if (shouldFallback) {
            await openNativeCameraOrGallery('camera');
          }
          return;
        }
        // 电脑/网页测试环境沿用内置取景框或文件选择
        if (typeof navigator.mediaDevices?.getUserMedia === 'function') {
          setCameraOpen(true);
          return;
        }
        await openNativeCameraOrGallery('camera');
        return;
      }
      await openNativeCameraOrGallery('gallery');
    } finally {
      capturingPhotoRef.current = false;
    }
  };

  const handleBrowserFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        startWithPhoto(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleManualCreate = () => {
    aiJobIdRef.current += 1;
    setAiError('');
    setAiHint('');
    setAiSuspects({});
    setAiSuspectSuggestions({});
    setAiSuspectPriorities({});
    setAiPaperVolumeChecks([]);
    setAiDateUncertain(false);
    setAiInitialCounts(null);
    setIsRecognizing(false);
    setReturnTab('history');
    setIsReverseSession(false);
    setEditingOrder({ ...buildBlankOrder(), source: 'manual' });
    setPendingCustomerPicker(true);
  };

  const handleReverseCreate = () => {
    aiJobIdRef.current += 1;
    setAiError('');
    setAiHint('');
    setAiSuspects({});
    setAiSuspectSuggestions({});
    setAiSuspectPriorities({});
    setAiPaperVolumeChecks([]);
    setAiDateUncertain(false);
    setAiInitialCounts(null);
    setIsRecognizing(false);
    setReturnTab('history');
    setIsReverseSession(true);
    setEditingOrder({ ...buildBlankOrder(), source: 'reverse' });
    setPendingCustomerPicker(false);
  };

  const openExistingOrder = (ord: TimberOrder, backTab: TabKey) => {
    aiJobIdRef.current += 1;
    setIsRecognizing(false);
    setAiError('');
    setAiHint('');
    setAiSuspects({});
    setAiSuspectSuggestions({});
    setAiSuspectPriorities({});
    setAiPaperVolumeChecks([]);
    setAiDateUncertain(false);
    setAiInitialCounts(null);
    setReturnTab(backTab);
    setIsReverseSession(false);
    setEditingOrder(ord);
  };

  /** 计算同客户名下按固定顺序排列的兄弟单据（严格按 date/createdAt/id 排序，绝不按 updatedAt 防翻页死循环） */
  const getSiblingOrders = (current: TimberOrder): TimberOrder[] => {
    const persisted = orders.find((o) => o.id === current.id);
    const activeCusId =
      editingCustomerOverride?.customerId ?? persisted?.customerId ?? current.customerId;
    const cusName = (
      editingCustomerOverride?.customerName ??
      persisted?.customerName ??
      current.customerName
    ).trim();
    const cusPhone =
      editingCustomerOverride?.customerPhone ??
      persisted?.customerPhone ??
      current.customerPhone ??
      '';
    if (!cusName && !activeCusId) return [current];
    const matched = orders.filter((o) => {
      if (o.id === current.id) return true;
      if (activeCusId && o.customerId && o.customerId === activeCusId) return true;
      return Boolean(cusName) && o.customerName === cusName && (o.customerPhone || '') === cusPhone;
    });
    if (!matched.some((o) => o.id === current.id)) {
      matched.push(current);
    }
    return matched.sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt;
      return b.id.localeCompare(a.id);
    });
  };

  // 如果正在编辑/核对单据，全屏展示 OrderEditor（传 key={editingOrder.id} 彻底隔离切单状态）
  if (editingOrder) {
    const siblingOrders = getSiblingOrders(editingOrder);
    return (
      <>
        <OrderEditor
          key={editingOrder.id}
          order={editingOrder}
          customers={customers}
          settings={settings}
          reverseMode={isReverseSession}
          historyOrders={orders}
          siblingOrders={siblingOrders}
          isRecognizing={isRecognizing && !pendingCustomerPicker}
          aiError={aiError}
          aiHint={aiHint}
          aiSuspects={aiSuspects}
          aiSuspectSuggestions={aiSuspectSuggestions}
          aiSuspectPriorities={aiSuspectPriorities}
          aiPaperVolumeChecks={aiPaperVolumeChecks}
          aiDateUncertain={aiDateUncertain}
          aiInitialCounts={aiInitialCounts}
          onCancelRecognize={() => {
            aiJobIdRef.current += 1;
            setIsRecognizing(false);
            setAiError('');
            setAiPaperVolumeChecks([]);
            setAiDateUncertain(false);
          }}
          onAutoSave={async (ord) => {
            await saveOrder(ord);
            await refreshAll();
            triggerSilentSync();
          }}
          onSave={async (ord, exitAfterSave = true) => {
            await saveOrder(ord);
            await refreshAll();
            triggerSilentSync();
            if (exitAfterSave) {
              aiJobIdRef.current += 1;
              setIsReverseSession(false);
              setEditingOrder(null);
              setAiHint('');
              setAiSuspects({});
              setAiPaperVolumeChecks([]);
              setAiDateUncertain(false);
              setAiInitialCounts(null);
              setTab(returnTab);
            }
          }}
          onSwitchOrder={(target) => {
            aiJobIdRef.current += 1;
            setIsRecognizing(false);
            setIsReverseSession(false);
            setAiError('');
            setAiHint('');
            setAiSuspects({});
            setAiPaperVolumeChecks([]);
            setAiDateUncertain(false);
            setAiInitialCounts(null);
            setEditingOrder(target);
          }}
          onCaptureNext={
            isReverseSession
              ? undefined
              : () => {
                  void handleCapture('camera');
                }
          }
          onCancel={() => {
            aiJobIdRef.current += 1;
            setIsRecognizing(false);
            setIsReverseSession(false);
            setEditingOrder(null);
            setAiHint('');
            setAiSuspects({});
            setAiPaperVolumeChecks([]);
            setAiDateUncertain(false);
            setAiInitialCounts(null);
            setPendingCustomerPicker(false);
          }}
          onCustomerChanged={(cus) => {
            setEditingCustomerOverride(cus);
          }}
          onDelete={async (orderId) => {
            aiJobIdRef.current += 1;
            setIsRecognizing(false);
            setIsReverseSession(false);
            await deleteOrder(orderId);
            await refreshAll();
            triggerSilentSync();
            setEditingOrder(null);
            setAiError('');
            setAiHint('');
            setAiSuspects({});
            setAiPaperVolumeChecks([]);
            setAiDateUncertain(false);
            setAiInitialCounts(null);
            setPendingCustomerPicker(false);
            setTab(returnTab);
          }}
          onRefreshCustomers={async () => {
            setCustomers(await listCustomers());
            triggerSilentSync();
          }}
          onMarkExported={async (orderIds, expectedVersions) => {
            await markOrdersExported(orderIds, expectedVersions);
            await refreshAll();
            triggerSilentSync();
          }}
        />
        {/* 浏览器调试用隐藏文件选择（确保核对页内「保存并拍下一张」回退时也可正常选图） */}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleBrowserFileChange}
        />
        <CustomerPickerModal
          open={pendingCustomerPicker}
          customers={customers}
          title="拍完照了，请先选/填客户姓名和电话"
          onSelect={async (c) => {
            setEditingOrder((prev) =>
              prev
                ? {
                    ...prev,
                    customerId: c.id,
                    customerName: c.name,
                    customerPhone: c.phone,
                  }
                : prev
            );
            setPendingCustomerPicker(false);
            setCustomers(await listCustomers());
            triggerSilentSync();
          }}
          onClose={() => setPendingCustomerPicker(false)}
        />
        <CameraCaptureModal
          open={cameraOpen}
          onCapture={(dataUrl) => {
            setCameraOpen(false);
            void startWithPhoto(dataUrl);
          }}
          onFallbackNative={() => {
            void openNativeCameraOrGallery('camera');
          }}
          onClose={() => setCameraOpen(false)}
        />
      </>
    );
  }

  // 本月未报账统计（用于首页概览）
  const unreportedOrders = orders.filter((o) => !o.reportedMonth);
  const unreportedAmount = unreportedOrders.reduce(
    (sum, o) => sum + calculateOrder(o).finalAmount,
    0
  );
  const unreportedVolume = unreportedOrders.reduce(
    (sum, o) => sum + calculateOrder(o).totalVolume,
    0
  );

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* 浏览器调试用隐藏文件选择 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleBrowserFileChange}
      />

      {/* 顶部栏 */}
      <header className="bg-emerald-700 text-white px-4 py-3.5 shadow-sm flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Trees className="w-6 h-6 text-emerald-200 shrink-0" />
          <div className="min-w-0">
            <div className="font-extrabold text-base leading-tight truncate">
              {settings.companyName}
            </div>
            <div className="text-[11px] text-emerald-200">
              {cloudSession
                ? syncing
                  ? `${cloudSession.username} · 正在自动同步...`
                  : syncStatus === 'offline' || !cloudSession.lastSyncedAt
                    ? `${cloudSession.username} · 离线待同步（有网自动传）`
                    : `${cloudSession.username} · 已自动同步 ✓`
                : '杉原木拍照算方 · 检码助手'}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {cloudSession ? (
            <button
              type="button"
              disabled={syncing}
              onClick={handleManualSync}
              className="px-2.5 py-1.5 bg-emerald-600 active:bg-emerald-800 rounded-lg text-xs font-bold flex items-center gap-1"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? '同步中' : '同步'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setTab('settings')}
              className="px-2.5 py-1.5 bg-white/15 active:bg-white/25 rounded-lg text-xs font-bold flex items-center gap-1"
            >
              <Cloud className="w-3.5 h-3.5" />
              登录云备份
            </button>
          )}
          {!settings.aiApiKey && (
            <button
              type="button"
              onClick={() => setTab('settings')}
              className="px-2 py-1.5 bg-amber-400 text-amber-950 rounded-lg text-xs font-bold"
            >
              配Key
            </button>
          )}
        </div>
      </header>

      {/* 主内容区 */}
      <main className="flex-1">
        {tab === 'home' && (
          <div className="p-4 pb-24 space-y-4">
            {/* 待报账概览卡片 */}
            <div className="bg-gradient-to-br from-emerald-700 to-emerald-900 text-white rounded-2xl p-4 shadow-md">
              <div className="text-xs text-emerald-200">当前未报账进货累计</div>
              <div className="mt-1 text-3xl font-extrabold tracking-tight">
                ¥{formatMoney(unreportedAmount)}
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-emerald-100">
                <span>
                  共 {unreportedOrders.length} 单 · {formatVolume(unreportedVolume)} 方
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setAccountingTrigger((n) => n + 1);
                    setTab('history');
                  }}
                  className="px-2.5 py-1 bg-white/15 hover:bg-white/25 rounded-lg font-semibold"
                >
                  去凑单发会计 →
                </button>
              </div>
            </div>

            {/* 核心大按钮：拍照识别 */}
            <button
              type="button"
              onClick={() => handleCapture('camera')}
              className="w-full py-6 bg-emerald-600 hover:bg-emerald-700 active:bg-emerald-800 text-white rounded-2xl shadow-md flex flex-col items-center justify-center gap-2 transition"
            >
              <div className="w-14 h-14 rounded-full bg-white/20 flex items-center justify-center">
                <Camera className="w-8 h-8" />
              </div>
              <div className="text-lg font-extrabold">拍照识别手写单</div>
              <div className="text-xs text-emerald-100">
                拍完照选客户 → 自动算方数与金额 → 预览导出 Excel
              </div>
            </button>

            {/* 次级入口：相册选图 / 手动开单 */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleCapture('gallery')}
                className="py-4 px-3 bg-white border border-slate-200 active:bg-slate-50 rounded-2xl shadow-xs flex flex-col items-center gap-1.5"
              >
                <ImageIcon className="w-6 h-6 text-emerald-600" />
                <span className="text-sm font-bold text-slate-800">从相册选图识别</span>
              </button>
              <button
                type="button"
                onClick={handleManualCreate}
                className="py-4 px-3 bg-white border border-slate-200 active:bg-slate-50 rounded-2xl shadow-xs flex flex-col items-center gap-1.5"
              >
                <FilePlus2 className="w-6 h-6 text-blue-600" />
                <span className="text-sm font-bold text-slate-800">手动录入检码单</span>
              </button>
            </div>

            {/* 按金额生成单子 */}
            <button
              type="button"
              onClick={handleReverseCreate}
              className="w-full py-4 px-4 bg-white border-2 border-emerald-200 active:bg-emerald-50 rounded-2xl shadow-xs flex items-center justify-center gap-3"
            >
              <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                <Calculator className="w-5 h-5" />
              </div>
              <div className="text-left">
                <div className="text-base font-extrabold text-slate-900">按金额生成单子</div>
                <div className="text-xs text-slate-500">输入总金额和单价，自动算好方数和根数</div>
              </div>
            </button>

            {/* 最近单据 */}
            {orders.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between px-1">
                  <span className="text-sm font-bold text-slate-700">最近开单</span>
                  <button
                    type="button"
                    onClick={() => setTab('history')}
                    className="text-xs text-emerald-700 font-semibold"
                  >
                    查看全部 ({orders.length})
                  </button>
                </div>
                {orders.slice(0, 4).map((ord) => {
                  const calc = calculateOrder(ord);
                  const expStatus = getOrderExportStatus(ord);
                  return (
                    <div
                      key={ord.id}
                      onClick={() => openExistingOrder(ord, 'home')}
                      className="bg-white rounded-xl border border-slate-200 p-3 flex items-center justify-between cursor-pointer active:bg-slate-50"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-900 text-sm truncate">
                            {ord.customerName}
                          </span>
                          <span className="text-xs font-normal text-slate-400">{ord.date}</span>
                          {expStatus === 'exported' ? (
                            <span className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 rounded text-[10px] font-semibold">
                              已导出
                            </span>
                          ) : expStatus === 'modified' ? (
                            <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded text-[10px] font-semibold">
                              已改未重导
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 bg-orange-50 text-orange-700 border border-orange-200 rounded text-[10px] font-semibold">
                              未导出
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {calc.totalCount} 根 · {formatVolume(calc.totalVolume)} 方
                        </div>
                      </div>
                      <div className="font-extrabold text-emerald-700 shrink-0">
                        ¥{formatMoney(calc.finalAmount, Boolean(ord.integerAmount))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'history' && (
          <HistoryTab
            customers={customers}
            orders={orders}
            accountingTrigger={accountingTrigger}
            onConsumeAccountingTrigger={() => setAccountingTrigger(0)}
            onModalStateChange={(isOpen) => {
              historyModalOpenRef.current = isOpen;
            }}
            onEditOrder={(ord) => openExistingOrder(ord, 'history')}
            onDeleteOrder={async (id) => {
              await deleteOrder(id);
              await refreshAll();
              triggerSilentSync();
            }}
            onMarkReported={async (ids, month) => {
              await markOrdersReported(ids, month);
              await refreshAll();
              triggerSilentSync();
            }}
            onMarkExported={async (ids, expectedVersions) => {
              const res = await markOrdersExported(ids, expectedVersions);
              await refreshAll();
              triggerSilentSync();
              return res;
            }}
            onUpdateCustomer={async (oldCus, newName, newPhone) => {
              await updateCustomerAndOrders(oldCus, newName, newPhone);
              await refreshAll();
              triggerSilentSync();
            }}
            onDeleteCustomer={async (target, includeOrders) => {
              await deleteCustomerAndOrders(target, includeOrders);
              await refreshAll();
              triggerSilentSync();
            }}
            onImportPhoneContacts={async (list) => {
              const added = await batchImportCustomers(list);
              await refreshAll();
              triggerSilentSync();
              alert(`成功导入 ${added} 位新客户（重复客户已自动跳过）！`);
            }}
          />
        )}

        {tab === 'settings' && (
          <SettingsTab
            settings={settings}
            cloudSession={cloudSession}
            syncing={syncing}
            onSaveSettings={async (s) => {
              await saveSettings(s);
              await refreshAll();
              triggerSilentSync();
            }}
            onCloudAuthChanged={async () => {
              await refreshAll();
            }}
            onManualSync={handleManualSync}
          />
        )}
      </main>

      {/* 底部导航栏（3 栏精简布局，为后续新功能留出空间） */}
      <nav className="fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 grid grid-cols-3 h-16 shadow-lg">
        {[
          { key: 'home' as const, label: '拍照开单', icon: Calculator },
          { key: 'history' as const, label: '账本报账', icon: FolderOpen },
          { key: 'settings' as const, label: '设置', icon: Settings },
        ].map((item) => {
          const Icon = item.icon;
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`flex flex-col items-center justify-center gap-0.5 transition ${
                active ? 'text-emerald-700 font-bold' : 'text-slate-400'
              }`}
            >
              <Icon className={`w-5 h-5 ${active ? 'stroke-[2.5]' : ''}`} />
              <span className="text-[11px]">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* 首页拉起内置底部单手拍照取景框 */}
      <CameraCaptureModal
        open={cameraOpen}
        onCapture={(dataUrl) => {
          setCameraOpen(false);
          void startWithPhoto(dataUrl);
        }}
        onFallbackNative={() => {
          void openNativeCameraOrGallery('camera');
        }}
        onClose={() => setCameraOpen(false)}
      />
    </div>
  );
}
