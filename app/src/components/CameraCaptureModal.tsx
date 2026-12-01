import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, RotateCcw, X } from 'lucide-react';

interface Props {
  open: boolean;
  onCapture: (dataUrl: string) => void;
  onFallbackNative: () => void;
  onClose: () => void;
}

/**
 * App 内置极简单手底部拍照取景框：
 * - 拍照按钮与拍完「重拍 / 用这张」全部位于最底部大拇指正下方，不放多余按钮干扰老人
 * - 确认拿到真实视频画面尺寸后才点亮快门；若设备不支持、黑屏或 4 秒启动超时，自动无感回退原生系统相机
 * - 使用 ref 隔离父组件重渲染（防止后台同步清图），监听切后台停流/回前台重开，并支持安卓返回键优先关闭
 */
export const CameraCaptureModal: React.FC<Props> = ({
  open,
  onCapture,
  onFallbackNative,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const startSeqRef = useRef(0);
  const onCloseRef = useRef(onClose);
  const onFallbackRef = useRef(onFallbackNative);
  const capturedRef = useRef<string | null>(null);

  const [ready, setReady] = useState(false);
  const [capturedUrl, setCapturedUrl] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  onCloseRef.current = onClose;
  onFallbackRef.current = onFallbackNative;
  capturedRef.current = capturedUrl;

  const stopStream = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setReady(false);
  }, []);

  const launchCamera = useCallback(async () => {
    const seq = ++startSeqRef.current;
    stopStream();

    if (!navigator.mediaDevices?.getUserMedia) {
      onCloseRef.current();
      onFallbackRef.current();
      return;
    }

    setStarting(true);
    let fallbackTimer: number | null = null;
    let settled = false;

    const triggerFallback = () => {
      if (settled || startSeqRef.current !== seq) return;
      settled = true;
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      stopStream();
      setStarting(false);
      onCloseRef.current();
      onFallbackRef.current();
    };

    // 若当前尚未授予相机权限（首次弹出系统授权框），放宽授权阶段超时至 15 秒，拿到流后立刻切换为严格 4 秒无画面自动回退
    let acquireTimeoutMs = 4000;
    try {
      const perm = await navigator.permissions?.query({ name: 'camera' as PermissionName });
      if (perm?.state === 'prompt') {
        acquireTimeoutMs = 15000;
      }
    } catch {
      // 部分 WebView 不支持 permissions.query，沿用默认 4 秒超时
    }
    if (settled || startSeqRef.current !== seq) return;
    fallbackTimer = window.setTimeout(triggerFallback, acquireTimeoutMs);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });

      if (settled || startSeqRef.current !== seq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      // 权限已拿到并获取媒体流：重置为严格 4 秒真实视频帧就绪超时保护
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      fallbackTimer = window.setTimeout(triggerFallback, 4000);

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        triggerFallback();
        return;
      }

      const markReadyIfHasFrame = () => {
        if (settled || startSeqRef.current !== seq) return;
        // 仅在视频真正开始播放且已有真实帧尺寸时才解除 4 秒超时保护
        if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 && !video.paused) {
          settled = true;
          if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
          setReady(true);
          setStarting(false);
        }
      };

      video.onloadedmetadata = null;
      video.onplaying = markReadyIfHasFrame;
      video.onloadeddata = markReadyIfHasFrame;
      video.srcObject = stream;
      await video.play();
      markReadyIfHasFrame();
    } catch {
      triggerFallback();
    }
  }, [stopStream]);

  const resumeLivePreview = useCallback(() => {
    setCapturedUrl(null);
    const hasLiveTrack = Boolean(
      streamRef.current?.getVideoTracks().some((t) => t.readyState === 'live')
    );
    const video = videoRef.current;
    if (hasLiveTrack && video) {
      video.play().catch(() => {
        void launchCamera();
      });
    } else {
      void launchCamera();
    }
  }, [launchCamera]);

  // 仅依赖 [open]，彻底杜绝父组件后台同步重渲染重启相机清掉拍好的照片
  useEffect(() => {
    if (!open) {
      startSeqRef.current += 1;
      stopStream();
      setCapturedUrl(null);
      setStarting(false);
      return;
    }

    setCapturedUrl(null);
    void launchCamera();

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        startSeqRef.current += 1;
        stopStream();
      } else if (document.visibilityState === 'visible' && !capturedRef.current) {
        void launchCamera();
      }
    };

    const handleNativeBack = () => {
      if (capturedRef.current) {
        resumeLivePreview();
      } else {
        startSeqRef.current += 1;
        stopStream();
        onCloseRef.current();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('yonghong:camera-back', handleNativeBack);
    return () => {
      startSeqRef.current += 1;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('yonghong:camera-back', handleNativeBack);
      stopStream();
    };
  }, [open, launchCamera, stopStream, resumeLivePreview]);

  if (!open) return null;

  const handleShutter = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
    setCapturedUrl(dataUrl);
  };

  const handleConfirm = () => {
    if (!capturedUrl) return;
    const result = capturedUrl;
    startSeqRef.current += 1;
    stopStream();
    setCapturedUrl(null);
    onCapture(result);
  };

  return (
    <div className="fixed inset-0 z-50 bg-black flex flex-col">
      {/* 取景/预览主体：使用 object-contain 保证所见即所得、绝不裁切手写单左右边缘 */}
      <div className="relative flex-1 overflow-hidden flex items-center justify-center bg-black">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`w-full h-full object-contain ${capturedUrl ? 'hidden' : 'block'}`}
        />

        {capturedUrl && (
          <img
            src={capturedUrl}
            alt="拍好的手写单预览"
            className="w-full h-full object-contain bg-black"
          />
        )}

        {/* 取景对齐参考框 */}
        {!capturedUrl && ready && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-4">
            <div className="w-full h-full max-h-[86%] border-2 border-dashed border-white/55 rounded-2xl relative">
              <div className="absolute top-3 inset-x-0 flex justify-center">
                <span className="px-3 py-1 bg-black/60 text-white text-xs font-semibold rounded-full">
                  请把整张检码单放进框内，保持纸面平整
                </span>
              </div>
            </div>
          </div>
        )}

        {starting && !capturedUrl && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/75 text-white text-sm font-semibold">
            正在打开高清摄像头...
          </div>
        )}
      </div>

      {/* 底部大拇指操作区：极简无冗余按钮，单手一秒拍照确认 */}
      <div className="bg-black/95 px-5 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] shrink-0">
        {capturedUrl ? (
          <div className="grid grid-cols-2 gap-4">
            <button
              type="button"
              onClick={resumeLivePreview}
              className="py-4 bg-white/15 active:bg-white/25 text-white rounded-2xl text-base font-extrabold flex items-center justify-center gap-2"
            >
              <RotateCcw className="w-5 h-5" />
              重拍
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="py-4 bg-emerald-500 active:bg-emerald-600 text-white rounded-2xl text-base font-extrabold flex items-center justify-center gap-2 shadow-lg"
            >
              <Check className="w-6 h-6 stroke-[2.5]" />
              用这张
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => {
                startSeqRef.current += 1;
                stopStream();
                onClose();
              }}
              className="w-20 py-2.5 text-white/90 active:text-white flex flex-col items-center gap-1 text-xs font-semibold"
            >
              <X className="w-6 h-6" />
              返回
            </button>

            <button
              type="button"
              disabled={!ready}
              onClick={handleShutter}
              aria-label="拍照"
              className="w-20 h-20 rounded-full bg-white p-1.5 shadow-xl active:scale-95 transition disabled:opacity-40 flex items-center justify-center"
            >
              <div className="w-full h-full rounded-full border-4 border-slate-900/15 bg-white flex items-center justify-center">
                <Camera className="w-8 h-8 text-emerald-700" />
              </div>
            </button>

            <div className="w-20" aria-hidden="true" />
          </div>
        )}
      </div>
    </div>
  );
};
