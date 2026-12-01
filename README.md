# 永鸿木业检码单（Yonghong Wood App）

面向杉原木收购场景的移动端检码单记账与开单工具，支持 **手写检码单拍照 AI 识别**、**三方交叉核对与自动算方计价**、**按目标金额反推凑单**、**原生模板 Excel 导出** 及 **Cloudflare Workers + D1 云端多端同步**。

## 核心功能

- **AI 拍照识别手写单**：支持通义千问（默认 `qwen3.8-max`）、DeepSeek、豆包、Gemini 及自定义 OpenAI 兼容视觉接口；内置「手写根数 × 正字清点 × 行内/纸面总方数」交叉核对与标黄纠偏。
- **杉原木检尺计价引擎**：内置 4~32cm 15 个径级标准材积表，自动按三档（4~8cm / 10~12cm / 14~32cm）汇总方数、14cm+ 占比、归堆费（按方或固定）、烂木头扣费（按根或固定）及整数元实付。
- **历史单据与智能反推**：支持客户与手机通讯录关联、按客户/按月报账管理、目标金额智能凑单，以及学习历史客户径级分布后按目标金额 0 误差反推单据。
- **原样 Excel 导出**：基于 `app/public/template.xlsx` 保留原始样式与公式导出单张/批量 Excel；Android 端通过自定义原生插件写入公共目录 `Documents/永鸿木业/最新导出` 并支持直接分享。
- **离线优先 + 云端同步**：本地 IndexedDB 持久化（拍照原图仅留本机），登录账号后与 Cloudflare D1 双向合并同步，并内置白名单脱敏使用埋点。

## 目录结构

```text
.
├── app/                     # 前端与 Android (Capacitor 8) 主工程
│   ├── src/
│   │   ├── components/      # 核对页、历史账本、设置页、相机与客户选择弹窗
│   │   ├── utils/           # 计价核心(timber.ts)、AI识别(ai.ts)、Excel导出、反推算法、本地库与云同步
│   │   └── types.ts         # 核心数据结构定义
│   ├── public/template.xlsx # 导出使用的标准检码单 Excel 模板
│   ├── tests/verify.mjs     # 17 项核心算账/AI纠偏/反推/模板自动化回归测试
│   └── android/             # Capacitor Android 工程（含 NativeCamera / ExportFiles 原生插件）
├── cloud-api/               # Cloudflare Workers + D1 云同步与埋点服务
│   ├── src/index.ts         # 注册/登录/双向同步/脱敏埋点 API
│   ├── schema.sql           # D1 数据库表结构
│   └── wrangler.toml        # Worker 与 D1 绑定配置
├── assets-source/           # 原始参考 Excel 模板
├── docs/                    # 运维与发布文档
│   └── ops-guide.md
├── build-apk.sh             # 测试 → 升版本号 → 构建 → 正式签名 → ADB 自动装机脚本
├── 电脑测试.command          # macOS 双击启动本地开发预览（带 AI 接口防跨域代理）
├── 推到手机.command          # macOS 双击将最新 APK 安装到已连手机
├── 手机投屏.command          # macOS 双击通过 scrcpy 电脑操控真机
└── 拉取使用记录.command      # macOS 双击拉取云端脱敏使用统计报表
```

## 技术栈

- **客户端**：React 19、TypeScript、Vite 8、Tailwind CSS 4、Capacitor 8、ExcelJS、IndexedDB (`idb`)
- **Android 原生扩展**：CameraX (`NativeCameraPlugin`)、MediaStore 公共目录导出 (`ExportFilesPlugin`)
- **云端后端**：Cloudflare Workers、Cloudflare D1 (SQLite)

## 快速开始

### 1. 电脑浏览器本地运行与测试

环境要求：Node.js 22+（测试使用 `node --experimental-strip-types --test`）。

```bash
cd app
npm install

# 运行 17 项核心账目、AI 纠偏、反推与 Excel 模板测试
npm test

# 启动本地开发服务（默认 http://localhost:5173，含 /__dev_proxy 转发避免浏览器 CORS）
npm run dev
```

macOS 也可直接双击根目录的 `电脑测试.command`。

### 2. 打包 Android 正式签名 APK

1. 复制签名配置模板并填写真实凭据（不会进入 Git）：
   ```bash
   cp .keystore.env.example .keystore.env
   ```
2. 将签名文件放到 `keystore/yonghong.jks`（或修改 `.keystore.env` 中的 `KEYSTORE_PATH`）。
3. 运行打包脚本（自动跑测试、同步递增 `versionCode`/`APP_VERSION`、构建并签名，若已连 USB 调试手机还会自动覆盖安装）：
   ```bash
   ./build-apk.sh
   # 如需重打当前版本不跳号：
   ./build-apk.sh --keep-version
   ```

### 3. 云端 API 部署（Cloudflare Workers + D1）

```bash
cd cloud-api
# 首次初始化 D1 表结构
npx wrangler d1 execute yonghong-timber-db --remote --file=./schema.sql
# 配置管理员埋点查询密钥
npx wrangler secret put ADMIN_SECRET
# 部署 Worker
npm run deploy
```

更多运维细节（真机调试、拉取埋点报表、版本管理与本地敏感文件清单）见 [docs/ops-guide.md](docs/ops-guide.md)。

## 敏感文件与安全说明

以下文件仅保存在开发者本机，已被 `.gitignore` 严格排除，**不会也不应** 提交到仓库：

- `keystore/` 及 `*.jks`（Android 正式签名私钥）
- `.keystore.env`（签名密码配置）
- `.telemetry-admin.env`（云端埋点管理密钥）
- `*.apk`（编译生成的安装包）
