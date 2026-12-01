import React from 'react';
import { AlertTriangle, Copy, RotateCcw } from 'lucide-react';
import { formatErrorLogsForShare, recordErrorLog } from '../utils/errorLog';

interface State {
  hasError: boolean;
  errorMsg: string;
  copied: boolean;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = {
    hasError: false,
    errorMsg: '',
    copied: false,
  };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      errorMsg: error?.message || '页面出现临时异常',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    recordErrorLog(
      'render',
      error?.message || '页面渲染异常',
      `${error?.stack || ''}\n${info?.componentStack || ''}`
    );
  }

  private handleRecover = () => {
    this.setState({ hasError: false, errorMsg: '', copied: false });
    window.location.reload();
  };

  private handleCopy = async () => {
    const text = formatErrorLogsForShare();
    try {
      await navigator.clipboard.writeText(text);
      this.setState({ copied: true });
    } catch {
      alert(text.slice(0, 1200));
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-5">
        <div className="w-full max-w-sm bg-white rounded-3xl border border-slate-200 shadow-lg p-6 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-center">
            <AlertTriangle className="w-8 h-8 text-amber-600" />
          </div>
          <div>
            <h2 className="text-lg font-extrabold text-slate-900">页面刚才开了个小差</h2>
            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
              你已经保存好的客户和检码单数据都在，不会丢失。点下面绿色按钮即可立即恢复正常使用。
            </p>
          </div>
          <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 break-all text-left max-h-24 overflow-auto">
            {this.state.errorMsg}
          </div>
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={this.handleRecover}
              className="w-full py-3 bg-emerald-600 active:bg-emerald-700 text-white font-extrabold rounded-xl text-sm flex items-center justify-center gap-1.5 shadow-xs"
            >
              <RotateCcw className="w-4 h-4" />
              立即恢复正常使用
            </button>
            <button
              type="button"
              onClick={this.handleCopy}
              className="w-full py-2.5 bg-slate-100 active:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs flex items-center justify-center gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              {this.state.copied ? '已复制报错日志，可发微信排查 ✓' : '复制报错详情发给开发者'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
