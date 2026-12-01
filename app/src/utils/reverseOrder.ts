import type {
  DiameterItem,
  OrderDeductions,
  TierPrices,
  TimberOrder,
} from '../types';
import {
  DEFAULT_DIAMETER_TABLE,
  calculateOrder,
  createDefaultItems,
  roundTo,
} from './timber.ts';

/**
 * 4米杉原木默认收货根数分布基线（对应 4~32cm 共 15 个径级）：
 * - 4/6cm 默认 0 根，8cm 偏少，10~22cm 为主力，24~26cm 递减，28~32cm 默认 0 根
 * - 理论 14cm 以上方数占比约 71.9%，贴合杉原木真实收货结构
 */
export const DEFAULT_DIAMETER_WEIGHTS: readonly number[] = [
  0,     // 4cm
  0,     // 6cm
  0.06,  // 8cm
  0.22,  // 10cm
  0.21,  // 12cm
  0.20,  // 14cm
  0.13,  // 16cm
  0.09,  // 18cm
  0.05,  // 20cm
  0.025, // 22cm
  0.01,  // 24cm
  0.005, // 26cm
  0,     // 28cm
  0,     // 30cm
  0,     // 32cm
];

/** 默认出现率：权重 > 0 的主力径级视为常态出现 */
const DEFAULT_PRESENCE_RATES: readonly number[] = DEFAULT_DIAMETER_WEIGHTS.map((w) =>
  w > 0 ? 1 : 0
);

/** 各径级材积的万分之一方整数值（与 DEFAULT_DIAMETER_TABLE 一一对应，避免浮点误差） */
const UNIT_VOL_10K: readonly number[] = DEFAULT_DIAMETER_TABLE.map((row) =>
  Math.round(row.unitVolume * 10000)
);

/** 各径级所属单价档位索引（0: tier1 4-8cm, 1: tier2 10-12cm, 2: tier3 14-32cm） */
const TIER_OF_INDEX: readonly (0 | 1 | 2)[] = DEFAULT_DIAMETER_TABLE.map((row) =>
  row.diameter <= 8 ? 0 : row.diameter <= 12 ? 1 : 2
);

export interface DiameterProfile {
  /** 归一化后的 15 径级根数占比权重 */
  weights: number[];
  /** 各径级在历史单中的出现率 [0, 1] */
  presenceRates: number[];
  /** 参与统计的有效真实历史单据数量 */
  sampleCount: number;
}

export interface ReverseOrderParams {
  /** 目标实付整数元（如 65262） */
  targetAmount: number;
  prices: TierPrices;
  deductions: OrderDeductions;
  profile: DiameterProfile;
  /** 本批次确定性种子：同一次调价复用保持比例平稳，点「换一批」切新种子 */
  seed: number;
}

export interface ReverseOrderResult {
  exact: boolean;
  items: DiameterItem[];
  finalAmount: number;
  reason?: string;
}

/** 确定性伪随机（Mulberry32），确保同 seed 改单价时分布平滑稳定 */
function createRng(seed: number): () => number {
  let state = (Math.floor(seed) || 1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 从已收录的历史真实客户检码单中学习 4~32cm 根数分布：
 * - 仅统计未删除、非反推生成（source !== 'reverse'）、且总根数 >= 5 的真实收货单
 * - 满 5 张历史单即完全采用自家真实数据，1~4 张与默认杉原木基线平滑融合，0 张用默认基线
 */
export function learnDiameterProfile(orders: TimberOrder[]): DiameterProfile {
  const sumRatios = new Array<number>(DEFAULT_DIAMETER_TABLE.length).fill(0);
  const presentCounts = new Array<number>(DEFAULT_DIAMETER_TABLE.length).fill(0);
  let sampleCount = 0;

  for (const ord of orders) {
    if (ord.deleted || ord.source === 'reverse') continue;
    if (!Array.isArray(ord.items) || ord.items.length === 0) continue;

    const byDia = new Map<number, number>();
    let total = 0;
    for (const it of ord.items) {
      const c = Math.max(0, Math.round(Number(it.count) || 0));
      if (c > 0) {
        byDia.set(it.diameter, (byDia.get(it.diameter) || 0) + c);
        total += c;
      }
    }
    if (total < 5) continue;

    sampleCount += 1;
    DEFAULT_DIAMETER_TABLE.forEach((row, idx) => {
      const c = byDia.get(row.diameter) || 0;
      if (c > 0) {
        sumRatios[idx] += c / total;
        presentCounts[idx] += 1;
      }
    });
  }

  if (sampleCount === 0) {
    return {
      weights: [...DEFAULT_DIAMETER_WEIGHTS],
      presenceRates: [...DEFAULT_PRESENCE_RATES],
      sampleCount: 0,
    };
  }

  const alpha = Math.min(1, sampleCount / 5);
  const rawWeights = DEFAULT_DIAMETER_TABLE.map((_, idx) => {
    const histAvg = sumRatios[idx] / sampleCount;
    return alpha * histAvg + (1 - alpha) * DEFAULT_DIAMETER_WEIGHTS[idx];
  });

  const presenceRates = DEFAULT_DIAMETER_TABLE.map((_, idx) => {
    const histRate = presentCounts[idx] / sampleCount;
    return alpha * histRate + (1 - alpha) * DEFAULT_PRESENCE_RATES[idx];
  });

  const totalW = rawWeights.reduce((a, b) => a + b, 0);
  if (totalW <= 0) {
    return {
      weights: [...DEFAULT_DIAMETER_WEIGHTS],
      presenceRates: [...DEFAULT_PRESENCE_RATES],
      sampleCount: 0,
    };
  }

  return {
    weights: rawWeights.map((w) => w / totalW),
    presenceRates,
    sampleCount,
  };
}

/** 构造用于 calculateOrder 校验的临时 items */
function countsToItems(counts: number[]): DiameterItem[] {
  return DEFAULT_DIAMETER_TABLE.map((row, idx) => ({
    diameter: row.diameter,
    unitVolume: row.unitVolume,
    count: counts[idx] || 0,
  }));
}

/** 校验根数分布是否符合“正常收货（8cm 偏少，10cm 以上为主）”底线 */
function isDistributionReasonable(
  counts: number[],
  prices: TierPrices,
  handlingPerCubic: number
): boolean {
  let countSmall = 0;
  let count10Plus = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] < 0) return false;
    if (i <= 2) countSmall += counts[i];
    else count10Plus += counts[i];
  }
  const total = countSmall + count10Plus;
  if (total <= 0) return false;

  const has10PlusPrice =
    (Number(prices.tier2) || 0) - handlingPerCubic > 0 ||
    (Number(prices.tier3) || 0) - handlingPerCubic > 0;

  if (has10PlusPrice) {
    // 只要中/大材有有效单价，必须以 10cm 以上为主，绝不允许全塞小材或 8cm 反超大材
    if (count10Plus <= 0) return false;
    if (countSmall > count10Plus) return false;
  }
  return true;
}

interface VolumeDeltaPath {
  steps: number;
  deltas: Int16Array; // length 15
}

/**
 * 在指定候选径级集合内做有界 BFS（按 0.001 方或 0.0001 方步长），
 * 找出每个可达体积增量对应的「改动根数最少且不越界」的微调方案。
 */
function buildVolumeDeltaTable(
  baseCounts: number[],
  candidateIndices: number[],
  maxSteps: number,
  maxAbsVolUnits: number,
  unitScale: 1000 | 10000,
  maxPerDiaDelta: number[]
): Map<number, VolumeDeltaPath> {
  const stepUnit = unitScale === 1000 ? 10 : 1; // UNIT_VOL_10K / stepUnit
  const units = candidateIndices.map((idx) => ({
    idx,
    vol: UNIT_VOL_10K[idx] / stepUnit,
  }));

  const table = new Map<number, VolumeDeltaPath>();
  const zero = new Int16Array(15);
  table.set(0, { steps: 0, deltas: zero });

  const queue: number[] = [0];
  let head = 0;

  while (head < queue.length) {
    const curVol = queue[head++];
    const cur = table.get(curVol)!;
    if (cur.steps >= maxSteps) continue;

    for (const { idx, vol } of units) {
      if (!Number.isInteger(vol)) continue;
      for (const sgn of [1, -1] as const) {
        const nextDiaDelta = cur.deltas[idx] + sgn;
        if (Math.abs(nextDiaDelta) > maxPerDiaDelta[idx]) continue;
        if (baseCounts[idx] + nextDiaDelta < 0) continue;

        const nextVol = curVol + sgn * vol;
        if (Math.abs(nextVol) > maxAbsVolUnits) continue;

        const existing = table.get(nextVol);
        const nextSteps = cur.steps + 1;
        if (!existing || nextSteps < existing.steps) {
          const nextDeltas = new Int16Array(cur.deltas);
          nextDeltas[idx] = nextDiaDelta;
          table.set(nextVol, { steps: nextSteps, deltas: nextDeltas });
          if (!existing) {
            queue.push(nextVol);
          }
        }
      }
    }
  }

  return table;
}

/**
 * 根据目标实付金额、三档单价、扣费规则与历史分布，反推生成一张金额 0 误差的检码单。
 * - 100% 复用 calculateOrder 精确核算（与导出 Excel 的 ROUND(..., 0) 严格一致）
 * - 严格保持正常收货分布（8cm 偏少、10cm 以上为主），不为凑金额在 4/6/28~32cm 凭空造根
 * - 数学上无合理精确解时显式返回 exact: false，绝不静默输出近似错单
 */
export function generateOrderByTargetAmount(
  params: ReverseOrderParams
): ReverseOrderResult {
  const emptyFail = (reason: string): ReverseOrderResult => ({
    exact: false,
    items: createDefaultItems(),
    finalAmount: 0,
    reason,
  });

  const target = Math.floor(Number(params.targetAmount));
  if (!Number.isFinite(params.targetAmount) || params.targetAmount !== target || target <= 0) {
    return emptyFail('请输入大于 0 的整数金额');
  }

  const p1 = Math.max(0, Number(params.prices.tier1) || 0);
  const p2 = Math.max(0, Number(params.prices.tier2) || 0);
  const p3 = Math.max(0, Number(params.prices.tier3) || 0);
  const tierPriceArr = [p1, p2, p3];

  const ded = params.deductions;
  const handlingPerCubic =
    ded.handlingMode === 'per_cubic' ? Math.abs(Number(ded.handlingValue) || 0) : 0;
  const fixedHandling =
    ded.handlingMode === 'fixed'
      ? roundTo(Math.abs(Number(ded.handlingValue) || 0), 0)
      : 0;
  const fixedRot =
    ded.rotMode === 'per_piece'
      ? roundTo(
          Math.abs(Number(ded.rotCount) || 0) * Math.abs(Number(ded.rotUnitPrice) || 0),
          0
        )
      : roundTo(Math.abs(Number(ded.rotFixedAmount) || 0), 0);

  const netTarget = target + fixedHandling + fixedRot;
  if (netTarget <= 0) {
    return emptyFail('目标金额无效，请检查后重试');
  }

  const evalCounts = (counts: number[]) =>
    calculateOrder({
      items: countsToItems(counts),
      prices: params.prices,
      deductions: ded,
      roundDown: false,
      integerAmount: true,
    });

  // 1. 生成带自然轻度波动的径级权重（过滤掉净单价 <= 0 的档位）
  const rng = createRng(params.seed);
  const activeWeights = new Array<number>(15).fill(0);
  let activeWeightSum = 0;

  for (let i = 0; i < 15; i++) {
    const baseW = Math.max(0, params.profile.weights[i] || 0);
    const tierIdx = TIER_OF_INDEX[i];
    const netPrice = tierPriceArr[tierIdx] - handlingPerCubic;
    if (baseW <= 0 || netPrice <= 0) continue;

    // 历史极少出现的边缘径级（如偶发的 4/6/26/28cm）按出现率自然决定本批是否出现
    const presence = params.profile.presenceRates[i] ?? 1;
    if (presence < 0.35 && rng() > presence) continue;

    // 施加 ±16% 自然波动，让不同批次分布自然不刻板
    const jitter = 0.84 + rng() * 0.32;
    activeWeights[i] = baseW * jitter;
    activeWeightSum += activeWeights[i];
  }

  // 若历史出现率抽样把所有权重都过滤空，回退为不抽样但保留净单价 > 0 的径级
  if (activeWeightSum <= 0) {
    for (let i = 0; i < 15; i++) {
      const baseW = Math.max(0, params.profile.weights[i] || 0);
      const netPrice = tierPriceArr[TIER_OF_INDEX[i]] - handlingPerCubic;
      if (baseW > 0 && netPrice > 0) {
        activeWeights[i] = baseW;
        activeWeightSum += baseW;
      }
    }
  }

  if (activeWeightSum <= 0) {
    return emptyFail(
      handlingPerCubic > 0
        ? '单价必须大于每方归堆费，请检查单价设置'
        : '请先填写有效的三档单价'
    );
  }

  // 2. 计算平均单根净价值并分配初始整数根数
  let avgUnitNet = 0;
  for (let i = 0; i < 15; i++) {
    activeWeights[i] /= activeWeightSum;
    if (activeWeights[i] > 0) {
      const netPrice = tierPriceArr[TIER_OF_INDEX[i]] - handlingPerCubic;
      avgUnitNet += activeWeights[i] * DEFAULT_DIAMETER_TABLE[i].unitVolume * netPrice;
    }
  }
  if (avgUnitNet <= 0) {
    return emptyFail('当前单价设置无效，请检查单价');
  }

  const estTotalPieces = netTarget / avgUnitNet;
  const counts: number[] = activeWeights.map((w) =>
    w > 0 ? Math.max(0, Math.round(estTotalPieces * w)) : 0
  );

  // 保护：如果按比例四舍五入后全为 0，在最大权重主力径级先放 1 根起步
  if (counts.reduce((a, b) => a + b, 0) === 0) {
    let bestIdx = -1;
    let bestW = -1;
    for (let i = 3; i < 15; i++) {
      if (activeWeights[i] > bestW) {
        bestW = activeWeights[i];
        bestIdx = i;
      }
    }
    if (bestIdx < 0) {
      for (let i = 0; i < 15; i++) {
        if (activeWeights[i] > bestW) {
          bestW = activeWeights[i];
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) counts[bestIdx] = 1;
  }

  // 3. 大步逼近：先把总金额压到距离目标 <= 90 元的近邻区，同时尽量维持自然比例
  const orderedActiveDesc = Array.from({ length: 15 }, (_, i) => i)
    .filter((i) => activeWeights[i] > 0)
    .sort((a, b) => activeWeights[b] - activeWeights[a]);

  for (let round = 0; round < 30; round++) {
    const calc = evalCounts(counts);
    const diff = target - calc.finalAmount;
    if (diff === 0 && isDistributionReasonable(counts, params.prices, handlingPerCubic)) {
      return { exact: true, items: countsToItems(counts), finalAmount: calc.finalAmount };
    }
    if (Math.abs(diff) <= 90) break;

    let moved = false;
    // 找一个单根净值最接近 |diff| 但不超过 |diff| * 1.25 的主力径级做步进，避免大幅震荡
    const sgn = diff > 0 ? 1 : -1;
    let pickIdx = -1;
    let bestScore = Infinity;

    for (const idx of orderedActiveDesc) {
      if (sgn < 0 && counts[idx] <= 0) continue;
      // 尽量不通过狂加 8cm 来大步补金额
      if (sgn > 0 && idx <= 2 && orderedActiveDesc.some((k) => k >= 3)) continue;
      const stepVal =
        DEFAULT_DIAMETER_TABLE[idx].unitVolume *
        (tierPriceArr[TIER_OF_INDEX[idx]] - handlingPerCubic);
      if (stepVal <= 0) continue;
      const maxStepsHere =
        sgn > 0 ? Math.max(1, Math.floor(Math.abs(diff) / stepVal)) : Math.min(counts[idx], Math.max(1, Math.floor(Math.abs(diff) / stepVal)));
      if (maxStepsHere <= 0) continue;
      const remain = Math.abs(Math.abs(diff) - stepVal * maxStepsHere);
      // 偏好高权重径级 + 剩余误差更小
      const score = remain / (0.4 + activeWeights[idx]);
      if (score < bestScore) {
        bestScore = score;
        pickIdx = idx;
      }
    }

    if (pickIdx >= 0) {
      const stepVal =
        DEFAULT_DIAMETER_TABLE[pickIdx].unitVolume *
        (tierPriceArr[TIER_OF_INDEX[pickIdx]] - handlingPerCubic);
      let k = Math.max(1, Math.floor(Math.abs(diff) / stepVal));
      if (sgn < 0) k = Math.min(k, counts[pickIdx]);
      // 一次最多步进 1 步（当误差不大时）或按比例步进，防单径级突兀暴涨
      if (k > 3) {
        const nextScale = (netTarget) / Math.max(1, netTarget - diff);
        let changed = false;
        for (const idx of orderedActiveDesc) {
          const nextC = Math.max(0, Math.round(counts[idx] * nextScale));
          if (nextC !== counts[idx]) {
            counts[idx] = nextC;
            changed = true;
          }
        }
        if (changed) {
          moved = true;
        }
      }
      if (!moved) {
        const nextCounts = [...counts];
        nextCounts[pickIdx] += sgn * Math.min(k, 2);
        const nextDiff = Math.abs(target - evalCounts(nextCounts).finalAmount);
        if (nextDiff < Math.abs(diff)) {
          counts[pickIdx] = nextCounts[pickIdx];
          moved = true;
        }
      }
    }

    if (!moved) break;
  }

  // 检查是否已恰好命中
  const afterCoarse = evalCounts(counts);
  if (
    afterCoarse.finalAmount === target &&
    isDistributionReasonable(counts, params.prices, handlingPerCubic)
  ) {
    return { exact: true, items: countsToItems(counts), finalAmount: afterCoarse.finalAmount };
  }

  // 4. 精确 0 误差微调（严格守住“不给 4/6/28~32cm 凭空造根”与合理分布底线）
  const applyDeltas = (base: number[], d1: Int16Array, d2?: Int16Array): number[] => {
    const out = new Array<number>(15);
    for (let i = 0; i < 15; i++) {
      out[i] = base[i] + d1[i] + (d2 ? d2[i] : 0);
    }
    return out;
  };

  // 允许参与微调的径级：仅限已有木头或属于正常主力区（10~24cm）且对应档位净单价 > 0 的径级
  const canAdjustTier = (tierIdx: 0 | 1 | 2) => tierPriceArr[tierIdx] - handlingPerCubic > 0;

  // 每个径级允许微调的最大幅度（保护小基数径级不被扭曲）
  const maxPerDiaDelta = counts.map((c, idx) => {
    // 4/6/28/30/32cm 如果本来是 0 根，严禁为凑数从 0 造根
    if ((idx <= 1 || idx >= 12) && c === 0) return 0;
    // 8cm 和 26cm 若本来是 0 根也不主动从 0 造根
    if ((idx === 2 || idx === 11) && c === 0) return 0;
    if (c === 0) {
      // 仅允许 10~22cm 中权重 > 0 的主力径级在必要时补 1~2 根
      return idx >= 3 && idx <= 9 && activeWeights[idx] > 0 ? 2 : 0;
    }
    return Math.min(8, Math.max(3, Math.ceil(c * 0.3)));
  });

  const tier3Candidates = [5, 6, 7, 8, 9, 10].filter(
    (idx) => canAdjustTier(2) && maxPerDiaDelta[idx] > 0
  );
  const tier2Candidates = [3, 4].filter(
    (idx) => canAdjustTier(1) && maxPerDiaDelta[idx] > 0
  );
  // 已有木头的 8cm（及历史真有根数的 4/6cm）仅作为最后一层兜底，绝不从 0 造根
  const tier1Candidates = [2, 1, 0].filter(
    (idx) => canAdjustTier(0) && counts[idx] > 0 && maxPerDiaDelta[idx] > 0
  );

  // 辅助：在一张体积微调表中寻找最小改动步数的 0 误差解
  const searchSingleTable = (table: Map<number, VolumeDeltaPath>): number[] | null => {
    let bestCounts: number[] | null = null;
    let bestSteps = Infinity;

    for (const entry of table.values()) {
      if (entry.steps >= bestSteps) continue;
      const cand = applyDeltas(counts, entry.deltas);
      if (!isDistributionReasonable(cand, params.prices, handlingPerCubic)) continue;
      if (evalCounts(cand).finalAmount === target) {
        bestSteps = entry.steps;
        bestCounts = cand;
        if (bestSteps <= 1) break;
      }
    }
    return bestCounts;
  };

  // 第 1 层：仅微调主力大材 14~24cm（0.001 方步长，全覆盖 [-350, +350]，<1ms）
  let table3: Map<number, VolumeDeltaPath> | null = null;
  if (tier3Candidates.length > 0) {
    table3 = buildVolumeDeltaTable(counts, tier3Candidates, 7, 380, 1000, maxPerDiaDelta);
    const hit1 = searchSingleTable(table3);
    if (hit1) {
      return { exact: true, items: countsToItems(hit1), finalAmount: target };
    }
  }

  // 第 2 层：联合中材 (10~12cm) + 大材 (14~24cm) 做 Meet-in-the-middle 精确匹配
  let table2: Map<number, VolumeDeltaPath> | null = null;
  if (tier2Candidates.length > 0) {
    table2 = buildVolumeDeltaTable(counts, tier2Candidates, 6, 300, 1000, maxPerDiaDelta);
    const hit2Only = searchSingleTable(table2);
    if (hit2Only) {
      return { exact: true, items: countsToItems(hit2Only), finalAmount: target };
    }
  }

  if (table2 && table3) {
    // 预计算 table3 每个体积增量对应的大材净金额近似增量，按增量分桶实现 O(1) 配对
    const baseCalc = afterCoarse;
    const baseDiff = target - baseCalc.finalAmount;
    const t3ByDeltaAmt = new Map<number, Array<{ vol: number; path: VolumeDeltaPath }>>();
    const netP3 = p3 - handlingPerCubic;

    for (const [vol3, path3] of table3.entries()) {
      const approxAmt3 = Math.round((vol3 / 1000) * netP3);
      const bucket = t3ByDeltaAmt.get(approxAmt3) || [];
      bucket.push({ vol: vol3, path: path3 });
      t3ByDeltaAmt.set(approxAmt3, bucket);
    }

    const netP2 = p2 - handlingPerCubic;
    let bestCounts: number[] | null = null;
    let bestSteps = Infinity;

    for (const [vol2, path2] of table2.entries()) {
      if (path2.steps >= bestSteps) continue;
      const approxAmt2 = Math.round((vol2 / 1000) * netP2);
      const needAmt3 = baseDiff - approxAmt2;

      // 留 ±2 元四舍五入余量（覆盖各档独立 ROUND 与按方归堆费联动舍入）
      for (let jitter = -2; jitter <= 2; jitter++) {
        const bucket = t3ByDeltaAmt.get(needAmt3 + jitter);
        if (!bucket) continue;
        for (const item3 of bucket) {
          const totalSteps = path2.steps + item3.path.steps;
          if (totalSteps >= bestSteps) continue;
          const cand = applyDeltas(counts, path2.deltas, item3.path.deltas);
          if (!isDistributionReasonable(cand, params.prices, handlingPerCubic)) continue;
          if (evalCounts(cand).finalAmount === target) {
            bestSteps = totalSteps;
            bestCounts = cand;
          }
        }
      }
    }

    if (bestCounts) {
      return { exact: true, items: countsToItems(bestCounts), finalAmount: target };
    }
  }

  // 第 3 层：若单价极高（如 > 1000）或仅单档有价，再把「已有木头的 8cm（及历史已有 4/6cm）」纳入联调（仍绝不从 0 造怪根）
  if (tier1Candidates.length > 0) {
    const table1 = buildVolumeDeltaTable(counts, tier1Candidates, 4, 1500, 10000, maxPerDiaDelta);
    const hit1Only = searchSingleTable(table1);
    if (hit1Only) {
      return { exact: true, items: countsToItems(hit1Only), finalAmount: target };
    }

    // 与大材或中材联合配对
    const partnerTable = table3 || table2;
    const partnerNetP = table3 ? p3 - handlingPerCubic : p2 - handlingPerCubic;
    if (partnerTable) {
      const baseDiff = target - afterCoarse.finalAmount;
      const partnerByAmt = new Map<number, VolumeDeltaPath[]>();
      for (const [volP, pathP] of partnerTable.entries()) {
        const approxAmt = Math.round((volP / 1000) * partnerNetP);
        const list = partnerByAmt.get(approxAmt) || [];
        list.push(pathP);
        partnerByAmt.set(approxAmt, list);
      }

      const netP1 = p1 - handlingPerCubic;
      let bestCounts: number[] | null = null;
      let bestSteps = Infinity;

      for (const [vol1, path1] of table1.entries()) {
        if (path1.steps >= bestSteps) continue;
        const approxAmt1 = Math.round((vol1 / 10000) * netP1);
        const needPartner = baseDiff - approxAmt1;

        for (let jitter = -2; jitter <= 2; jitter++) {
          const list = partnerByAmt.get(needPartner + jitter);
          if (!list) continue;
          for (const pathP of list) {
            const totalSteps = path1.steps + pathP.steps;
            if (totalSteps >= bestSteps) continue;
            const cand = applyDeltas(counts, path1.deltas, pathP.deltas);
            if (!isDistributionReasonable(cand, params.prices, handlingPerCubic)) continue;
            if (evalCounts(cand).finalAmount === target) {
              bestSteps = totalSteps;
              bestCounts = cand;
            }
          }
        }
      }

      if (bestCounts) {
        return { exact: true, items: countsToItems(bestCounts), finalAmount: target };
      }
    }
  }

  return emptyFail(`这个金额或单价凑不出正好 ¥${target}，请调一下金额或单价`);
}
