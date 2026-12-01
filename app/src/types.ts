export interface Customer {
  id: string;
  name: string;
  phone: string;
  createdAt: number;
  lastUsedAt: number;
  updatedAt?: number;
  deleted?: boolean;
}

export interface DiameterItem {
  diameter: number; // 4, 6, 8, ..., 32
  unitVolume: number; // 单根材积 (m³)
  count: number; // 根数
}

export interface TierPrices {
  tier1: number; // 4-8cm 单价 (默认 600)
  tier2: number; // 10-12cm 单价 (默认 700)
  tier3: number; // 14-32cm 单价 (默认 800)
}

export interface OrderDeductions {
  /** 归堆费：支持按方计费（默认 12/方，自动扣款）或固定金额（自动扣款） */
  handlingLabel: string; // 默认 '归堆费'
  handlingMode: 'per_cubic' | 'fixed'; // 'per_cubic' | 'fixed'
  handlingValue: number; // 填正数（per_cubic 时如 12，fixed 时如 680），计算时自动按扣款处理
  /** 烂木头/其他扣费：支持按根扣（如 数量 × 25）或固定金额 */
  rotLabel: string; // 默认 '烂木头'
  rotMode: 'per_piece' | 'fixed';
  rotCount: number; // per_piece 时的根数
  rotUnitPrice: number; // per_piece 时的单价（正数，如 25，计算时取负）
  rotFixedAmount: number; // fixed 时的金额（负数或正数，按负数扣）
}

export interface TimberOrder {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  date: string; // YYYY-MM-DD
  companyName: string; // 快照保存当时的公司抬头
  items: DiameterItem[]; // 15 个径级 (4~32)
  prices: TierPrices; // 快照保存当时的三档单价
  deductions: OrderDeductions; // 快照保存当时的扣费规则
  roundDown: boolean; // 兼容旧单据字段
  integerAmount?: boolean; // 新单据为 true：金额统一四舍五入取整（整数元）；旧单据未设时保持原两位小数
  note: string; // 兼容旧单据字段（新界面已移除备注输入与导出）
  photoDataUrl?: string; // 压缩后的手写单原图，便于随时回看对照
  reportedMonth?: string; // 已报账月份，例如 '2026-11'，为空表示未发会计
  exportedAt?: number; // 最近一次成功导出 Excel 的时间戳（用于区分已导出/未导出）
  exportedDirty?: boolean; // 导出后又修改过单据账目或客户资料，提醒重新导出
  source?: 'photo' | 'manual' | 'reverse'; // 单据来源（用于历史分布学习时排除反推单，不影响旧单编辑行为）
  deleted?: boolean; // 逻辑删除标记（用于云端同步防复活）
  createdAt: number;
  updatedAt: number;
}

export interface CalculatedOrder {
  rowVolumes: number[]; // 每行方数 (15项)
  tier1Volume: number; // 4-8cm 方数和 (E5)
  tier2Volume: number; // 10-12cm 方数和 (E8)
  tier3Volume: number; // 14-32cm 方数和 (E10)
  totalVolume: number; // 总方数 (D20 = E5+E8+E10)
  volume10Plus: number; // 10cm以上方数 (E20 = E8+E10)
  totalCount: number; // 总根数 (C22)
  ratio14Plus: number; // 14cm以上占比 (E23 = E10/E20，E20为0时为0)
  tier1Amount: number; // G5
  tier2Amount: number; // G8
  tier3Amount: number; // G10
  woodTotalAmount: number; // G20 = G5+G8+G10
  handlingAmount: number; // G21 (通常为负数)
  rotAmount: number; // G22 (通常为负数)
  finalAmount: number; // G23 = G20+G21+G22 (按 roundDown 决定是否向下取整)
}

export interface AppSettings {
  companyName: string; // 默认 '永鸿木业有限公司'
  defaultPrices: TierPrices;
  defaultHandlingRate: number; // 默认 -12
  defaultRotUnitPrice: number; // 默认 25
  aiProvider: 'deepseek' | 'qwen' | 'doubao' | 'gemini' | 'custom';
  aiBaseUrl: string;
  aiModel: string;
  aiApiKey: string;
  aiApiKeys?: Partial<Record<AppSettings['aiProvider'], string>>; // 各平台各自记住的 Key，来回切换平台无需重填
  aiCustomBaseUrl?: string; // 记住自定义平台的接口地址，切去其他平台再切回不丢失
  aiCustomModel?: string; // 记住自定义平台的模型名，切去其他平台再切回不丢失
  updatedAt?: number;
}

export interface PaperVolumeCheck {
  scope: 'tier1' | '10plus' | 'total' | '10plus_or_total';
  paperVolume: number;
  label: string;
}

export interface CloudSession {
  token: string;
  userId: string;
  username: string;
  lastSyncedAt?: number;
}

export interface AIRecognitionResult {
  date?: string;
  dateUncertain?: boolean; // 照片未写/被切掉/看不清日期，回退默认今天时为 true，用于界面标黄提醒
  counts: Record<number, number>; // { 4: 1, 6: 1, 8: 39, 10: 105, ... }
  prices?: Partial<TierPrices>;
  deductionNote?: string;
  handlingFixed?: number; // 如识别到固定归堆费金额（正数）
  suspectDiameters?: Record<number, string>; // 正字/手写根数/手写方数三方交叉核对不符时的标黄提醒
  suspectSuggestions?: Record<number, number>; // 仅在高度可信的错读行提供「一键改为XX根」建议值
  suspectPriorities?: Record<number, number>; // 标黄行核对优先级（分值越高，「去核对」越优先跳转）
  paperVolumeChecks?: PaperVolumeCheck[]; // 纸面手写总账算式方数基线，核对页实时对账防漏行
  rawSummary?: string;
}
