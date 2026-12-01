import type {
  AppSettings,
  CalculatedOrder,
  DiameterItem,
  OrderDeductions,
  PaperVolumeCheck,
  TimberOrder,
} from '../types';

/** 4米杉原木默认材积表（与原木进货统计表范本完全一致） */
export const DEFAULT_DIAMETER_TABLE: Array<{ diameter: number; unitVolume: number }> = [
  { diameter: 4, unitVolume: 0.0113 },
  { diameter: 6, unitVolume: 0.0201 },
  { diameter: 8, unitVolume: 0.031 },
  { diameter: 10, unitVolume: 0.045 },
  { diameter: 12, unitVolume: 0.062 },
  { diameter: 14, unitVolume: 0.083 },
  { diameter: 16, unitVolume: 0.106 },
  { diameter: 18, unitVolume: 0.132 },
  { diameter: 20, unitVolume: 0.16 },
  { diameter: 22, unitVolume: 0.191 },
  { diameter: 24, unitVolume: 0.225 },
  { diameter: 26, unitVolume: 0.262 },
  { diameter: 28, unitVolume: 0.302 },
  { diameter: 30, unitVolume: 0.344 },
  { diameter: 32, unitVolume: 0.389 },
];

export const DEFAULT_SETTINGS: AppSettings = {
  companyName: '永鸿木业有限公司',
  defaultPrices: {
    tier1: 650,
    tier2: 760,
    tier3: 760,
  },
  defaultHandlingRate: 12,
  defaultRotUnitPrice: 25,
  aiProvider: 'qwen',
  aiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  aiModel: 'qwen3.8-max',
  aiApiKey: '',
  aiApiKeys: {},
};

export const QWEN_MODEL_PRESETS = [
  { model: 'qwen3.8-max', label: '最准 (max)' },
  { model: 'qwen3.6-plus', label: '平衡 (3.6+)' },
  { model: 'qwen3.8-flash', label: '极速 (flash)' },
] as const;

export const AI_PROVIDER_PRESETS: Record<
  AppSettings['aiProvider'],
  { label: string; baseUrl: string; model: string; hint: string }
> = {
  qwen: {
    label: '阿里云通义千问 3.8（默认推荐，识别最准）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen3.8-max',
    hint: '在阿里云百炼/千问平台获取 API Key，qwen3.8-max 读手写单最稳，支持下方一键切换极速档',
  },
  deepseek: {
    label: 'DeepSeek 官方视觉（速度极快，国内直连）',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    hint: '使用 DeepSeek 官方 API Key，deepseek-flash 2~3 秒出单，复杂密排大单建议优先用千问 3.8',
  },
  doubao: {
    label: '字节火山引擎豆包视觉（国内直连）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-1-5-vision-pro-32k-250115',
    hint: '模型名请填你在火山方舟创建的推理接入点 ID（ep-...）或模型名',
  },
  gemini: {
    label: 'Google Gemini（需可访问外网/中转）',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    hint: 'Google AI Studio API Key（OpenAI 兼容端点）',
  },
  custom: {
    label: '自定义 OpenAI 兼容接口 / 中转站',
    baseUrl: '',
    model: '',
    hint: '填入接口 Base URL（不含 /chat/completions）与支持视觉的模型名',
  },
};

function sanitizeApiKeyMap(
  rawMap?: Partial<Record<AppSettings['aiProvider'], unknown>> | null
): Partial<Record<AppSettings['aiProvider'], string>> {
  const validProviders = Object.keys(AI_PROVIDER_PRESETS) as Array<AppSettings['aiProvider']>;
  const out: Partial<Record<AppSettings['aiProvider'], string>> = {};
  if (!rawMap || typeof rawMap !== 'object') return out;
  for (const p of validProviders) {
    const val = rawMap[p];
    if (typeof val === 'string' && val.trim()) {
      out[p] = val.trim();
    }
  }
  return out;
}

/** 归一化并平滑迁移历史设置（老版阿里云 403 模型升至 qwen3.8-max；自动归档单 Key 到 aiApiKeys；异常 aiProvider 回退 custom） */
export function normalizeAppSettings(raw?: Partial<AppSettings> | null): AppSettings {
  const validProviders = Object.keys(AI_PROVIDER_PRESETS) as Array<AppSettings['aiProvider']>;
  const merged: AppSettings = {
    ...DEFAULT_SETTINGS,
    ...(raw || {}),
    defaultPrices: {
      ...DEFAULT_SETTINGS.defaultPrices,
      ...(raw?.defaultPrices || {}),
    },
  };
  if (!validProviders.includes(merged.aiProvider)) {
    merged.aiProvider = 'custom';
  }
  if (merged.aiProvider === 'qwen') {
    const trimmedModel = merged.aiModel.trim();
    if (trimmedModel === 'qwen-vl-max-latest') {
      merged.aiModel = AI_PROVIDER_PRESETS.qwen.model;
    } else if (trimmedModel === 'qwen3.8-plus') {
      merged.aiModel = 'qwen3.6-plus';
    }
  }

  const cleanKeys = sanitizeApiKeyMap(raw?.aiApiKeys);
  const currentKey = typeof merged.aiApiKey === 'string' ? merged.aiApiKey.trim() : '';
  if (currentKey) {
    cleanKeys[merged.aiProvider] = currentKey;
    merged.aiApiKey = currentKey;
  } else if (cleanKeys[merged.aiProvider]) {
    merged.aiApiKey = cleanKeys[merged.aiProvider]!;
  } else {
    merged.aiApiKey = '';
  }
  merged.aiApiKeys = cleanKeys;

  const rawCustomUrl = typeof raw?.aiCustomBaseUrl === 'string' ? raw.aiCustomBaseUrl.trim() : '';
  const rawCustomModel = typeof raw?.aiCustomModel === 'string' ? raw.aiCustomModel.trim() : '';
  if (merged.aiProvider === 'custom') {
    merged.aiCustomBaseUrl = merged.aiBaseUrl.trim() || rawCustomUrl || undefined;
    merged.aiCustomModel = merged.aiModel.trim() || rawCustomModel || undefined;
  } else {
    merged.aiCustomBaseUrl = rawCustomUrl || undefined;
    merged.aiCustomModel = rawCustomModel || undefined;
  }

  return merged;
}

/** 把当前表单的非空 Key 与自定义平台地址安全记入对应槽位（严禁空串覆盖已存 Key） */
export function snapshotProviderSettings(settings: AppSettings): AppSettings {
  const cleanKeys = sanitizeApiKeyMap(settings.aiApiKeys);
  const trimmedKey = (settings.aiApiKey || '').trim();
  if (trimmedKey) {
    cleanKeys[settings.aiProvider] = trimmedKey;
  }
  const next: AppSettings = {
    ...settings,
    aiApiKey: trimmedKey,
    aiApiKeys: cleanKeys,
  };
  if (settings.aiProvider === 'custom') {
    const u = (settings.aiBaseUrl || '').trim();
    const m = (settings.aiModel || '').trim();
    if (u) next.aiCustomBaseUrl = u;
    if (m) next.aiCustomModel = m;
  }
  return next;
}

/** 在平台间切换：无损记住原平台 Key（及 custom 的地址/模型），按目标平台完整度判断是否可直接自动保存 */
export function switchAiProviderSettings(
  prev: AppSettings,
  nextProvider: AppSettings['aiProvider']
): { next: AppSettings; canAutoSave: boolean } {
  if (prev.aiProvider === nextProvider) {
    return { next: prev, canAutoSave: false };
  }
  const snapped = snapshotProviderSettings(prev);
  const memo = snapped.aiApiKeys || {};
  const nextKey = memo[nextProvider] ?? '';

  if (nextProvider === 'custom') {
    const nextUrl = snapped.aiCustomBaseUrl || '';
    const nextModel = snapped.aiCustomModel || '';
    const next: AppSettings = {
      ...snapped,
      aiProvider: 'custom',
      aiBaseUrl: nextUrl,
      aiModel: nextModel,
      aiApiKey: nextKey,
      aiApiKeys: memo,
    };
    return {
      next,
      canAutoSave: Boolean(nextKey.trim() && nextUrl.trim() && nextModel.trim()),
    };
  }

  const preset = AI_PROVIDER_PRESETS[nextProvider];
  const next: AppSettings = {
    ...snapped,
    aiProvider: nextProvider,
    aiBaseUrl: preset.baseUrl,
    aiModel: preset.model,
    aiApiKey: nextKey,
    aiApiKeys: memo,
  };
  return {
    next,
    canAutoSave: Boolean(nextKey.trim()),
  };
}

/** 云端同步设置无损合并：主配置按 updatedAt 取新，各平台非空 aiApiKeys 与 custom 配置双侧无损并集（较新端优先） */
export function mergeAppSettingsForSync(
  localRaw: Partial<AppSettings> | undefined | null,
  remoteRaw: Partial<AppSettings>,
  localUpdated: number,
  remoteUpdated: number
): { merged: AppSettings; changed: boolean } {
  const remoteNorm = normalizeAppSettings(remoteRaw);
  if (!localRaw) {
    return {
      merged: { ...remoteNorm, updatedAt: remoteUpdated },
      changed: true,
    };
  }
  const localNorm = normalizeAppSettings(localRaw);
  const remoteWins = remoteUpdated >= localUpdated;
  const primary = remoteWins ? remoteNorm : localNorm;
  const secondary = remoteWins ? localNorm : remoteNorm;

  const mergedKeys: Partial<Record<AppSettings['aiProvider'], string>> = {
    ...(secondary.aiApiKeys || {}),
    ...(primary.aiApiKeys || {}),
  };
  const customBaseUrl = primary.aiCustomBaseUrl || secondary.aiCustomBaseUrl;
  const customModel = primary.aiCustomModel || secondary.aiCustomModel;
  const activeKey = primary.aiApiKey || mergedKeys[primary.aiProvider] || '';
  if (activeKey) {
    mergedKeys[primary.aiProvider] = activeKey;
  }

  const merged: AppSettings = {
    ...primary,
    aiApiKey: activeKey,
    aiApiKeys: mergedKeys,
    aiCustomBaseUrl: customBaseUrl,
    aiCustomModel: customModel,
    updatedAt: Math.max(localUpdated, remoteUpdated),
  };

  const keysChanged =
    JSON.stringify(localNorm.aiApiKeys || {}) !== JSON.stringify(mergedKeys) ||
    localNorm.aiCustomBaseUrl !== customBaseUrl ||
    localNorm.aiCustomModel !== customModel;

  return {
    merged,
    changed: remoteWins || keysChanged,
  };
}

export function createDefaultItems(counts?: Record<number, number>): DiameterItem[] {
  return DEFAULT_DIAMETER_TABLE.map((row) => ({
    diameter: row.diameter,
    unitVolume: row.unitVolume,
    count: Math.max(0, Math.round(Number(counts?.[row.diameter] ?? 0)) || 0),
  }));
}

export function createDefaultDeductions(settings: AppSettings): OrderDeductions {
  return {
    handlingLabel: '归堆费',
    handlingMode: 'fixed',
    handlingValue: 0,
    rotLabel: '烂木头',
    rotMode: 'fixed',
    rotCount: 0,
    rotUnitPrice: Math.abs(settings.defaultRotUnitPrice),
    rotFixedAmount: 0,
  };
}

export function getTodayStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 校验 YYYY-MM-DD 是否为真实存在的日历日期（拦截如 2026-02-30） */
export function isValidCalendarDate(dateStr: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mon = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mon - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mon - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * 将 AI 识别出的原始手写日期（如 "10.16日"、"11.8"、"2026/11/8"、"2026-11-8"、"10月16日"）
 * 统一归一化为严格合法的 YYYY-MM-DD：
 * - 优先解析第一手抄录 dateRaw，彻底避免 AI 转格式时少补 0 或看错日字导致被静默丢弃成“今天”
 * - 仅月日无年份时自动补全年份；若补成年份比今天晚超 30 天（如年初补录去年底旧单），自动回退一年
 * - 若 dateRaw 含阿拉伯数字但明显非法（如 "11.88"），拒绝采用 parsedDate 中可能编造的日期
 */
export function resolveRecognizedDate(
  rawDate: unknown,
  parsedDate: unknown,
  referenceDateStr: string = getTodayStr()
): string | undefined {
  const refValid = isValidCalendarDate(referenceDateStr) ? referenceDateStr : getTodayStr();
  const [refY, refM, refD] = refValid.split('-').map(Number);
  const refUtcMs = Date.UTC(refY, refM - 1, refD);
  const minYear = refY - 3;
  const maxYear = refY + 1;

  const pad2 = (n: number) => String(n).padStart(2, '0');
  const formatCandidate = (y: number, m: number, d: number): string | undefined => {
    if (y < minYear || y > maxYear || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
    const str = `${y}-${pad2(m)}-${pad2(d)}`;
    return isValidCalendarDate(str) ? str : undefined;
  };

  const normalizeText = (v: unknown): string => {
    if (typeof v !== 'string') return '';
    return v
      .trim()
      // 全角数字转半角
      .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
      .replace(/[．。、·•・]/g, '.')
      .replace(/／/g, '/')
      .replace(/[－—–]/g, '-')
      .replace(/^(?:日期|时间)\s*[:：]?\s*/, '')
      .replace(/\.+$/, '')
      .trim();
  };

  /** 将中文公历月/日数字（1~31，如 一、十、十一、十六、二十八、三十一）转为整数 */
  const parseChineseNum = (s: string, maxVal: number): number | undefined => {
    const clean = s.trim();
    if (!clean) return undefined;
    if (/^\d{1,2}$/.test(clean)) {
      const n = Number(clean);
      return n >= 1 && n <= maxVal ? n : undefined;
    }
    const digitMap: Record<string, number> = {
      一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
    };
    let val = 0;
    if (clean === '十') {
      val = 10;
    } else if (clean.includes('十')) {
      const [tensStr, onesStr] = clean.split('十');
      if (tensStr.length > 1 || onesStr.length > 1) return undefined;
      const tens = tensStr === '' ? 1 : digitMap[tensStr];
      const ones = onesStr === '' ? 0 : digitMap[onesStr];
      if (tens === undefined || ones === undefined) return undefined;
      val = tens * 10 + ones;
    } else if (clean.length === 1 && digitMap[clean] !== undefined) {
      val = digitMap[clean];
    } else {
      return undefined;
    }
    return val >= 1 && val <= maxVal ? val : undefined;
  };

  /** 根据月、日补全合理年份（含跨年回退与允许年份内的最近闰日查找） */
  const resolveMonthDayYear = (mon: number, day: number): string | undefined => {
    if (mon < 1 || mon > 12 || day < 1 || day > 31) return undefined;

    let y = refY;
    let cand = formatCandidate(y, mon, day);
    if (!cand && mon === 2 && day === 29) {
      for (let tryY = refY - 1; tryY >= minYear; tryY--) {
        const leapCand = formatCandidate(tryY, mon, day);
        if (leapCand) {
          y = tryY;
          cand = leapCand;
          break;
        }
      }
    }
    if (!cand) return undefined;

    // 跨年兜底：补成当年后若比基准日还晚超过 30 天（例如 1 月扫去年 12.25日），自动回退上一年
    const candUtcMs = Date.UTC(y, mon - 1, day);
    if (candUtcMs - refUtcMs > 30 * 86_400_000) {
      const prevYearCand = formatCandidate(y - 1, mon, day);
      if (prevYearCand) return prevYearCand;
    }
    return cand;
  };

  const parseCandidate = (text: string): string | undefined => {
    if (!text) return undefined;

    // 1. 完整 4 位年份：2026-11-8 / 2026/10/16 / 2026.10.16 / 2026年10月16日
    let m = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?$/.exec(text);
    if (m) {
      return formatCandidate(Number(m[1]), Number(m[2]), Number(m[3]));
    }

    // 2. 两位年份：26.11.8 / 26-11-8 / 26/11/8（仅限落在近几年合理范围内，防误拆非日期串）
    m = /^(\d{2})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*[日号]?$/.exec(text);
    if (m) {
      return formatCandidate(2000 + Number(m[1]), Number(m[2]), Number(m[3]));
    }

    // 3. 仅月日（最常见手写格式）：10.16日 / 10·16日 / 11.8日 / 10/16 / 10-16 / 10月16日
    m = /^(\d{1,2})\s*(?:[./-]|月)\s*(\d{1,2})\s*[日号]?$/.exec(text);
    if (m) {
      return resolveMonthDayYear(Number(m[1]), Number(m[2]));
    }

    // 4. 中文公历月日（如 十月十六日、十一月八号；排除带「初」字的农历写法防公农历混用）
    m = /^([一二三四五六七八九十\d]{1,2})\s*月\s*([一二三四五六七八九十\d]{1,3})\s*[日号]?$/.exec(text);
    if (m) {
      const mon = parseChineseNum(m[1], 12);
      const day = parseChineseNum(m[2], 31);
      if (mon !== undefined && day !== undefined) {
        return resolveMonthDayYear(mon, day);
      }
    }

    return undefined;
  };

  const cleanRaw = normalizeText(rawDate);
  const cleanParsed = normalizeText(parsedDate);

  // 只要 dateRaw 非空，一律以第一手抄录为准：无法解析（如 "无"、"看不清"、"11.88"）直接判未识别并标黄，绝不采信 AI 猜测的 date
  if (cleanRaw) {
    return parseCandidate(cleanRaw);
  }

  return parseCandidate(cleanParsed);
}

export function getCurrentMonthStr(): string {
  return getTodayStr().slice(0, 7);
}

/**
 * 与 Excel ROUND(x, digits) 100% 一致的远离零四舍五入
 * （避免 JS Math.round(-4.5) === -4 而 Excel ROUND(-4.5, 0) === -5 的负数差异）
 */
export function roundTo(num: number, digits: number): number {
  if (!Number.isFinite(num) || num === 0) return 0;
  const sign = num < 0 ? -1 : 1;
  const factor = Math.pow(10, digits);
  const scaled = Number((Math.abs(num) * factor).toPrecision(12));
  const rounded = Math.round(scaled) / factor;
  return rounded === 0 ? 0 : sign * rounded;
}

export function calculateOrder(
  order: Pick<TimberOrder, 'items' | 'prices' | 'deductions' | 'roundDown' | 'integerAmount'>
): CalculatedOrder {
  const moneyDigits = order.integerAmount ? 0 : 2;
  const rowVolumes = order.items.map((item) =>
    roundTo(item.unitVolume * (Number(item.count) || 0), 6)
  );

  // 0..2 => 4,6,8cm; 3..4 => 10,12cm; 5..14 => 14..32cm
  const tier1Volume = roundTo(rowVolumes.slice(0, 3).reduce((a, b) => a + b, 0), 6);
  const tier2Volume = roundTo(rowVolumes.slice(3, 5).reduce((a, b) => a + b, 0), 6);
  const tier3Volume = roundTo(rowVolumes.slice(5).reduce((a, b) => a + b, 0), 6);

  const totalVolume = roundTo(tier1Volume + tier2Volume + tier3Volume, 6);
  const volume10Plus = roundTo(tier2Volume + tier3Volume, 6);
  const totalCount = order.items.reduce((sum, item) => sum + (Number(item.count) || 0), 0);
  // 保留原始除法精度，仅在展示时保留两位小数，与 Excel 0.00% 100% 一致
  const ratio14Plus = volume10Plus > 0 ? tier3Volume / volume10Plus : 0;

  const tier1Amount = roundTo(tier1Volume * (Number(order.prices.tier1) || 0), moneyDigits);
  const tier2Amount = roundTo(tier2Volume * (Number(order.prices.tier2) || 0), moneyDigits);
  const tier3Amount = roundTo(tier3Volume * (Number(order.prices.tier3) || 0), moneyDigits);
  const woodTotalAmount = roundTo(tier1Amount + tier2Amount + tier3Amount, moneyDigits);

  const d = order.deductions;
  // 扣费统一按扣款算（输入正数 12 或 680 自动扣款，同时兼容历史数据里的负数）
  const handlingAbs = Math.abs(Number(d.handlingValue) || 0);
  const handlingAmount =
    d.handlingMode === 'per_cubic'
      ? roundTo(-totalVolume * handlingAbs, moneyDigits)
      : roundTo(-handlingAbs, moneyDigits);

  const rotAmount =
    d.rotMode === 'per_piece'
      ? roundTo(-Math.abs(Number(d.rotCount) || 0) * Math.abs(Number(d.rotUnitPrice) || 0), moneyDigits)
      : roundTo(-Math.abs(Number(d.rotFixedAmount) || 0), moneyDigits);

  const rawFinal = roundTo(woodTotalAmount + handlingAmount + rotAmount, moneyDigits);
  const finalAmount =
    !order.integerAmount && order.roundDown ? Math.floor(rawFinal) : rawFinal;

  return {
    rowVolumes,
    tier1Volume,
    tier2Volume,
    tier3Volume,
    totalVolume,
    volume10Plus,
    totalCount,
    ratio14Plus,
    tier1Amount,
    tier2Amount,
    tier3Amount,
    woodTotalAmount,
    handlingAmount,
    rotAmount,
    finalAmount,
  };
}

/**
 * 智能凑单算法：从候选未报账单据中，选出一组最接近目标金额（优先 >= 目标金额且超出最少；若总和不足则全选）的单据 ID
 */
export function pickOrdersForTarget(
  orders: TimberOrder[],
  targetAmount: number
): string[] {
  if (orders.length === 0 || targetAmount <= 0) return [];

  const scored = orders
    .map((o) => ({
      id: o.id,
      amount: Math.max(0, calculateOrder(o).finalAmount),
      date: o.date,
    }))
    .filter((x) => x.amount > 0);

  const totalAll = scored.reduce((s, x) => s + x.amount, 0);
  if (totalAll <= targetAmount) {
    return scored.map((x) => x.id);
  }

  // 按金额降序做多策略贪心 + 局部交换优化（对百级单据毫秒级完成，精度高）
  const byDesc = [...scored].sort((a, b) => b.amount - a.amount);
  const byDate = [...scored].sort((a, b) => a.date.localeCompare(b.date));

  // 严格比较两个总和：优先达标 (>= targetAmount)，同为达标时超出越少越好；同为未达标时越接近越好
  const isBetterSum = (candidate: number, current: number): boolean => {
    const candMet = candidate >= targetAmount - 0.005;
    const currMet = current >= targetAmount - 0.005;
    if (candMet && !currMet) return true;
    if (!candMet && currMet) return false;
    if (candMet && currMet) return candidate < current - 0.005;
    return candidate > current + 0.005;
  };

  const tryGreedy = (list: typeof scored) => {
    const picked = new Set<string>();
    let sum = 0;
    for (const item of list) {
      if (sum >= targetAmount) break;
      picked.add(item.id);
      sum = roundTo(sum + item.amount, 2);
    }
    const pickedArr = () => list.filter((x) => picked.has(x.id));
    const unpickedArr = () => list.filter((x) => !picked.has(x.id));

    for (let iter = 0; iter < 50; iter++) {
      let improved = false;
      // 1. 尝试去掉一张多余的单（仍须达标）
      for (const p of pickedArr()) {
        const nextSum = roundTo(sum - p.amount, 2);
        if (isBetterSum(nextSum, sum)) {
          picked.delete(p.id);
          sum = nextSum;
          improved = true;
          break;
        }
      }
      if (improved) continue;

      // 2. 尝试 1 换 1（禁止未达标替换已达标）
      for (const p of pickedArr()) {
        for (const u of unpickedArr()) {
          const nextSum = roundTo(sum - p.amount + u.amount, 2);
          if (isBetterSum(nextSum, sum)) {
            picked.delete(p.id);
            picked.add(u.id);
            sum = nextSum;
            improved = true;
            break;
          }
        }
        if (improved) break;
      }
      if (!improved) break;
    }

    return { ids: Array.from(picked), sum };
  };

  const c1 = tryGreedy(byDesc);
  const c2 = tryGreedy(byDate);
  return isBetterSum(c2.sum, c1.sum) ? c2.ids : c1.ids;
}

export function formatMoney(val: number, integerOnly = false): string {
  const isWhole = integerOnly || Number.isInteger(val);
  return val.toLocaleString('zh-CN', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: integerOnly ? 0 : 2,
  });
}

export function formatVolume(val: number): string {
  return Number(val.toFixed(4)).toString();
}

export interface PriceFormulaEntry {
  tier?: string | null;
  volume?: number | string | null;
  unitPrice?: number | string | null;
  amount?: number | string | null;
}

/** 兼容紧凑数组 ["tier23", 32.955, 750, 24716] 与对象 { tier, volume, unitPrice, amount } 两种算式格式 */
function normalizeFormulaEntry(item: unknown): PriceFormulaEntry | null {
  if (!item || typeof item !== 'object') return null;
  if (Array.isArray(item)) {
    if (item.length < 2) return null;
    return {
      tier: typeof item[0] === 'string' ? item[0] : undefined,
      volume: item[1] as number | string | null,
      unitPrice: item[2] as number | string | null,
      amount: item[3] as number | string | null,
    };
  }
  return item as PriceFormulaEntry;
}

/**
 * 解析 AI 返回的分段根数（支持整数如 112 或分段原子数组如 [14, 16] / [99, 158]）：
 * - 常规直接对各分段独立小计求和（避免大模型在脑子里心算加法出错）；
 * - 数学总账自动消歧：若 10cm+ 某径级返回多段数组，且求和后 10cm+ 总方数明显偏离纸面总账 (>0.25方)，
 *   但改取数组中与该行手写方数匹配的某一项（累计总数）后能让 10cm+ 总方数与纸面总账严丝合缝 (<=0.05方)，
 *   则自动采信该累计总数，根治上下分段续行重复叠加。
 */
export function resolveSegmentedCounts(
  rawCounts: Record<string, unknown>,
  rawHandwrittenVolumes?: Record<string, unknown>,
  rawFormulas?: unknown
): Record<number, number> {
  const unitVolMap = new Map<number, number>(
    DEFAULT_DIAMETER_TABLE.map((r) => [r.diameter, r.unitVolume])
  );
  const segmentsMap: Record<number, number[]> = {};
  const counts: Record<number, number> = {};

  for (const [k, v] of Object.entries(rawCounts)) {
    const d = Number(k);
    if (!unitVolMap.has(d)) continue;
    if (v === null || v === undefined || v === '') continue;

    if (Array.isArray(v)) {
      const segs: number[] = [];
      for (const item of v) {
        if (item === null || item === undefined || item === '') continue;
        if (typeof item !== 'number' && typeof item !== 'string') {
          throw new Error(`AI 返回了异常的根数格式（${d}cm: ${String(item)}），请点「重新识别」重试`);
        }
        const n = Number(item);
        if (!Number.isFinite(n) || n < 0 || n > 9999 || !Number.isInteger(n)) {
          throw new Error(`AI 返回了异常的根数格式（${d}cm: ${String(item)}），请点「重新识别」重试`);
        }
        if (n > 0) segs.push(n);
      }
      if (segs.length > 0) {
        segmentsMap[d] = segs;
        counts[d] = segs.reduce((a, b) => a + b, 0);
      }
      continue;
    }

    if (typeof v !== 'number' && typeof v !== 'string') {
      throw new Error(`AI 返回了异常的根数格式（${d}cm: ${String(v)}），请点「重新识别」重试`);
    }
    const num = Number(v);
    if (!Number.isFinite(num) || num < 0 || num > 9999 || !Number.isInteger(num)) {
      throw new Error(`AI 返回了异常的根数格式（${d}cm: ${String(v)}），请点「重新识别」重试`);
    }
    if (num > 0) {
      counts[d] = num;
    }
  }

  // 仅当存在 10cm+ 多段数组且纸上有经过乘积验算的 10cm+ 总账方数时，尝试精确数学消歧
  const multi10Plus = Object.entries(segmentsMap)
    .map(([dk, segs]) => ({ d: Number(dk), segs }))
    .filter((x) => x.d >= 10 && x.segs.length >= 2);
  if (multi10Plus.length === 0 || !rawFormulas) return counts;

  const checks = resolvePaperVolumeChecks(rawFormulas, counts);
  const tenPlusCheck = checks.find((c) => c.scope === '10plus' || c.scope === '10plus_or_total');
  if (!tenPlusCheck) return counts;

  const calc10PlusVol = (cMap: Record<number, number>) => {
    let sum = 0;
    for (const [dk, cnt] of Object.entries(cMap)) {
      const d = Number(dk);
      if (d >= 10 && cnt > 0) {
        sum += cnt * (unitVolMap.get(d) || 0);
      }
    }
    return roundTo(sum, 4);
  };

  const currentVol10 = calc10PlusVol(counts);
  const currentDiff = Math.abs(currentVol10 - tenPlusCheck.paperVolume);
  if (currentDiff <= 0.25) return counts;

  const hwVols = rawHandwrittenVolumes || {};
  for (const { d, segs } of multi10Plus) {
    const uVol = unitVolMap.get(d) || 0;
    if (uVol <= 0) continue;
    const rawV = hwVols[String(d)];
    const parsedV =
      rawV !== null && rawV !== undefined && rawV !== '' && typeof rawV !== 'boolean'
        ? Number(rawV)
        : NaN;
    const inferredFromHw =
      Number.isFinite(parsedV) && parsedV > 0 && parsedV < 100
        ? Math.round(parsedV / uVol)
        : null;
    const hwValid =
      inferredFromHw !== null &&
      Math.abs(parsedV - roundTo(inferredFromHw * uVol, 4)) <= Math.min(0.01, uVol * 0.2);

    // 优先检查与该行手写方数精确吻合的单段元素；若无行方数，则检查末段累计总数是否恰好让总账误差归零
    const candidates = hwValid
      ? segs.filter((s) => s === inferredFromHw)
      : [segs[segs.length - 1]];

    for (const cand of candidates) {
      const trialVol = roundTo(currentVol10 - (counts[d] - cand) * uVol, 4);
      if (Math.abs(trialVol - tenPlusCheck.paperVolume) <= 0.05) {
        counts[d] = cand;
        return counts;
      }
    }
  }

  return counts;
}

/**
 * 结合手写单「方数 × 单价 = 金额」算式做数学交叉验算与自动纠偏：
 * - 先拦截离谱异常值（单价限定在 100~5000 元/方，避免把金额或根数误当单价）
 * - 小方数取整算式（如 0.062×650=40）若原手写单价回代误差 <= 容差，直接保留原价 650 不误改
 * - 涂改/连笔导致单价读偏（如 15.099×780=11324）或漏读时，自动用 金额÷方数 反算纠回精准单价（750）
 * - 若公式未标 tier，自动与本次已识别各档方数比对归属；最后遵循方案 B 补齐中/大材单头缺失
 */
export function resolveRecognizedPrices(
  rawPrices: Record<string, unknown> | undefined,
  rawFormulas: unknown,
  counts: Record<number, number>
): { tier1?: number; tier2?: number; tier3?: number } {
  const MIN_PRICE = 100;
  const MAX_PRICE = 5000;

  const parseNum = (v: unknown): number | undefined => {
    if (typeof v !== 'number' && typeof v !== 'string') return undefined;
    if (typeof v === 'string' && !v.trim()) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const parsePrice = (v: unknown): number | undefined => {
    const n = parseNum(v);
    return n !== undefined && n >= MIN_PRICE && n <= MAX_PRICE ? n : undefined;
  };

  const prices: { tier1?: number; tier2?: number; tier3?: number } = {};
  if (rawPrices && typeof rawPrices === 'object') {
    const t1 = parsePrice(rawPrices.tier1);
    const t2 = parsePrice(rawPrices.tier2);
    const t3 = parsePrice(rawPrices.tier3);
    if (t1 !== undefined) prices.tier1 = t1;
    if (t2 !== undefined) prices.tier2 = t2;
    if (t3 !== undefined) prices.tier3 = t3;
  }

  // 根据本次已识别根数计算各档理论方数，用于算式缺少 tier 时自动判别归属
  let tier1Vol = 0;
  let tier2Vol = 0;
  let tier3Vol = 0;
  for (const row of DEFAULT_DIAMETER_TABLE) {
    const c = Number(counts[row.diameter]) || 0;
    if (c <= 0) continue;
    const v = c * row.unitVolume;
    if (row.diameter <= 8) tier1Vol += v;
    else if (row.diameter <= 12) tier2Vol += v;
    else tier3Vol += v;
  }
  const vol10Plus = tier2Vol + tier3Vol;
  const totalVol = tier1Vol + vol10Plus;

  const inferTierByVolume = (vol: number): 'tier1' | 'tier2' | 'tier3' | 'tier23' | undefined => {
    const candidates: Array<{ tier: 'tier1' | 'tier2' | 'tier3' | 'tier23'; ref: number }> = [];
    if (vol10Plus > 0) candidates.push({ tier: 'tier23', ref: vol10Plus });
    if (vol10Plus > 0 && totalVol > 0 && Math.abs(totalVol - vol10Plus) > 0.005) {
      candidates.push({ tier: 'tier23', ref: totalVol });
    }
    if (tier1Vol > 0) candidates.push({ tier: 'tier1', ref: tier1Vol });
    if (tier2Vol > 0) candidates.push({ tier: 'tier2', ref: tier2Vol });
    if (tier3Vol > 0) candidates.push({ tier: 'tier3', ref: tier3Vol });

    let best: { tier: 'tier1' | 'tier2' | 'tier3' | 'tier23'; diff: number } | null = null;
    for (const c of candidates) {
      const diff = Math.abs(vol - c.ref);
      const limit = Math.max(0.05, c.ref * 0.03);
      if (diff <= limit && (!best || diff < best.diff)) {
        best = { tier: c.tier, diff };
      }
    }
    return best?.tier;
  };

  const isPureSmallOrder = vol10Plus === 0 && tier1Vol > 0;
  let hasLargeFormulaExceedingSmall = false;

  const exactLocked = new Set<'tier1' | 'tier2' | 'tier3'>();
  const assignPrice = (
    tier: 'tier1' | 'tier2' | 'tier3' | 'tier23' | undefined,
    price: number,
    isExact: boolean
  ) => {
    const targets: Array<'tier1' | 'tier2' | 'tier3'> =
      tier === 'tier23' ? ['tier2', 'tier3'] : tier ? [tier] : [];
    for (const t of targets) {
      // 已被精确算式锁定的档位，不允许后续不严丝合缝的算式反向覆盖
      if (!isExact && exactLocked.has(t)) continue;
      prices[t] = price;
      if (isExact) exactLocked.add(t);
    }
  };

  if (Array.isArray(rawFormulas)) {
    for (const item of rawFormulas) {
      const f = normalizeFormulaEntry(item);
      if (!f) continue;
      const vol = parseNum(f.volume);
      const amt = parseNum(f.amount);
      const rawUnit = parsePrice(f.unitPrice);

      let resolvedPrice: number | undefined;
      let isExact = false;
      if (vol !== undefined && amt !== undefined) {
        const tol = Math.max(1.5, vol * 0.25);
        if (rawUnit !== undefined && Math.abs(vol * rawUnit - amt) <= tol) {
          // 手写单价与算式严丝合缝（含小方数取整误差），直接采信手写值
          resolvedPrice = rawUnit;
          isExact = true;
        } else {
          const derived = amt / vol;
          // 仅在方数足够大（>=1.5方）或无手写单价时允许用 金额÷方数 反算纠偏，防止小材漏抄方数（如 0.5362->0.362）把 680 错算成 1010
          const allowOverrideRaw =
            rawUnit === undefined ||
            (vol >= 1.5 && Math.abs(derived - rawUnit) / rawUnit <= 0.25);
          if (allowOverrideRaw && derived >= MIN_PRICE && derived <= MAX_PRICE) {
            const round10 = Math.round(derived / 10) * 10;
            const round5 = Math.round(derived / 5) * 5;
            const round1 = Math.round(derived);
            // 严格按真实取整误差（<=1.2元，或整十单价 <= max(2.0, vol*0.08)）校验，杜绝把扣费后实付反算成 709/769/753 怪价
            if (Math.abs(vol * round10 - amt) <= Math.max(2.0, vol * 0.08)) {
              resolvedPrice = round10;
              isExact = true;
            } else if (Math.abs(vol * round5 - amt) <= 1.5) {
              resolvedPrice = round5;
              isExact = true;
            } else if (rawUnit === undefined && Math.abs(vol * round1 - amt) <= 1.2) {
              resolvedPrice = round1;
              isExact = true;
            }
          }
        }
      }
      if (resolvedPrice === undefined && rawUnit !== undefined) {
        resolvedPrice = rawUnit;
      }
      if (resolvedPrice === undefined) continue;

      const rawTier = typeof f.tier === 'string' ? f.tier.trim().toLowerCase() : '';
      let tier: 'tier1' | 'tier2' | 'tier3' | 'tier23' | undefined;
      if (rawTier === 'tier1' || rawTier === 'tier2' || rawTier === 'tier3' || rawTier === 'tier23') {
        tier = rawTier;
      } else if (vol !== undefined) {
        tier = inferTierByVolume(vol);
      }

      // 纯小材单（无 10cm+ 木头）：若算式方数贴合小材方数，强行归入 tier1 防模型误标成 tier23；
      // 若算式方数远大于小材方数（疑似漏读了全部中大材），则保留原档位不误污染小材单价
      if (isPureSmallOrder) {
        const matchesSmall =
          vol === undefined || vol <= Math.max(tier1Vol * 1.5, tier1Vol + 1.0);
        if (matchesSmall) {
          tier = 'tier1';
        } else {
          hasLargeFormulaExceedingSmall = true;
        }
      }

      assignPrice(tier, resolvedPrice, isExact);
    }
  }

  // 纯小材单收口：若无大单算式且仅有错填的 tier2/tier3，迁入 tier1 并清理被小材低价污染的 tier2/tier3
  if (isPureSmallOrder && !hasLargeFormulaExceedingSmall) {
    if (prices.tier1 === undefined && (prices.tier2 !== undefined || prices.tier3 !== undefined)) {
      prices.tier1 = prices.tier2 ?? prices.tier3;
    }
    delete prices.tier2;
    delete prices.tier3;
  } else {
    // 杉原木行业常态：中材(10-12)与大材(14以上)默认同价；若仅识别出其中一档，自动补齐另一档防劈叉
    if (prices.tier2 && !prices.tier3) prices.tier3 = prices.tier2;
    if (prices.tier3 && !prices.tier2) prices.tier2 = prices.tier3;
  }

  return prices;
}

/**
 * 从 AI 抄录的纸面算式（priceFormulas）中提取经过乘积验算的纸面总方数基线，
 * 严格按小材 / 10cm以上 分组，用于核对页实时对账防漏整行（如千问漏 22cm 却 0 标黄）。
 */
export function resolvePaperVolumeChecks(
  rawFormulas: unknown,
  counts: Record<number, number>
): PaperVolumeCheck[] {
  if (!Array.isArray(rawFormulas) || rawFormulas.length === 0) return [];

  const parsePos = (v: unknown): number | undefined => {
    if (typeof v !== 'number' && typeof v !== 'string') return undefined;
    if (typeof v === 'string' && !v.trim()) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };

  let tier1Vol = 0;
  let vol10Plus = 0;
  for (const row of DEFAULT_DIAMETER_TABLE) {
    const c = Number(counts[row.diameter]) || 0;
    if (c <= 0) continue;
    const v = c * row.unitVolume;
    if (row.diameter <= 8) tier1Vol += v;
    else vol10Plus += v;
  }

  const valid: Array<{ tier: string; vol: number }> = [];
  for (const item of rawFormulas) {
    const f = normalizeFormulaEntry(item);
    if (!f) continue;
    const vol = parsePos(f.volume);
    if (vol === undefined || vol >= 200) continue;
    const unit = parsePos(f.unitPrice);
    const amt = parsePos(f.amount);
    // 只要同时提供了单价和金额，先做乘法验算拦截 AI 乱抄的脏方数
    if (unit !== undefined && amt !== undefined) {
      if (unit < 100 || unit > 5000) continue;
      const err = Math.abs(vol * unit - amt);
      const tol = Math.max(3, vol * 1.5, amt * 0.015);
      if (err > tol) continue;
    } else if (unit !== undefined && (unit < 100 || unit > 5000)) {
      continue;
    }
    const rawTier = typeof f.tier === 'string' ? f.tier.trim().toLowerCase() : '';
    valid.push({ tier: rawTier, vol: roundTo(vol, 4) });
  }
  if (valid.length === 0) return [];

  const t1Items = valid.filter((x) => x.tier === 'tier1');
  const t23Items = valid.filter((x) => x.tier === 'tier23');
  const t2Items = valid.filter((x) => x.tier === 'tier2');
  const t3Items = valid.filter((x) => x.tier === 'tier3');
  const untaggedItems = valid.filter(
    (x) => !['tier1', 'tier2', 'tier3', 'tier23'].includes(x.tier)
  );

  const checks: PaperVolumeCheck[] = [];
  const t1Sum = t1Items.length > 0 ? roundTo(t1Items.reduce((s, x) => s + x.vol, 0), 4) : 0;

  let tenPlusPaper = 0;
  if (t23Items.length > 0) {
    tenPlusPaper = Math.max(...t23Items.map((x) => x.vol));
  } else if (t2Items.length > 0 && t3Items.length > 0) {
    tenPlusPaper = roundTo(
      t2Items.reduce((s, x) => s + x.vol, 0) + t3Items.reduce((s, x) => s + x.vol, 0),
      4
    );
  }

  if (tenPlusPaper > 0) {
    if (t1Sum > 0) {
      // 有大中木头总账时只紧盯 10cm+ 总账防大漏行，避免纸面小材分多处写漏抄一笔时误报小材差
      checks.push({ scope: '10plus', paperVolume: tenPlusPaper, label: '10cm以上总方数' });
    } else {
      checks.push({
        scope: '10plus_or_total',
        paperVolume: tenPlusPaper,
        label: '纸面总账方数',
      });
    }
  } else if (t1Sum > 0) {
    checks.push({ scope: 'tier1', paperVolume: t1Sum, label: '小材(4~8cm)方数' });
  } else if (untaggedItems.length === 1) {
    checks.push({
      scope: vol10Plus === 0 && tier1Vol > 0 ? 'total' : '10plus_or_total',
      paperVolume: untaggedItems[0].vol,
      label: '纸面总账方数',
    });
  }

  return checks;
}

export interface PaperVolumeWarning {
  scope: PaperVolumeCheck['scope'];
  label: string;
  paperVolume: number;
  actualVolume: number;
  diffVolume: number;
  message: string;
}

/** 结合核对页实时计算结果动态评估纸面方数差异：偏差 > threshold 才预警，补齐漏行后实时自动消退 */
export function evaluatePaperVolumeWarnings(
  checks: PaperVolumeCheck[],
  calc: Pick<CalculatedOrder, 'tier1Volume' | 'volume10Plus' | 'totalVolume'>,
  threshold = 0.25
): PaperVolumeWarning[] {
  const warnings: PaperVolumeWarning[] = [];
  for (const ck of checks) {
    if (!Number.isFinite(ck.paperVolume) || ck.paperVolume <= 0) continue;
    let actual = calc.totalVolume;
    let displayLabel = ck.label;
    if (ck.scope === 'tier1') {
      actual = calc.tier1Volume;
    } else if (ck.scope === '10plus') {
      actual = calc.volume10Plus;
    } else if (ck.scope === '10plus_or_total') {
      if (calc.volume10Plus > 0) {
        const d10 = Math.abs(calc.volume10Plus - ck.paperVolume);
        const dAll = Math.abs(calc.totalVolume - ck.paperVolume);
        actual = d10 <= dAll ? calc.volume10Plus : calc.totalVolume;
        displayLabel = d10 <= dAll ? '10cm以上方数' : '全单总方数';
      } else {
        actual = calc.totalVolume;
      }
    }
    const diff = roundTo(actual - ck.paperVolume, 4);
    if (Math.abs(diff) > threshold) {
      const dir = diff < 0 ? `少了 ${formatVolume(Math.abs(diff))}` : `多了 ${formatVolume(diff)}`;
      warnings.push({
        scope: ck.scope,
        label: displayLabel,
        paperVolume: ck.paperVolume,
        actualVolume: actual,
        diffVolume: diff,
        message: `${displayLabel}对账提醒：纸上写 ${formatVolume(ck.paperVolume)} 方，当前合计 ${formatVolume(actual)} 方（${dir} 方），请检查是否漏行或串行`,
      });
    }
  }
  return warnings;
}

export type OrderExportStatus = 'unexported' | 'exported' | 'modified';

/** 判断单张检码单的导出状态：未导出 / 已导出 / 已改未重导 */
export function getOrderExportStatus(
  order: Pick<TimberOrder, 'exportedAt' | 'exportedDirty'>
): OrderExportStatus {
  if (!order.exportedAt) return 'unexported';
  return order.exportedDirty ? 'modified' : 'exported';
}

/** 比较两版单据在导出 Excel 的核心内容上是否发生变化（标记报账/仅打开查看不会误触发） */
export function hasExportRelevantChanges(prev: TimberOrder, next: TimberOrder): boolean {
  if (
    (prev.customerName || '') !== (next.customerName || '') ||
    (prev.customerPhone || '') !== (next.customerPhone || '') ||
    (prev.date || '') !== (next.date || '') ||
    (prev.companyName || '') !== (next.companyName || '') ||
    Boolean(prev.integerAmount) !== Boolean(next.integerAmount) ||
    Boolean(prev.roundDown) !== Boolean(next.roundDown)
  ) {
    return true;
  }

  if (
    prev.prices.tier1 !== next.prices.tier1 ||
    prev.prices.tier2 !== next.prices.tier2 ||
    prev.prices.tier3 !== next.prices.tier3
  ) {
    return true;
  }

  const pd = prev.deductions;
  const nd = next.deductions;
  if (
    (pd.handlingLabel || '归堆费') !== (nd.handlingLabel || '归堆费') ||
    pd.handlingMode !== nd.handlingMode ||
    (Number(pd.handlingValue) || 0) !== (Number(nd.handlingValue) || 0) ||
    (pd.rotLabel || '烂木头') !== (nd.rotLabel || '烂木头') ||
    pd.rotMode !== nd.rotMode ||
    (Number(pd.rotCount) || 0) !== (Number(nd.rotCount) || 0) ||
    (Number(pd.rotUnitPrice) || 0) !== (Number(nd.rotUnitPrice) || 0) ||
    (Number(pd.rotFixedAmount) || 0) !== (Number(nd.rotFixedAmount) || 0)
  ) {
    return true;
  }

  if (prev.items.length !== next.items.length) return true;
  for (let i = 0; i < prev.items.length; i++) {
    const a = prev.items[i];
    const b = next.items[i];
    if (
      a.diameter !== b.diameter ||
      a.unitVolume !== b.unitVolume ||
      (Number(a.count) || 0) !== (Number(b.count) || 0)
    ) {
      return true;
    }
  }
  return false;
}

export interface CustomerExportSummary {
  total: number;
  exportedCount: number;
  unexportedCount: number;
  modifiedCount: number;
  pendingCount: number;
  kind: 'empty' | 'all_exported' | 'all_unexported' | 'modified_only' | 'partial';
}

/** 汇总客户名下所有单据的导出状态，供客户卡片一眼展示 */
export function summarizeCustomerExportStatus(
  orders: Array<Pick<TimberOrder, 'exportedAt' | 'exportedDirty'>>
): CustomerExportSummary {
  let exportedCount = 0;
  let unexportedCount = 0;
  let modifiedCount = 0;
  for (const o of orders) {
    const st = getOrderExportStatus(o);
    if (st === 'exported') exportedCount += 1;
    else if (st === 'modified') modifiedCount += 1;
    else unexportedCount += 1;
  }
  const total = orders.length;
  const pendingCount = unexportedCount + modifiedCount;
  let kind: CustomerExportSummary['kind'];
  if (total === 0) kind = 'empty';
  else if (pendingCount === 0) kind = 'all_exported';
  else if (unexportedCount === total) kind = 'all_unexported';
  else if (unexportedCount === 0 && modifiedCount > 0) kind = 'modified_only';
  else kind = 'partial';

  return {
    total,
    exportedCount,
    unexportedCount,
    modifiedCount,
    pendingCount,
    kind,
  };
}

export interface ParsedTally {
  full: number; // 完整「正」字个数（含满5自动进位）
  strokes: number; // 最后一个未写完「正」字的笔画数 (0~4)
  extra: number; // 同径级未画正字的独立追加根数（如“加8条”或空白补记数字）
  tallyBaseCount: number; // full * 5 + strokes（纯正字根数）
  totalCount: number; // tallyBaseCount + extra（用于与手写总根数比对）
}

function parseNonNegativeInt(v: unknown, max: number): number | null {
  if (v === undefined || v === null || v === '') return 0;
  if (typeof v === 'boolean') return null;
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  const trimmed = typeof v === 'string' ? v.trim() : v;
  if (trimmed === '') return 0;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0 || n > max) return null;
  return n;
}

const TALLY_CHAR_STROKES: Record<string, number> = {
  正: 5,
  '4': 4,
  止: 4,
  '3': 3,
  下: 3,
  上: 3,
  F: 3,
  f: 3,
  '├': 3,
  '2': 2,
  丅: 2,
  丁: 2,
  T: 2,
  t: 2,
  '┬': 2,
  '1': 1,
  一: 1,
  '-': 1,
  '—': 1,
  '─': 1,
  丨: 1,
  '|': 1,
};

const TALLY_SEPARATOR_RE = /^[\s,，、/+;；·•]+$/;

function parseTallyMarksString(marks: string): number | null {
  const trimmed = marks.trim();
  if (!trimmed) return null;
  // 拦截连续两位及以上数字（如模型误填总根数 "12"、"23"），防止被拆成 1+2=3 笔
  if (/\d{2,}/.test(trimmed)) return null;
  let totalStrokes = 0;
  for (const ch of trimmed) {
    if (TALLY_SEPARATOR_RE.test(ch)) continue;
    const s = TALLY_CHAR_STROKES[ch];
    if (s === undefined) {
      // 含非正字符号文字（如模型误填“无正字”或“0”“5”），整串拒收避免误判
      return null;
    }
    totalStrokes += s;
  }
  if (totalStrokes <= 0 || totalStrokes > 1500) return null;
  return totalStrokes;
}

/**
 * 解析单个径级的「正」字识别记录：
 * - 优先解析逐个抄录的视觉符号串 marks（如 "正正正正下" 或续行 "正正正正下 正正止"），自动满 5 笔进位；
 * - 兼容回退数值字段 { full, strokes, extra }，并安全归一化 null/undefined/""，拒绝 boolean 与越界值。
 */
export function parseTallyRecord(raw: unknown): ParsedTally | null {
  if (raw === null || raw === undefined) return null;

  let marksStr: string | undefined;
  let rawFull: unknown;
  let rawStrokes: unknown;
  let rawExtra: unknown;

  if (typeof raw === 'string') {
    marksStr = raw;
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.marks === 'string') marksStr = obj.marks;
    rawFull = obj.full;
    rawStrokes = obj.strokes;
    rawExtra = obj.extra;
  } else {
    return null;
  }

  const extra = parseNonNegativeInt(rawExtra, 500);
  if (extra === null) return null;

  let totalStrokes: number | null = null;
  if (marksStr !== undefined && marksStr.trim() !== '') {
    totalStrokes = parseTallyMarksString(marksStr);
  }

  if (totalStrokes === null && (rawFull !== undefined || rawStrokes !== undefined)) {
    const fullVal = parseNonNegativeInt(rawFull, 250);
    const strokesVal = parseNonNegativeInt(rawStrokes, 24);
    if (fullVal !== null && strokesVal !== null) {
      const sum = fullVal * 5 + strokesVal;
      if (sum > 0 && sum <= 1500) {
        totalStrokes = sum;
      }
    }
  }

  if (totalStrokes === null || totalStrokes <= 0) return null;

  const full = Math.floor(totalStrokes / 5);
  const strokes = totalStrokes % 5;
  return {
    full,
    strokes,
    extra,
    tallyBaseCount: totalStrokes,
    totalCount: totalStrokes + extra,
  };
}

/** 将 ParsedTally 格式化为老人一眼看懂的白话拆解，如「14个正+2笔=72根」「7个正+4笔+另记8根=47根」 */
export function formatTallyText(t: ParsedTally): string {
  let base = '';
  if (t.full > 0 && t.strokes > 0) base = `${t.full}个正+${t.strokes}笔`;
  else if (t.full > 0) base = `${t.full}个正`;
  else base = `${t.strokes}笔`;

  const extraPart = t.extra > 0 ? `+另记${t.extra}根` : '';
  return `${base}${extraPart}=${t.totalCount}根`;
}

export interface RecognitionAuditResult {
  resolvedCounts: Record<number, number>;
  suspectDiameters: Record<number, string>;
  suspectSuggestions: Record<number, number>;
  suspectPriorities: Record<number, number>;
  validTallyCount: number;
  validVolumeCount: number;
}

/**
 * 三方交叉核对：手写根数 (counts) × 数正字 (tallies) × 纸上手写方数 (handwrittenVolumes)
 * - 若纸上该行未写手写根数（count === 0）但画了正字：自动按正字根数填入 resolvedCounts，且不标黄（仅当纸上另写了方数且与正字不符时标黄）；
 * - 若纸上写了手写根数（count > 0）：默认保留手写根数，仅当与数正字或纸上手写方数对不上时产出清晰标黄提醒。
 */
export function reconcileRecognitionAudit(params: {
  counts: Record<number, number>;
  rawTallies?: Record<string, unknown>;
  rawHandwrittenVolumes?: Record<string, unknown>;
}): RecognitionAuditResult {
  const { counts, rawTallies = {}, rawHandwrittenVolumes = {} } = params;
  const resolvedCounts: Record<number, number> = {};
  const suspectDiameters: Record<number, string> = {};
  const suspectSuggestions: Record<number, number> = {};
  const suspectPriorities: Record<number, number> = {};
  let validTallyCount = 0;
  let validVolumeCount = 0;

  const calcVolText = (n: number, unitVol: number) =>
    formatVolume(roundTo(n * unitVol, 4));

  const diffText = (a: number, b: number, unitVol: number) => {
    const dc = Math.abs(a - b);
    const dv = formatVolume(roundTo(dc * unitVol, 4));
    return `差${dc}根/${dv}方`;
  };

  for (const row of DEFAULT_DIAMETER_TABLE) {
    const d = row.diameter;
    const unitVol = row.unitVolume;
    const key = String(d);
    const count = Math.max(0, Math.round(Number(counts[d]) || 0));
    if (count > 0) {
      resolvedCounts[d] = count;
    }

    const tally = parseTallyRecord(rawTallies[key]);
    if (tally) validTallyCount += 1;
    const effectiveCount = count > 0 ? count : (tally?.totalCount ?? 0);

    let hwVol: number | null = null;
    let volInferred: number | null = null;
    let nonIntVolConflict: { hwVol: number; matchedOtherDiameter?: number } | null = null;
    const rawV = rawHandwrittenVolumes[key];
    if (
      rawV !== null &&
      rawV !== undefined &&
      rawV !== '' &&
      typeof rawV !== 'boolean'
    ) {
      const parsedVol = Number(rawV);
      if (Number.isFinite(parsedVol) && parsedVol > 0 && parsedVol < 100) {
        const inferred = Math.round(parsedVol / unitVol);
        const expectedVol = roundTo(inferred * unitVol, 4);
        // 10cm 及以上径级若手写或拍裁切为 <=2 位小数（如 9.79 对应 9.796），在远小于半根的安全范围内放宽匹配容差
        const rawStr = String(rawV).trim();
        const fracLen = rawStr.includes('.') ? rawStr.split('.')[1].length : 0;
        const matchTol =
          unitVol >= 0.045 && fracLen <= 2 ? Math.min(0.01, unitVol * 0.2) : 0.002;
        if (inferred > 0 && inferred <= 1000 && Math.abs(parsedVol - expectedVol) <= matchTol) {
          hwVol = parsedVol;
          volInferred = inferred;
          validVolumeCount += 1;
        } else if (effectiveCount > 0 && parsedVol >= 0.01) {
          // 纸上明确写了方数但与本径级不成整数倍（如把 8cm 的 102×0.031=3.162 错记到了 10cm 行）：
          // 仅当与「有效根数×本径级材积」偏差 > max(0.05方, 3%) 时才提醒，彻底避开 0.02 方的草书小数识别噪点
          const countExpectedVol = roundTo(effectiveCount * unitVol, 4);
          const volDiff = Math.abs(parsedVol - countExpectedVol);
          if (volDiff > Math.max(0.05, countExpectedVol * 0.03)) {
            const altRow = DEFAULT_DIAMETER_TABLE.find(
              (r) =>
                r.diameter !== d &&
                Math.abs(parsedVol - roundTo(effectiveCount * r.unitVolume, 4)) <= 0.003
            );
            nonIntVolConflict = {
              hwVol: parsedVol,
              matchedOtherDiameter: altRow?.diameter,
            };
          }
        }
      }
    }

    const tText = tally ? formatTallyText(tally) : '';
    const tVolStr = tally ? calcVolText(tally.totalCount, unitVol) : '';

    // 1. 纸上未写手写根数（count === 0）
    if (count === 0) {
      if (tally) {
        // 自动填入正字根数，且纯正字默认不标黄；仅当纸上另写了方数且与正字不符时才标黄
        resolvedCounts[d] = tally.totalCount;
        if (volInferred !== null && hwVol !== null && tally.totalCount !== volInferred) {
          suspectDiameters[d] = `按正字填入 ${tText}(${tVolStr}方)，但纸上写 ${hwVol}方(应${volInferred}根)，${diffText(tally.totalCount, volInferred, unitVol)}`;
          suspectSuggestions[d] = volInferred;
          suspectPriorities[d] = 700 + Math.min(250, Math.abs(tally.totalCount - volInferred) * 10);
        } else if (nonIntVolConflict) {
          const otherHint = nonIntVolConflict.matchedOtherDiameter
            ? `（疑似按${nonIntVolConflict.matchedOtherDiameter}cm算的）`
            : '';
          suspectDiameters[d] = `按正字填入 ${tText}应为 ${tVolStr}方，但纸上写 ${nonIntVolConflict.hwVol}方${otherHint}，请核对径级与方数`;
          suspectPriorities[d] = 1000;
        }
      } else if (volInferred !== null && hwVol !== null) {
        suspectDiameters[d] = `未填根数：纸上写 ${hwVol}方，按表应是 ${volInferred}根`;
        suspectSuggestions[d] = volInferred;
        suspectPriorities[d] = 1100;
      }
      continue;
    }

    const tallyMismatch = tally !== null && tally.totalCount !== count;
    const volMismatch = (volInferred !== null && volInferred !== count) || nonIntVolConflict !== null;
    if (!tallyMismatch && !volMismatch) continue;

    const cVolStr = calcVolText(count, unitVol);

    // 2. 手写根数 > 0，且同时具备正字与合法整数反推手写方数
    if (tally && volInferred !== null && hwVol !== null) {
      if (tally.totalCount === volInferred) {
        // T === V !== C：正字和纸上方数互相印证，仅手写根数不符（最高优先级 + 提供一键改数）
        suspectDiameters[d] = `手写 ${count}根(${cVolStr}方)，但数正字 ${tText}(${tVolStr}方)且与纸上方数一致，${diffText(count, tally.totalCount, unitVol)}`;
        suspectSuggestions[d] = tally.totalCount;
        suspectPriorities[d] = 1200 + Math.min(300, Math.abs(count - tally.totalCount) * 10);
      } else if (count === volInferred) {
        // C === V !== T：手写根数与纸上方数已严丝合缝闭环一致，
        // 仅当检测到明确追加记数（「加X条」，extra > 0）且总根数大于手写根数时保留提醒防漏记，
        // 其余长排密集正字清点误差或无正字纯数字补记直接放行，彻底消除满屏误标黄
        if (tally.extra > 0 && tally.totalCount > count) {
          suspectDiameters[d] = `手写 ${count}根(${cVolStr}方)与纸上方数一致，但另检测到追加记数(${tText})，${diffText(count, tally.totalCount, unitVol)}，请确认是否漏加`;
          suspectPriorities[d] = 450 + Math.min(200, Math.abs(count - tally.totalCount) * 5);
        }
      } else if (count === tally.totalCount) {
        // C === T !== V：手写根数与正字一致，仅纸上方数不符
        suspectDiameters[d] = `手写与正字均为 ${count}根(${cVolStr}方)，但纸上写 ${hwVol}方(应${volInferred}根)，${diffText(count, volInferred, unitVol)}`;
        suspectPriorities[d] = 550 + Math.min(250, Math.abs(count - volInferred) * 10);
      } else {
        // 三方全不等
        suspectDiameters[d] = `手写 ${count}根(${cVolStr}方)，纸上方数 ${hwVol}方(应${volInferred}根)，数正字 ${tText}(${tVolStr}方)`;
        suspectSuggestions[d] = volInferred;
        suspectPriorities[d] = 900 + Math.min(300, Math.abs(count - volInferred) * 10);
      }
      continue;
    }

    // 2.5 非整数倍手写方数明显不符（如写串径级，把 8cm 方数记到了 10cm 行）
    if (nonIntVolConflict) {
      const otherHint = nonIntVolConflict.matchedOtherDiameter
        ? `（疑似按${nonIntVolConflict.matchedOtherDiameter}cm算的）`
        : '';
      if (tally && tallyMismatch) {
        suspectDiameters[d] = `手写 ${count}根应为 ${cVolStr}方，纸上写 ${nonIntVolConflict.hwVol}方${otherHint}，且数正字 ${tText}(${tVolStr}方)`;
        suspectSuggestions[d] = tally.totalCount;
        suspectPriorities[d] = 1150 + Math.min(300, Math.abs(count - tally.totalCount) * 10);
      } else {
        suspectDiameters[d] = `手写 ${count}根应为 ${cVolStr}方，但纸上写 ${nonIntVolConflict.hwVol}方${otherHint}，请核对径级与方数`;
        suspectPriorities[d] = 1050;
      }
      continue;
    }

    // 3. 仅有正字与手写根数对不上（无纸上方数背书）
    if (tally && tallyMismatch) {
      suspectDiameters[d] = `手写 ${count}根(${cVolStr}方)与正字对不上：数出 ${tText}(${tVolStr}方)，${diffText(count, tally.totalCount, unitVol)}`;
      suspectSuggestions[d] = tally.totalCount;
      suspectPriorities[d] = 600 + Math.min(350, Math.abs(count - tally.totalCount) * 10);
      continue;
    }

    // 4. 仅有手写方数与手写根数对不上（如纯数字单读偏）
    if (volInferred !== null && hwVol !== null && volMismatch) {
      suspectDiameters[d] = `手写 ${count}根(${cVolStr}方)，但纸上写 ${hwVol}方(应${volInferred}根)，${diffText(count, volInferred, unitVol)}`;
      suspectSuggestions[d] = volInferred;
      suspectPriorities[d] = 850 + Math.min(300, Math.abs(count - volInferred) * 10);
    }
  }

  return {
    resolvedCounts,
    suspectDiameters,
    suspectSuggestions,
    suspectPriorities,
    validTallyCount,
    validVolumeCount,
  };
}
