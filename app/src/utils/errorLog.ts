import { trackEvent } from './telemetry';

export interface ErrorLogEntry {
  id: string;
  time: string;
  type: 'render' | 'runtime' | 'promise';
  message: string;
  stack?: string;
}

const STORAGE_KEY = 'yonghong_error_logs_v1';
const MAX_LOGS = 30;
let installed = false;

function nowText(): string {
  try {
    return new Date().toLocaleString('zh-CN', { hour12: false });
  } catch {
    return new Date().toISOString();
  }
}

export function getErrorLogs(): ErrorLogEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function clearErrorLogs(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 忽略存储异常
  }
}

function classifySafeErrorCode(message: string): string {
  const m = String(message || '');
  if (/timeout|abort|超时/i.test(m)) return 'timeout';
  if (/network|fetch|failed to fetch|offline|断网/i.test(m)) return 'network';
  if (/quota|storage|indexeddb|idb/i.test(m)) return 'storage';
  if (/permission|denied|notallowed/i.test(m)) return 'permission';
  if (/json|syntax/i.test(m)) return 'parse';
  if (/typeerror|referenceerror|rangeerror/i.test(m)) return 'js_runtime';
  if (/401|403|404|429|500|502|503/.test(m)) return `http_${m.match(/401|403|404|429|500|502|503/)?.[0]}`;
  return 'other';
}

export function recordErrorLog(
  type: ErrorLogEntry['type'],
  message: string,
  stack?: string
): void {
  try {
    const list = getErrorLogs();
    const entry: ErrorLogEntry = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: nowText(),
      type,
      message: String(message || '未知错误').slice(0, 400),
      stack: stack ? String(stack).slice(0, 600) : undefined,
    };
    const next = [entry, ...list].slice(0, MAX_LOGS);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    // 云端埋点仅上报脱敏后的错误分类码，完整原始消息严格保留在本机黑匣子防泄漏客户隐私
    trackEvent('app_error', {
      errType: type,
      errCode: classifySafeErrorCode(entry.message),
    });
  } catch {
    // 黑匣子写入本身绝不允许抛出异常影响主流程
  }
}

export function formatErrorLogsForShare(logs: ErrorLogEntry[] = getErrorLogs()): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const header = `【永鸿木业故障诊断日志】\n导出时间：${nowText()}\n设备信息：${ua}\n异常条数：${logs.length}\n`;
  if (logs.length === 0) {
    return `${header}当前运行正常，暂无异常记录。`;
  }
  const body = logs
    .map(
      (item, idx) =>
        `\n#${idx + 1} [${item.time}] (${item.type})\n消息：${item.message}${
          item.stack ? `\n堆栈：${item.stack}` : ''
        }`
    )
    .join('\n');
  return `${header}${body}`;
}

export function installGlobalErrorCapture(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  window.addEventListener('error', (event) => {
    const err = event.error;
    recordErrorLog(
      'runtime',
      event.message || (err instanceof Error ? err.message : '页面脚本异常'),
      err instanceof Error ? err.stack : `${event.filename || ''}:${event.lineno || 0}`
    );
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    let msg = '未处理的异步异常';
    if (reason instanceof Error) {
      msg = reason.message;
    } else if (typeof reason === 'string') {
      msg = reason;
    } else if (reason !== undefined && reason !== null) {
      try {
        msg = JSON.stringify(reason);
      } catch {
        msg = String(reason);
      }
    }
    recordErrorLog('promise', msg, reason instanceof Error ? reason.stack : undefined);
  });
}
