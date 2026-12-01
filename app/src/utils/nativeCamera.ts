import { registerPlugin } from '@capacitor/core';

export interface NativeCameraCaptureResult {
  dataUrl?: string;
  canceled?: boolean;
  permissionDenied?: boolean;
  fallback?: boolean;
  error?: string;
}

interface NativeCameraPlugin {
  capture(): Promise<NativeCameraCaptureResult>;
}

/** Android 原生 CameraX 极简底部拍照页插件（4:3 完整广角视野 + 静态高清拍照 + 点击对焦 + 底部大拇指按钮） */
export const NativeCamera = registerPlugin<NativeCameraPlugin>('NativeCamera');
