import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { AIRecognitionResult, AppSettings } from '../types';
import {
  calculateOrder,
  createDefaultItems,
  DEFAULT_SETTINGS,
  reconcileRecognitionAudit,
  resolvePaperVolumeChecks,
  resolveRecognizedDate,
  resolveRecognizedPrices,
  resolveSegmentedCounts,
} from './timber';

/**
 * 将图片压缩为最长边 <= maxDim 的 JPEG base64 DataURL
 * enhanceContrast=true 时自动进行轻量“黑字白纸”对比度增强，提升普通机型暗光/偏淡字迹识别率
 */
export function compressImageToDataUrl(
  sourceDataUrl: string,
  maxDim = 1600,
  quality = 0.88,
  enhanceContrast = false
): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(sourceDataUrl);
        return;
      }
      if (enhanceContrast) {
        // 先画原图并轻量淡化红色信纸横格线（保留黑/蓝墨水笔迹），防止4笔缺底横正字紧贴红线被AI误当5笔正字
        ctx.drawImage(img, 0, 0, width, height);
        try {
          const imgData = ctx.getImageData(0, 0, width, height);
          const d = imgData.data;
          for (let i = 0; i < d.length; i += 4) {
            const r = d[i];
            const g = d[i + 1];
            const b = d[i + 2];
            if (r > 110 && r - g > 28 && r - b > 28) {
              d[i] = Math.min(255, r + 65);
              d[i + 1] = Math.min(255, g + 62);
              d[i + 2] = Math.min(255, b + 60);
            }
          }
          ctx.putImageData(imgData, 0, 0);
          // 轻量黑字白纸增强
          const tmpCanvas = document.createElement('canvas');
          tmpCanvas.width = width;
          tmpCanvas.height = height;
          const tmpCtx = tmpCanvas.getContext('2d');
          if (tmpCtx) {
            tmpCtx.filter = 'contrast(1.28) brightness(1.04)';
            tmpCtx.drawImage(canvas, 0, 0);
            resolve(tmpCanvas.toDataURL('image/jpeg', quality));
            return;
          }
        } catch {
          ctx.filter = 'contrast(1.28) brightness(1.04)';
          ctx.drawImage(img, 0, 0, width, height);
        }
      } else {
        ctx.drawImage(img, 0, 0, width, height);
      }
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('图片读取失败，请重新拍照或选图'));
    img.src = sourceDataUrl;
  });
}

/** 带独立总超时保护的 HTTPS POST（避免服务端保活空行重置 readTimeout 导致卡死数分钟） */
async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  totalTimeoutMs = 40000
) {
  if (Capacitor.isNativePlatform()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`识别超时（超过 ${Math.round(totalTimeoutMs / 1000)} 秒），请点「重新识别」重试`)),
        totalTimeoutMs
      );
    });
    try {
      const res = await Promise.race([
        CapacitorHttp.post({
          url,
          headers,
          data: body,
          connectTimeout: 20000,
          readTimeout: totalTimeoutMs,
        }),
        timeoutPromise,
      ]);
      if (res.status < 200 || res.status >= 300) {
        const errText =
          typeof res.data === 'string' ? res.data : JSON.stringify(res.data || {});
        throw new Error(`接口返回错误 (${res.status}): ${errText.slice(0, 200)}`);
      }
      return typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), totalTimeoutMs);
    const fetchUrl =
      import.meta.env.DEV && /^https:\/\//.test(url)
        ? `/__dev_proxy?target=${encodeURIComponent(url)}`
        : url;
    try {
      const res = await fetch(fetchUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`接口返回错误 (${res.status}): ${errText.slice(0, 200)}`);
      }
      return await res.json();
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        throw new Error(`识别超时（超过 ${Math.round(totalTimeoutMs / 1000)} 秒），请点「重新识别」重试`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

const SYSTEM_PROMPT = `你是中国原木检尺手写单识别专家。用户会发给你一张手写的杉原木检码单照片。
单子按检尺径（4,6,8,10,12,14,16,18,20,22,24,26,28,30,32 cm）逐行记录，每行画有“正”字并在后面写有汇总阿拉伯数字根数，最右侧可能是手算方数小数。顶部空白、行尾或下方可能存在横排补记的小径木（4/6/8cm）、写满换行续记、额外标注“加X条”、单价、扣费和日期。

请严格只输出一行无换行无多余空格的紧凑 JSON 对象，严禁 Markdown 代码块或任何解释，字段顺序必须如下：
{"n":"仅写有续行/补记/加条径级的极简核对(限25字,如 8:14+16=30,12:下方158为累计;无则空串)","dr":"手写日期原文(没写或看不清留空)","c":{"径级":根数},"v":{"径级":手写方数},"f":[["tier1|tier2|tier3|tier23",方数,单价,金额]],"p":[小材单价,中材单价,大材单价],"h":扣费正数或null}

核心规则（所有数字必须严格来自当前照片，严禁编造）：
1. c 仅列纸上确实写出独立阿拉伯数字且根数>0的径级（0根不输出），不要把右侧小数方数当根数；严禁把未写完正字孤立尾笔（一/丨）误认成1；某行只画正字没写阿拉伯数字时不填进 c（整纸纯正字没写数字时 c 输出 {}，严禁自己数正字猜填）。
2. 全图扫描小径木与无正字兜底：除最左一列(4~32)外，必查第一行右侧及下方空白处补记的 4/6/8cm。单根材积：4=0.0113,6=0.0201,8=0.031,10=0.045,12=0.062,14=0.083,16=0.106,18=0.132,20=0.16,22=0.191,24=0.225,26=0.262,28=0.302,30=0.344,32=0.389。仅当某处既未写根数又未画正字、只写了径级与方数且(方数÷单根材积)接近正整数时才计入 c，严禁重复累加。
3. 同一径级多处记录必须先在 n 里核清关系再填最终总根数进 c：
   - 严禁把相邻径级行的数字（如14cm的99）算进上一行（12cm）！每一行必须严格对应自己最左侧的径级号；
   - 若某径级上半行只画正字未写数字、下方续行写了累计总数与方数（如12cm下方写158与9.796），直接取该累计总数158；
   - 若同径级上下都是独立小计（如8cm顶部14、下方补记16），相加得30；明确写“加X条”须叠加进该径级总数。
4. v 仅列纸上某行右侧确实手写的该行方数（多段独立小计填各段方数和，不确定不填；严禁把金额/单价当方数或自己算填）。
5. f 与 p（必扫全图「方数×单价=金额」算式）：4~8cm 小材算式标 "tier1"，下方总账横线下总方数算式标 "tier23"（若10~12与14+不同价则分别标 "tier2"/"tier3"）；金额只抄紧跟等号后的直接乘积（不含后续加减扣费）；p=[tier1,tier2,tier3] 未写填 null。
6. h：仅填总账明确带减号「-」扣除的费用之和（如 -400抓机-125 填 525）；绝不把加项或共付/预付/合计当扣费；无填 null。
7. dr 日期：优先看左上角（再看顶部其他位置/底部空白），结尾连笔「日/号」极像 0 或 8 必须剥离（11.8日 是 11月8日绝不是18/88日）；没写或看不清留空 ""。`;

/** 独立并发的「正」字清点提示词：完全不问手写数字，物理阻断偷懒拿行尾数字÷5凑假正字，也彻底消除连续重复字符死循环 */
const TALLY_SYSTEM_PROMPT = `你是中国原木检码单手写「正」字清点专家。请只统计照片中每个径级（4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32）实际画出的「正」字个数和最后一个未写完残字的笔画数，严禁输出任何 Markdown 代码块或多余解释，严格只输出纯 JSON：
{
  "tallies": {
    "10": { "full": 2, "strokes": 0, "extra": 0 },
    "12": { "full": 14, "strokes": 3, "extra": 0 },
    "16": { "full": 1, "strokes": 4, "extra": 0 }
  }
}

核心规则：
1. 只列出纸上确实画了「正」字或笔画的径级；纯数字手写单（全纸没画正字）直接输出 {"tallies": {}}。
2. 直接看图逐个清点该径级所有行（含换行续记）画出的完整「正」字数量(full)与尾字残笔数(strokes, 0~4)：
   - 完整「正」= 5笔（顶横 + 中竖 + 右短横 + 左短竖 + 最底下一长横，必须看到真实墨水画的底横；信纸自带的横格线绝不算底横！）；
   - strokes=4：顶横 + 中竖 + 右短横 + 左短竖，缺最底下一长横（形如无底横的“止”，核清中竖左侧有左短竖即为 4 笔，且核清底部有无墨水底横防误看成 5 笔）；
   - strokes=3：顶横 + 中竖 + 右边一短横，中竖左侧为空白无左短竖（形如英文字母 F）；
   - strokes=2：顶横 + 中间一竖（形如英文字母 T）；
   - strokes=1：只有孤立的一横“一”或一竖；
   - strokes=0：全是完整「正」字，无残笔尾字。
3. 同一径级有换行续记时，将各行完整正字和残笔合并（残笔满5笔自动进位到 full）。
4. extra 仅填同一径级「未画正字、仅用文字或数字单独追加」的根数（如另写“加8条”或空白处不画正字的独立小计；已画进正字的续行绝不可重复计入 extra；无则填 0）。
5. 严禁偷看右侧手写阿拉伯数字来除以 5 反算！必须忠实按照片上实际画出的「正」字与笔画清点。`;

function extractJsonObject(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('模型未返回有效 JSON 格式，请点「重新识别」重试');
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

function isDeepSeekTarget(settings: AppSettings): boolean {
  const url = (settings.aiBaseUrl || '').toLowerCase();
  const model = (settings.aiModel || '').toLowerCase();
  return settings.aiProvider === 'deepseek' || url.includes('deepseek.com') || model.includes('deepseek');
}

function isQwenThinkingTarget(settings: AppSettings): boolean {
  const model = (settings.aiModel || '').toLowerCase();
  return model.includes('qwen3') || model.includes('qwq');
}

export async function recognizeTimberSheet(
  imageDataUrl: string,
  settings: AppSettings,
  options?: { highRes?: boolean }
): Promise<AIRecognitionResult> {
  if (!settings.aiApiKey.trim()) {
    throw new Error('请先到「设置」页填写 AI 视觉接口的 API Key');
  }
  if (!settings.aiBaseUrl.trim() || !settings.aiModel.trim()) {
    throw new Error('请先到「设置」页配置接口地址和模型名称');
  }

  // 首次识别用 1600px / q84 自然清晰图（保住小径木与细密数字清晰度，同时跳过耗时 JS 像素循环省 ~0.5s）；
  // 高清重识保留 1800px / q90 + 对比度增强兜底暗光浅字迹
  const preparedImg = await compressImageToDataUrl(
    imageDataUrl,
    options?.highRes ? 1800 : 1600,
    options?.highRes ? 0.9 : 0.84,
    Boolean(options?.highRes)
  );

  const baseUrl = settings.aiBaseUrl.replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;
  const currentYear = new Date().getFullYear();

  const mainPayload: Record<string, unknown> = {
    model: settings.aiModel.trim(),
    temperature: 0.1,
    max_tokens: 1536,
    messages: [
      {
        role: 'system',
        content: SYSTEM_PROMPT,
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `请识别这张 ${currentYear} 年手写原木检码单，严格输出一行无空格紧凑 JSON。`,
          },
          {
            type: 'image_url',
            image_url: {
              url: preparedImg,
            },
          },
        ],
      },
    ],
  };

  const tallyPayload: Record<string, unknown> = {
    model: settings.aiModel.trim(),
    temperature: 0.1,
    max_tokens: 1024,
    messages: [
      {
        role: 'system',
        content: TALLY_SYSTEM_PROMPT,
      },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '请只清点这张手写检码单上各径级实际画出的「正」字个数与最后一个残字的笔画数，严格输出纯 JSON。',
          },
          {
            type: 'image_url',
            image_url: {
              url: preparedImg,
            },
          },
        ],
      },
    ],
  };

  // DeepSeek deepseek-flash 默认开思考模式会耗尽 token 并拖慢几十秒，显式关闭思考模式直接秒出 JSON
  if (isDeepSeekTarget(settings)) {
    mainPayload.thinking = { type: 'disabled' };
    tallyPayload.thinking = { type: 'disabled' };
  }
  // 阿里云通义千问 3 / 3.5 默认开慢思考会拖慢 20~40 秒，显式关闭思考模式直接秒出 JSON
  if (isQwenThinkingTarget(settings)) {
    mainPayload.enable_thinking = false;
    tallyPayload.enable_thinking = false;
  }

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${settings.aiApiKey.trim()}`,
  };

  // 并行发出「主单据识别」与「独立正字清点」：不增加等待时间，物理阻断AI偷懒拿手写数字÷5凑假正字，且正字辅助请求偶发异常绝不拖垮主识别
  const parseMainResponse = (resp: any): { parsed: Record<string, unknown>; content: string } => {
    const choice = resp?.choices?.[0];
    const text: string = choice?.message?.content ?? '';
    const finish: string = choice?.finish_reason ?? '';
    if (!text.trim()) {
      if (finish === 'length') {
        throw new Error('模型输出超长被截断，请点「重新识别」重试');
      }
      throw new Error('AI 未返回识别内容，请检查模型是否支持图片识别或重试');
    }
    const obj = extractJsonObject(text);
    const countsObj = obj.c ?? obj.counts;
    if (!countsObj || typeof countsObj !== 'object' || Array.isArray(countsObj)) {
      throw new Error('AI 返回结果缺少径级根数数据，请点「重新识别」重试');
    }
    return { parsed: obj, content: text };
  };

  // 主识别偶发截断或 JSON 无效时自动静默重试一次（网络超时与接口报错不重试，避免干等）
  const runMainRecognition = async (): Promise<{
    parsed: Record<string, unknown>;
    content: string;
  }> => {
    try {
      return parseMainResponse(await postJson(endpoint, headers, mainPayload, 40000));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes('超时') || msg.includes('接口返回错误')) throw e;
      const baseMessages = mainPayload.messages as Array<{
        role: string;
        content: Array<Record<string, unknown>> | string;
      }>;
      const userMsg = baseMessages[1];
      const retryContent = (userMsg.content as Array<Record<string, unknown>>).map((part) =>
        part.type === 'text'
          ? {
              ...part,
              text: `${String(part.text)}\n注意：直接输出完整单行紧凑 JSON，严禁多余解释。`,
            }
          : part
      );
      const retryPayload = {
        ...mainPayload,
        messages: [baseMessages[0], { ...userMsg, content: retryContent }],
      };
      return parseMainResponse(await postJson(endpoint, headers, retryPayload, 40000));
    }
  };

  // 提速 + 省费方案 A：常规单只发 1 次主识别（靠行内方数 + 纸面总方数对账保障准确度）；
  // 仅当整张单为「纯画正字未写阿拉伯数字」(totalRecognized === 0) 时才按需补发独立正字清点
  const mainResult = await runMainRecognition();
  const parsed = mainResult.parsed;
  const content = mainResult.content;

  const rawCountsObj = (parsed.c ?? parsed.counts) as Record<string, unknown>;
  const rawHwCandidate = parsed.v ?? parsed.handwrittenVolumes;
  const rawHwVols =
    rawHwCandidate && typeof rawHwCandidate === 'object' && !Array.isArray(rawHwCandidate)
      ? (rawHwCandidate as Record<string, unknown>)
      : {};
  const rawFormulas = parsed.f ?? parsed.priceFormulas;

  const counts = resolveSegmentedCounts(rawCountsObj, rawHwVols, rawFormulas);
  const totalRecognized = Object.values(counts).reduce((a, b) => a + b, 0);

  let rawTallies: Record<string, unknown> = {};
  if (totalRecognized === 0) {
    const tallyData = await postJson(endpoint, headers, tallyPayload, 25000).catch(() => null);
    const tallyContent: string = tallyData?.choices?.[0]?.message?.content ?? '';
    if (tallyContent.trim()) {
      try {
        const tallyParsed = extractJsonObject(tallyContent);
        if (
          tallyParsed.tallies &&
          typeof tallyParsed.tallies === 'object' &&
          !Array.isArray(tallyParsed.tallies)
        ) {
          rawTallies = tallyParsed.tallies as Record<string, unknown>;
        }
      } catch {
        // 辅助正字解析异常时静默退化
      }
    }
  }

  // 先执行「手写根数 × 数正字 × 手写方数」三方交叉验算（纯画正字未写数字的行会自动回填正字根数进 resolvedCounts）
  const audit = reconcileRecognitionAudit({
    counts,
    rawTallies,
    rawHandwrittenVolumes: rawHwVols,
  });

  if (totalRecognized <= 0 && audit.validTallyCount === 0 && audit.validVolumeCount === 0) {
    throw new Error('未能从照片中识别出有效根数，请重拍更清晰的照片或点「重新识别」');
  }

  const finalCounts = audit.resolvedCounts;
  const rawPricesObj = Array.isArray(parsed.p)
    ? { tier1: parsed.p[0], tier2: parsed.p[1], tier3: parsed.p[2] }
    : ((parsed.prices || {}) as Record<string, unknown>);
  const prices = resolveRecognizedPrices(rawPricesObj, rawFormulas, finalCounts);
  const paperVolumeChecks = resolvePaperVolumeChecks(rawFormulas, finalCounts);

  const rawHandlingField = parsed.h !== undefined ? parsed.h : parsed.handlingFixed;
  const rawHandling =
    rawHandlingField !== null && rawHandlingField !== undefined && rawHandlingField !== ''
      ? Math.abs(Number(rawHandlingField))
      : NaN;
  const estWoodTotal = calculateOrder({
    items: createDefaultItems(finalCounts),
    prices: {
      tier1: prices.tier1 ?? DEFAULT_SETTINGS.defaultPrices.tier1,
      tier2: prices.tier2 ?? DEFAULT_SETTINGS.defaultPrices.tier2,
      tier3: prices.tier3 ?? DEFAULT_SETTINGS.defaultPrices.tier3,
    },
    deductions: {
      handlingLabel: '归堆费',
      handlingMode: 'fixed',
      handlingValue: 0,
      rotLabel: '烂木头',
      rotMode: 'fixed',
      rotCount: 0,
      rotUnitPrice: 0,
      rotFixedAmount: 0,
    },
    roundDown: false,
    integerAmount: true,
  }).woodTotalAmount;
  // 防误把底部“共付/预付/合计10000”等大额付款当成归堆费扣成负账（正常扣费远小于木材总价的 50%）
  const handlingFixed =
    Number.isFinite(rawHandling) &&
    rawHandling > 0 &&
    rawHandling <= 1_000_000 &&
    (estWoodTotal <= 0 || rawHandling < estWoodTotal * 0.5)
      ? rawHandling
      : undefined;

  const dateStr = resolveRecognizedDate(parsed.dr ?? parsed.dateRaw, parsed.date);

  return {
    date: dateStr,
    dateUncertain: !dateStr,
    counts: finalCounts,
    prices: Object.keys(prices).length > 0 ? prices : undefined,
    handlingFixed,
    suspectDiameters:
      Object.keys(audit.suspectDiameters).length > 0 ? audit.suspectDiameters : undefined,
    suspectSuggestions:
      Object.keys(audit.suspectSuggestions).length > 0 ? audit.suspectSuggestions : undefined,
    suspectPriorities:
      Object.keys(audit.suspectPriorities).length > 0 ? audit.suspectPriorities : undefined,
    paperVolumeChecks: paperVolumeChecks.length > 0 ? paperVolumeChecks : undefined,
    deductionNote: typeof parsed.deductionNote === 'string' ? parsed.deductionNote.trim() : '',
    rawSummary: content,
  };
}

export async function testAIConnection(settings: AppSettings): Promise<string> {
  if (!settings.aiApiKey.trim()) {
    throw new Error('请先填写 API Key');
  }
  const baseUrl = settings.aiBaseUrl.replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;
  const payload: Record<string, unknown> = {
    model: settings.aiModel.trim(),
    max_tokens: 32,
    messages: [{ role: 'user', content: '回复OK' }],
  };
  if (isDeepSeekTarget(settings)) {
    payload.thinking = { type: 'disabled' };
  }
  if (isQwenThinkingTarget(settings)) {
    payload.enable_thinking = false;
  }
  const data = await postJson(
    endpoint,
    {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.aiApiKey.trim()}`,
    },
    payload,
    20000
  );
  const reply = data?.choices?.[0]?.message?.content ?? '已连通';
  return String(reply).trim();
}
