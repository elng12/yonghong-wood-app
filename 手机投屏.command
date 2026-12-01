#!/usr/bin/env bash
set -e

export ADB="/opt/homebrew/share/android-commandlinetools/platform-tools/adb"
export PATH="/opt/homebrew/share/android-commandlinetools/platform-tools:/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "=========================================="
echo "  🖥️  华为手机投屏到电脑（鼠标键盘直接操控）"
echo "=========================================="

if ! command -v scrcpy >/dev/null 2>&1; then
  echo "❌ 尚未安装 scrcpy，请先运行：brew install scrcpy"
  exit 1
fi

DEVICE_SERIAL="$("$ADB" devices | awk 'NR>1 && $2=="device" {print $1; exit}')"
if [ -z "$DEVICE_SERIAL" ]; then
  echo "❌ 未检测到已授权的手机。请先插好数据线并在手机上开启「USB 调试」并点允许。"
  "$ADB" devices
  exit 1
fi

echo "✅ 已连接手机 ($DEVICE_SERIAL)，正在打开电脑操控窗口..."
echo "💡 提示：在窗口里可直接用鼠标点击、电脑键盘打字；把 APK 拖进窗口即可秒装！"
scrcpy --window-title="永鸿木业真机测试" --stay-awake
