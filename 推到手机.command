#!/usr/bin/env bash
set -e

ADB_BIN="/opt/homebrew/share/android-commandlinetools/platform-tools/adb"
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
APK_PATH="$ROOT_DIR/永鸿木业检码单.apk"

echo "=========================================="
echo "  📱 一键安装「永鸿木业检码单」到手机"
echo "=========================================="

if [ ! -f "$APK_PATH" ]; then
  echo "❌ 找不到安装包：$APK_PATH"
  exit 1
fi

DEVICE_SERIAL="$("$ADB_BIN" devices | awk 'NR>1 && $2=="device" {print $1; exit}')"
UNAUTH_SERIAL="$("$ADB_BIN" devices | awk 'NR>1 && $2=="unauthorized" {print $1; exit}')"

if [ -n "$UNAUTH_SERIAL" ]; then
  echo "⚠️ 检测到手机 ($UNAUTH_SERIAL)，但尚未点允许调试！"
  echo "👉 请看手机屏幕，勾选「始终允许」并点「确定」，然后重新双击本脚本。"
  exit 1
fi

if [ -z "$DEVICE_SERIAL" ]; then
  echo "❌ 还没有检测到已连接的安卓手机。"
  echo ""
  echo "【华为手机首次开启步骤（只需弄一次）】"
  echo "1. 用数据线连上电脑（传输模式选「传输文件」或「仅充电」均可）"
  echo "2. 打开手机 设置 → 关于手机 → 连续点 7 下「版本号」，开启开发者模式"
  echo "3. 返回 设置 → 系统和更新 → 开发人员选项 → 打开「USB 调试」"
  echo "4. 手机弹出「允许 USB 调试吗」，勾选始终允许并点「确定」"
  echo "5. 重新双击本脚本，3 秒自动装好并打开 App！"
  exit 1
fi

echo "📲 正在把最新 APK 覆盖安装到手机 ($DEVICE_SERIAL)..."
"$ADB_BIN" -s "$DEVICE_SERIAL" install -r "$APK_PATH"
"$ADB_BIN" -s "$DEVICE_SERIAL" shell am start -n com.yonghong.timber/.MainActivity >/dev/null 2>&1 || true
echo "✅ 安装完成，手机已自动打开「永鸿木业检码单」！"
