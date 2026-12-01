# 运维、打包与发布指南

本文档记录日常开发测试、Android APK 正式发布、真机调试及 Cloudflare 云端服务的标准操作。

## 1. 根目录脚本速查（macOS）

| 脚本 | 用途 | 前置依赖 |
| --- | --- | --- |
| `./电脑测试.command` | 启动 `vite dev` 并自动打开 `http://localhost:5173`（支持浏览器直接调 AI 接口测试） | Node.js 22+ |
| `./build-apk.sh` | 自动跑单测 → 递增版本号 → 构建 Web & `cap sync` → Gradle Release → 签名输出 `永鸿木业检码单.apk` → 已连手机时自动安装 | JDK 21、Android SDK Command-line Tools、`.keystore.env` 与 `keystore/yonghong.jks` |
| `./build-apk.sh --keep-version` | 同上，但保持当前 `versionCode` / `versionName` 不递增 | 同上 |
| `./推到手机.command` | 通过 `adb install -r` 将根目录 `永鸿木业检码单.apk` 覆盖安装到手机并自动打开 | `adb`、手机开启 USB 调试 |
| `./手机投屏.command` | 通过 `scrcpy` 在电脑屏幕显示并键鼠操控真机 | `brew install scrcpy`、`adb` |
| `./拉取使用记录.command [天数]` | 拉取云端最近 N 天（默认 14 天）的脱敏使用统计摘要 | 本地 `.telemetry-admin.env`（含 `ADMIN_SECRET`） |

## 2. 版本号联动规则

`build-apk.sh` 在 `npm test` 全部通过后，会自动同步更新两处版本号：

1. `app/android/app/build.gradle` 中的 `versionCode`（整数递增）与 `versionName`（格式 `"1.<versionCode>"`）
2. `app/src/utils/telemetry.ts` 中的 `APP_VERSION`

如需手工修改或固定版本号重打，请使用 `./build-apk.sh --keep-version`。

## 3. Android 打包环境与签名凭据

`build-apk.sh` 默认使用 Homebrew 安装的 OpenJDK 21 与 Android Command-line Tools：

- `JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`
- `ANDROID_HOME=/opt/homebrew/share/android-commandlinetools`
- `build-tools/36.0.0`（用于 `zipalign` 与 `apksigner`）

新机器恢复构建环境时：

1. 将离线备份的 `yonghong.jks` 放入 `keystore/yonghong.jks`。
2. 复制 `.keystore.env.example` 为 `.keystore.env`，填入 `KEYSTORE_PASS`、`KEY_PASS`、`KEYSTORE_ALIAS` 并执行 `chmod 600 .keystore.env`。
3. 在 `app/` 下执行 `npm install`，再运行 `./build-apk.sh`。

> **重要提醒**：`keystore/yonghong.jks` 一旦丢失将无法对已安装旧版的手机进行覆盖升级，务必在 Git 之外做好离线加密备份。

## 4. Cloudflare Workers + D1 云端服务

后端位于 `cloud-api/`，提供以下接口：

- `GET /api/health`：服务健康检查
- `POST /api/auth/register` / `/api/auth/login` / `/api/auth/logout` / `GET /api/auth/me`：账号体系（PBKDF2-SHA256 10 万次迭代 + 连续 5 次输错锁定 10 分钟）
- `POST /api/sync`：按 `updatedAt` 合并客户、单据（自动剥离 `photoDataUrl`）与设置
- `POST /api/telemetry`：白名单字段清洗的轻量脱敏埋点上报
- `GET /api/admin/telemetry?days=14&limit=500`：管理员报表接口（需 `Authorization: Bearer <ADMIN_SECRET>`）

日常变更后部署步骤：

```bash
cd cloud-api
# 若 schema.sql 有新增表/字段，先同步到远程 D1
npx wrangler d1 execute yonghong-timber-db --remote --file=./schema.sql
# 发布 Worker
npm run deploy
```

拉取使用统计前，先在根目录准备 `.telemetry-admin.env`（可从 `.telemetry-admin.env.example` 复制），再执行：

```bash
./拉取使用记录.command 30
```

## 5. 自动化测试范围

在 `app/` 下运行 `npm test` 会执行 `app/tests/verify.mjs` 中的 17 项回归测试，覆盖：

- 复杂大单方数、14cm+ 占比、三档金额与扣费计算
- 远离零四舍五入、日期合法性校验与手写日期容错解析
- 智能凑单与按目标金额 0 误差反推算法（含 400 组连续整数金额压测）
- 历史客户径级分布学习与过滤规则
- AI 手写单价格算式纠偏、正字三方核对与紧凑 JSON 兼容
- `app/public/template.xlsx` 模板结构与单元格格式防污染校验
