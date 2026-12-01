#!/usr/bin/env bash
set -e

export JAVA_HOME="/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home"
export ANDROID_HOME="/opt/homebrew/share/android-commandlinetools"
export PATH="$JAVA_HOME/bin:$ANDROID_HOME/build-tools/36.0.0:$PATH"

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
GRADLE_FILE="$ROOT_DIR/app/android/app/build.gradle"
TELEMETRY_FILE="$ROOT_DIR/app/src/utils/telemetry.ts"
KEEP_VERSION="false"
if [ "${1:-}" = "--keep-version" ]; then
  KEEP_VERSION="true"
fi

cd "$ROOT_DIR/app"
echo "🧪 正在运行核心账目与 Excel 范本自动验算..."
npm test

# 验算通过后再同步升级 build.gradle 与 telemetry.ts 版本号（传 --keep-version 可保持当前版本重打不跳号）
python3 - "$GRADLE_FILE" "$TELEMETRY_FILE" "$KEEP_VERSION" << 'PY'
import re, sys
gradle_path, telemetry_path, keep_flag = sys.argv[1], sys.argv[2], sys.argv[3]
txt = open(gradle_path, 'r', encoding='utf-8').read()
m = re.search(r'versionCode\s+(\d+)', txt)
cur = int(m.group(1)) if m else 1
nxt = cur if keep_flag == 'true' else cur + 1
ver_str = f"1.{nxt}"
if nxt != cur:
    txt = re.sub(r'versionCode\s+\d+', f'versionCode {nxt}', txt, count=1)
    txt = re.sub(r'versionName\s+"[^"]+"', f'versionName "{ver_str}"', txt, count=1)
    open(gradle_path, 'w', encoding='utf-8').write(txt)
    print(f"📦 版本号已自动升级：versionCode {cur} -> {nxt} (v{ver_str})")
else:
    print(f"📦 保持当前版本号：versionCode {cur} (v{ver_str})")

tel_txt = open(telemetry_path, 'r', encoding='utf-8').read()
new_tel = re.sub(r"APP_VERSION\s*=\s*'[^']+'", f"APP_VERSION = '{ver_str}'", tel_txt, count=1)
if new_tel != tel_txt:
    open(telemetry_path, 'w', encoding='utf-8').write(new_tel)
    print(f"🔄 埋点版本号已同步为 v{ver_str}")
PY

npm run build
npx cap sync android

cd android
./gradlew assembleRelease

KEYSTORE_ENV_FILE="$ROOT_DIR/.keystore.env"
if [ -f "$KEYSTORE_ENV_FILE" ]; then
  # shellcheck disable=SC1090
  source "$KEYSTORE_ENV_FILE"
fi

KEYSTORE_PATH="${KEYSTORE_PATH:-$ROOT_DIR/keystore/yonghong.jks}"
if [[ "$KEYSTORE_PATH" != /* ]]; then
  KEYSTORE_PATH="$ROOT_DIR/$KEYSTORE_PATH"
fi
KEYSTORE_ALIAS="${KEYSTORE_ALIAS:-yonghong}"
if [ ! -f "$KEYSTORE_PATH" ]; then
  echo "❌ 未找到签名密钥文件：$KEYSTORE_PATH"
  echo "请参考 .keystore.env.example 配置本地签名凭据。"
  exit 1
fi
if [ -z "${KEYSTORE_PASS:-}" ] || [ -z "${KEY_PASS:-}" ]; then
  echo "❌ 缺少签名密码配置：请在 $KEYSTORE_ENV_FILE 中设置 KEYSTORE_PASS 和 KEY_PASS（参考 .keystore.env.example）"
  exit 1
fi

zipalign -f -p 4 app/build/outputs/apk/release/app-release-unsigned.apk "$ROOT_DIR/永鸿木业检码单-aligned.apk"
apksigner sign \
  --ks "$KEYSTORE_PATH" \
  --ks-pass "pass:${KEYSTORE_PASS}" \
  --key-pass "pass:${KEY_PASS}" \
  --ks-key-alias "$KEYSTORE_ALIAS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --out "$ROOT_DIR/永鸿木业检码单.apk" \
  "$ROOT_DIR/永鸿木业检码单-aligned.apk"

rm -f "$ROOT_DIR/永鸿木业检码单-aligned.apk" "$ROOT_DIR/永鸿木业检码单.apk.idsig"
echo "✅ 正式签名版打包完成：$ROOT_DIR/永鸿木业检码单.apk"

# 如果电脑已连接开启了 USB/WiFi 调试的安卓手机，自动 3 秒覆盖安装并打开 App（未连手机则自动跳过）
ADB_BIN="$ANDROID_HOME/platform-tools/adb"
if [ -x "$ADB_BIN" ]; then
  DEVICE_SERIAL="$("$ADB_BIN" devices | awk 'NR>1 && $2=="device" {print $1; exit}')"
  if [ -n "$DEVICE_SERIAL" ]; then
    echo "📱 检测到已连接手机 ($DEVICE_SERIAL)，正在先传输再覆盖安装..."
    REMOTE_TMP="/data/local/tmp/yonghong-install.apk"
    if "$ADB_BIN" -s "$DEVICE_SERIAL" push "$ROOT_DIR/永鸿木业检码单.apk" "$REMOTE_TMP" && "$ADB_BIN" -s "$DEVICE_SERIAL" shell pm install -r "$REMOTE_TMP"; then
      "$ADB_BIN" -s "$DEVICE_SERIAL" shell rm -f "$REMOTE_TMP" >/dev/null 2>&1 || true
      "$ADB_BIN" -s "$DEVICE_SERIAL" shell am start -n com.yonghong.timber/.MainActivity >/dev/null 2>&1 || true
      echo "🚀 已自动安装并打开「永鸿木业检码单」！"
    else
      "$ADB_BIN" -s "$DEVICE_SERIAL" shell rm -f "$REMOTE_TMP" >/dev/null 2>&1 || true
      echo "⚠️ 自动推送安装失败，请检查手机屏幕是否弹出了确认授权提示。"
    fi
  fi
fi
