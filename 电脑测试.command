#!/usr/bin/env bash
set -e

# 确保双击 .command 时能找到 Node 和 Homebrew（兼容 nvm 默认版本）
NVM_NODE_BIN="$(ls -d "$HOME"/.nvm/versions/node/v*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
export PATH="${NVM_NODE_BIN:+${NVM_NODE_BIN}:}/opt/homebrew/bin:/usr/local/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=========================================="
echo "  🌲 永鸿木业检码单 - 电脑浏览器本地测试"
echo "=========================================="
echo "1. 浏览器会自动打开：http://localhost:5173"
echo "2. 在 Chrome/Safari 里按 Cmd + Option + I 切到手机视图效果最好"
echo "3. 已内置防跨域转发，电脑上可直接传手写单测 AI 识别、算方和导出 Excel"
echo "4. 测完后直接关掉本窗口（或按 Ctrl+C）即可退出"
echo "=========================================="
echo ""

# 2 秒后自动打开浏览器
(sleep 2 && open "http://localhost:5173") &

cd "$ROOT_DIR/app"
npm run dev
