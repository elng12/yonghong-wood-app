#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$DIR/.telemetry-admin.env"
DAYS="${1:-14}"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "❌ 未找到管理员密钥文件：$ENV_FILE"
  exit 1
fi

# shellcheck disable=SC1090
source "$ENV_FILE"
if [[ -z "${ADMIN_SECRET:-}" ]]; then
  echo "❌ $ENV_FILE 中缺少 ADMIN_SECRET"
  exit 1
fi

echo "正在拉取最近 ${DAYS} 天的永鸿木业 App 使用统计..."
RESP="$(curl -sS -w "\n%{http_code}" -H "Authorization: Bearer ${ADMIN_SECRET}" "https://yh.pixelartvillage.org/api/admin/telemetry?days=${DAYS}&limit=500")"
HTTP_CODE="$(printf '%s' "$RESP" | tail -n 1)"
BODY="$(printf '%s' "$RESP" | sed '$d')"

if [[ "$HTTP_CODE" != "200" ]]; then
  echo "❌ 拉取失败（HTTP ${HTTP_CODE}）：$BODY"
  exit 1
fi

printf '%s' "$BODY" | node -e '
const fs = require("fs");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const s = data.summary || {};
const ai = s.ai || {};
const sess = s.sessions || {};
const exp = s.exports || {};
const err = s.errors || {};

console.log("");
console.log("========================================");
console.log(`永鸿木业 App 使用统计（最近 ${data.days} 天）`);
console.log("========================================");
console.log(`总事件数：${s.totalEvents || 0} 条 | 活跃设备：${s.activeDevices || 0} 台 | 登录账号：${(s.activeUsers || []).join(", ") || "（匿名/未登录）"}`);
console.log(`打开 App 次数：${s.openCount || 0} 次`);
console.log("");
console.log("【1. 拍照 AI 识别】");
console.log(`  总次数：${ai.total || 0}（成功 ${ai.success || 0} / 失败 ${ai.failed || 0}，成功率 ${ai.successRate ?? "-"}%）`);
console.log(`  平均耗时：${ai.avgDurationMs != null ? (ai.avgDurationMs / 1000).toFixed(1) + " 秒" : "-"} | 累计标黄提醒：${ai.totalYellowFlags || 0} 次 | 手动重识：${ai.retryCount || 0} 次`);
console.log("");
console.log("【2. 核对单据效率】");
console.log(`  核对会话数：${sess.count || 0} 次 | 平均停留：${sess.avgDurationSec ?? "-"} 秒`);
console.log(`  平均每单手改径级数：${sess.avgEditedDiameters ?? "-"} 个 | 改单价次数：${sess.editedPricesCount || 0} | 改扣费次数：${sess.editedDeductionsCount || 0}`);
console.log(`  使用「保存并拍下一张」次数：${sess.nextPhotoCount || 0} 次`);
if (Array.isArray(sess.topEditedDiameters) && sess.topEditedDiameters.length > 0) {
  const topStr = sess.topEditedDiameters.map((x) => `${x.diameter}cm(${x.count}次)`).join("、");
  console.log(`  最常手改径级 Top10：${topStr}`);
}
console.log("");
console.log("【3. 导出 Excel】");
const modeMap = exp.byMode || {};
const modeStr = Object.keys(modeMap).length > 0
  ? Object.entries(modeMap).map(([k, v]) => `${k}:${v}次`).join("，")
  : "暂无";
console.log(`  总导出：${exp.total || 0} 次（${modeStr}）`);
console.log("");
console.log("【4. 脱敏异常统计】");
const errMap = err.byCode || {};
const errStr = Object.keys(errMap).length > 0
  ? Object.entries(errMap).map(([k, v]) => `${k}:${v}次`).join("，")
  : "无报错";
console.log(`  总报错：${err.total || 0} 次（${errStr}）`);
console.log("========================================");
'
echo ""
echo "（提示：按回车关闭窗口；也可在终端运行 ./拉取使用记录.command 30 查看近 30 天）"
if [[ -t 0 ]]; then
  read -r _
fi
