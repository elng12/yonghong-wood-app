import React, { useState } from 'react';
import {
  Bug,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  CloudOff,
  Copy,
  KeyRound,
  LogOut,
  RefreshCw,
  Save,
  Trash2,
  Wifi,
} from 'lucide-react';
import type { AppSettings, CloudSession } from '../types';
import {
  AI_PROVIDER_PRESETS,
  QWEN_MODEL_PRESETS,
  snapshotProviderSettings,
  switchAiProviderSettings,
} from '../utils/timber';
import { testAIConnection } from '../utils/ai';
import {
  loginCloudAccount,
  logoutCloudAccount,
  registerCloudAccount,
} from '../utils/cloud';
import {
  clearErrorLogs,
  formatErrorLogsForShare,
  getErrorLogs,
  type ErrorLogEntry,
} from '../utils/errorLog';

interface Props {
  settings: AppSettings;
  cloudSession: CloudSession | null;
  syncing: boolean;
  onSaveSettings: (s: AppSettings) => Promise<void>;
  onCloudAuthChanged: () => Promise<void>;
  onManualSync: () => Promise<void>;
}

export const SettingsTab: React.FC<Props> = ({
  settings: initialSettings,
  cloudSession,
  syncing,
  onSaveSettings,
  onCloudAuthChanged,
  onManualSync,
}) => {
  const [form, setForm] = useState<AppSettings>(initialSettings);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [savedTip, setSavedTip] = useState(false);
  const [providerTip, setProviderTip] = useState<{ tone: 'ok' | 'info'; text: string } | null>(null);

  // 云端账号登录/注册表单
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authMsg, setAuthMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // 本地异常黑匣子（平时折叠不占地方，他人手机报错时可一键复制发给你排查）
  const [diagOpen, setDiagOpen] = useState(false);
  const [errorLogs, setErrorLogs] = useState<ErrorLogEntry[]>(() => getErrorLogs());
  const [copiedLogs, setCopiedLogs] = useState(false);
  // 单调递增编辑序号：防止切出微信复制 Key 或连续切平台保存期间，后台静默同步冲掉最新输入
  const editSeqRef = React.useRef(0);
  const syncedSeqRef = React.useRef(0);
  const formRef = React.useRef<AppSettings>(initialSettings);
  const providerTipTimerRef = React.useRef<number | null>(null);
  const prevUserIdRef = React.useRef<string | undefined>(cloudSession?.userId);
  formRef.current = form;

  const showProviderTip = (tone: 'ok' | 'info', text: string, durationMs = 2600) => {
    if (providerTipTimerRef.current !== null) {
      window.clearTimeout(providerTipTimerRef.current);
      providerTipTimerRef.current = null;
    }
    setProviderTip({ tone, text });
    if (durationMs > 0) {
      providerTipTimerRef.current = window.setTimeout(() => {
        providerTipTimerRef.current = null;
        setProviderTip(null);
      }, durationMs);
    }
  };

  React.useEffect(() => {
    return () => {
      if (providerTipTimerRef.current !== null) {
        window.clearTimeout(providerTipTimerRef.current);
      }
    };
  }, []);

  const editForm = (updater: AppSettings | ((prev: AppSettings) => AppSettings)) => {
    editSeqRef.current += 1;
    setForm((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      formRef.current = next;
      return next;
    });
  };

  React.useEffect(() => {
    if (cloudSession?.userId !== prevUserIdRef.current) {
      prevUserIdRef.current = cloudSession?.userId;
      syncedSeqRef.current = editSeqRef.current;
    }
    if (editSeqRef.current === syncedSeqRef.current) {
      formRef.current = initialSettings;
      setForm(initialSettings);
    }
  }, [initialSettings, cloudSession?.userId]);

  /** 原子提交配置：先同步更新本地表单并记号，仅当异步保存期间无新编辑时才标记干净，杜绝竞态冲刷 */
  const commitSettings = async (target: AppSettings): Promise<AppSettings> => {
    const snapped = snapshotProviderSettings(target);
    const seq = ++editSeqRef.current;
    formRef.current = snapped;
    setForm(snapped);
    await onSaveSettings(snapped);
    if (editSeqRef.current === seq) {
      syncedSeqRef.current = seq;
    }
    return snapped;
  };

  const handleProviderChange = (provider: AppSettings['aiProvider']) => {
    setTestResult(null);
    const current = formRef.current;
    const { next, canAutoSave } = switchAiProviderSettings(current, provider);
    if (next === current) return;

    if (canAutoSave) {
      void commitSettings(next).then(() => {
        showProviderTip('ok', '已自动带出该平台 API Key 并保存生效 ✓');
      });
    } else {
      editForm(next);
      showProviderTip(
        'info',
        provider === 'custom'
          ? '请补全自定义接口地址、模型名和 API Key 后点「保存设置」'
          : '请填写该平台的 API Key 后点「测试」或「保存设置」',
        0
      );
    }
  };

  const handleSelectQwenModel = (model: string) => {
    setTestResult(null);
    const current = formRef.current;
    if (current.aiModel === model) return;
    const next: AppSettings = { ...current, aiModel: model };
    if (next.aiApiKey.trim()) {
      void commitSettings(next).then(() => {
        showProviderTip('ok', `已切换为 ${model} 并保存生效 ✓`);
      });
    } else {
      editForm(next);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await commitSettings(formRef.current);
    setProviderTip(null);
    setSavedTip(true);
    setTimeout(() => setSavedTip(false), 2000);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const toSave = await commitSettings(formRef.current);
      setProviderTip(null);
      const reply = await testAIConnection(toSave);
      setTestResult({ ok: true, msg: `连接成功！模型回复：${reply}` });
    } catch (e) {
      setTestResult({
        ok: false,
        msg: e instanceof Error ? e.message : '连接失败，请检查网络与 API Key',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleAuthSubmit = async () => {
    if (!username.trim() || !password) {
      setAuthMsg({ ok: false, text: '请输入账号和密码' });
      return;
    }
    setAuthBusy(true);
    setAuthMsg(null);
    try {
      if (authMode === 'register') {
        await registerCloudAccount(username.trim(), password);
        syncedSeqRef.current = editSeqRef.current;
        setAuthMsg({ ok: true, text: '注册成功，已自动开启云端同步！' });
      } else {
        await loginCloudAccount(username.trim(), password);
        syncedSeqRef.current = editSeqRef.current;
        setAuthMsg({ ok: true, text: '登录成功，云端数据已拉取合并！' });
      }
      setUsername('');
      setPassword('');
    } catch (e) {
      setAuthMsg({
        ok: false,
        text: e instanceof Error ? e.message : '操作失败，请检查网络',
      });
    } finally {
      // 无论同步成功或失败，均刷新界面账号与数据状态，杜绝残留旧账号画面
      await onCloudAuthChanged();
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    if (!confirm('退出登录后本地数据仍会保留，只是暂停云端自动同步。确定退出？')) return;
    await logoutCloudAccount();
    setAuthMsg(null);
    await onCloudAuthChanged();
  };

  return (
    <div className="p-3 pb-24 space-y-4">
      {/* 云端账号与数据同步卡片 */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-extrabold text-slate-900">
            {cloudSession ? (
              <Cloud className="w-5 h-5 text-emerald-600" />
            ) : (
              <CloudOff className="w-5 h-5 text-slate-400" />
            )}
            云端账号保存（换手机不丢数据）
          </div>
          {cloudSession && (
            <span className="px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded-full text-[11px] font-bold">
              已登录
            </span>
          )}
        </div>

        {cloudSession ? (
          <div className="space-y-3">
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl">
              <div className="text-sm font-extrabold text-emerald-900">
                当前账号：{cloudSession.username}
              </div>
              <div className="text-xs text-emerald-700 mt-1">
                最近同步：
                {cloudSession.lastSyncedAt
                  ? new Date(cloudSession.lastSyncedAt).toLocaleString('zh-CN')
                  : '尚未同步'}
              </div>
              <div className="text-[11px] text-emerald-700/80 mt-0.5">
                客户名单、历史检码单、报账状态与软件配置均自动加密保存在你的专属云端
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={syncing}
                onClick={onManualSync}
                className="py-2.5 bg-emerald-600 active:bg-emerald-700 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? '同步中...' : '立即同步云端'}
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="py-2.5 bg-slate-100 active:bg-slate-200 text-slate-700 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5"
              >
                <LogOut className="w-4 h-4" />
                退出登录
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-xs text-slate-500">
              注册或登录账号后，所有客户和历史账单会自动保存到你的专属云端，卸载重装或换新手机一登就全部回来。
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setAuthMsg(null);
                }}
                className={`py-2 rounded-xl text-xs font-bold ${
                  authMode === 'login'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                登录已有账号
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register');
                  setAuthMsg(null);
                }}
                className={`py-2 rounded-xl text-xs font-bold ${
                  authMode === 'register'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                注册新账号
              </button>
            </div>

            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="输入账号（推荐填手机号或姓名）"
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
            />
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="输入密码（至少 6 位）"
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm"
            />

            <button
              type="button"
              disabled={authBusy}
              onClick={handleAuthSubmit}
              className="w-full py-3 bg-emerald-600 active:bg-emerald-700 text-white font-bold rounded-xl text-sm disabled:opacity-50"
            >
              {authBusy
                ? '请稍候...'
                : authMode === 'register'
                  ? '注册并同步云端'
                  : '登录并拉取云端数据'}
            </button>

            {authMsg && (
              <div
                className={`p-2.5 rounded-xl text-xs ${
                  authMsg.ok
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-rose-50 text-rose-800 border border-rose-200'
                }`}
              >
                {authMsg.text}
              </div>
            )}
          </div>
        )}
      </div>

      {/* AI 视觉接口 + 默认模板配置表单 */}
      <form onSubmit={handleSave} className="space-y-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs">
          <div className="flex items-center gap-2 font-extrabold text-slate-900">
            <KeyRound className="w-5 h-5 text-emerald-600" />
            AI 拍照识别接口配置
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              选择视觉大模型平台
            </label>
            <select
              value={form.aiProvider}
              onChange={(e) => handleProviderChange(e.target.value as AppSettings['aiProvider'])}
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium"
            >
              {Object.entries(AI_PROVIDER_PRESETS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-slate-500 mt-1">
              {(AI_PROVIDER_PRESETS[form.aiProvider] || AI_PROVIDER_PRESETS.custom).hint}
            </p>
            {providerTip && (
              <div
                className={`mt-2 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold ${
                  providerTip.tone === 'ok'
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-amber-50 text-amber-800 border border-amber-200'
                }`}
              >
                {providerTip.text}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">API Key</label>
            <input
              type="password"
              value={form.aiApiKey}
              onChange={(e) => editForm({ ...form, aiApiKey: e.target.value })}
              placeholder="sk-..."
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              接口地址 (Base URL)
            </label>
            <input
              type="text"
              value={form.aiBaseUrl}
              onChange={(e) => editForm({ ...form, aiBaseUrl: e.target.value })}
              placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">视觉模型名称</label>
            <input
              type="text"
              value={form.aiModel}
              onChange={(e) => editForm({ ...form, aiModel: e.target.value })}
              placeholder="qwen3.8-max"
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-mono"
            />
            {form.aiProvider === 'qwen' && (
              <div className="mt-2 grid grid-cols-3 gap-1.5">
                {QWEN_MODEL_PRESETS.map((preset) => {
                  const active = form.aiModel.trim() === preset.model;
                  return (
                    <button
                      key={preset.model}
                      type="button"
                      onClick={() => handleSelectQwenModel(preset.model)}
                      className={`py-1.5 px-2 rounded-lg text-[11px] font-bold border transition ${
                        active
                          ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                          : 'bg-slate-50 text-slate-600 border-slate-200 active:bg-slate-100'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button
            type="button"
            disabled={testing}
            onClick={handleTest}
            className="w-full py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5"
          >
            <Wifi className="w-4 h-4" />
            {testing ? '正在测试连通性...' : '测试 AI 接口连通'}
          </button>

          {testResult && (
            <div
              className={`p-2.5 rounded-xl text-xs ${
                testResult.ok
                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                  : 'bg-rose-50 text-rose-800 border border-rose-200'
              }`}
            >
              {testResult.msg}
            </div>
          )}
        </div>

        {/* 默认开单模板 */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs">
          <div className="font-extrabold text-slate-900">默认表格与价格模板</div>

          <div>
            <label className="block text-xs font-semibold text-slate-500 mb-1">
              表格抬头公司名称
            </label>
            <input
              type="text"
              value={form.companyName}
              onChange={(e) => editForm({ ...form, companyName: e.target.value })}
              className="w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                4-8cm 单价
              </label>
              <input
                type="number"
                value={form.defaultPrices.tier1}
                onChange={(e) =>
                  editForm({
                    ...form,
                    defaultPrices: { ...form.defaultPrices, tier1: Number(e.target.value) || 0 },
                  })
                }
                className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-center"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                10-12cm 单价
              </label>
              <input
                type="number"
                value={form.defaultPrices.tier2}
                onChange={(e) =>
                  editForm({
                    ...form,
                    defaultPrices: { ...form.defaultPrices, tier2: Number(e.target.value) || 0 },
                  })
                }
                className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-center"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                14-32cm 单价
              </label>
              <input
                type="number"
                value={form.defaultPrices.tier3}
                onChange={(e) =>
                  editForm({
                    ...form,
                    defaultPrices: { ...form.defaultPrices, tier3: Number(e.target.value) || 0 },
                  })
                }
                className="w-full px-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-center"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">
                默认归堆费(每方扣款)
              </label>
              <input
                type="number"
                value={Math.abs(form.defaultHandlingRate)}
                onChange={(e) =>
                  editForm({ ...form, defaultHandlingRate: Math.abs(Number(e.target.value) || 0) })
                }
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">
                默认烂木头单价(元/根)
              </label>
              <input
                type="number"
                value={Math.abs(form.defaultRotUnitPrice)}
                onChange={(e) =>
                  editForm({ ...form, defaultRotUnitPrice: Math.abs(Number(e.target.value) || 0) })
                }
                className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold"
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full py-3 bg-emerald-600 active:bg-emerald-700 text-white font-bold rounded-xl text-sm flex items-center justify-center gap-1.5"
          >
            {savedTip ? (
              <>
                <CheckCircle2 className="w-4 h-4" />
                已保存设置
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                保存设置
              </>
            )}
          </button>
        </div>
      </form>

      {/* 故障诊断黑匣子（默认收起，不干扰日常使用） */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <button
          type="button"
          onClick={() => {
            setErrorLogs(getErrorLogs());
            setDiagOpen((v) => !v);
          }}
          className="w-full px-4 py-3 flex items-center justify-between text-xs font-bold text-slate-600"
        >
          <span className="flex items-center gap-1.5">
            <Bug className="w-4 h-4 text-slate-400" />
            软件故障记录（黑匣子）
          </span>
          <span className="flex items-center gap-1 text-slate-400 font-medium">
            {errorLogs.length === 0 ? '运行正常' : `${errorLogs.length} 条记录`}
            {diagOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {diagOpen && (
          <div className="px-4 pb-4 pt-1 border-t border-slate-100 space-y-2.5">
            <div className="text-[11px] text-slate-500">
              如果其他手机使用时遇到闪退、白屏或报错，可在这里一键复制报错详情发微信排查。
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  const text = formatErrorLogsForShare(getErrorLogs());
                  try {
                    await navigator.clipboard.writeText(text);
                    setCopiedLogs(true);
                    setTimeout(() => setCopiedLogs(false), 2000);
                  } catch {
                    alert(text.slice(0, 1200));
                  }
                }}
                className="flex-1 py-2 bg-slate-100 active:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center justify-center gap-1"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedLogs ? '已复制到剪贴板 ✓' : '复制诊断日志'}
              </button>
              {errorLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    clearErrorLogs();
                    setErrorLogs([]);
                  }}
                  className="px-3 py-2 bg-rose-50 active:bg-rose-100 text-rose-600 rounded-xl text-xs font-bold flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  清空
                </button>
              )}
            </div>
            {errorLogs.length === 0 ? (
              <div className="p-2.5 bg-emerald-50 border border-emerald-100 rounded-xl text-xs text-emerald-700 text-center">
                暂无异常报错记录 ✓
              </div>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {errorLogs.slice(0, 10).map((log) => (
                  <div
                    key={log.id}
                    className="p-2 bg-slate-50 border border-slate-200 rounded-lg text-[11px] text-slate-700 break-all"
                  >
                    <div className="text-[10px] text-slate-400">
                      {log.time} · {log.type}
                    </div>
                    <div className="font-semibold text-rose-700 mt-0.5">{log.message}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
