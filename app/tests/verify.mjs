import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import {
  AI_PROVIDER_PRESETS,
  DEFAULT_SETTINGS,
  QWEN_MODEL_PRESETS,
  calculateOrder,
  createDefaultItems,
  evaluatePaperVolumeWarnings,
  formatTallyText,
  getOrderExportStatus,
  hasExportRelevantChanges,
  isValidCalendarDate,
  mergeAppSettingsForSync,
  normalizeAppSettings,
  parseTallyRecord,
  pickOrdersForTarget,
  reconcileRecognitionAudit,
  resolvePaperVolumeChecks,
  resolveRecognizedDate,
  resolveRecognizedPrices,
  resolveSegmentedCounts,
  roundTo,
  snapshotProviderSettings,
  summarizeCustomerExportStatus,
  switchAiProviderSettings,
} from '../src/utils/timber.ts';
import {
  generateOrderByTargetAmount,
  learnDiameterProfile,
} from '../src/utils/reverseOrder.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeOrder(overrides = {}) {
  return {
    id: 'ord_test_1',
    customerId: 'cus_1',
    customerName: '测试客户',
    customerPhone: '13800138000',
    date: '2026-11-26',
    companyName: '永鸿木业有限公司',
    items: createDefaultItems(overrides.counts || {}),
    prices: overrides.prices || { tier1: 680, tier2: 760, tier3: 760 },
    deductions: overrides.deductions || {
      handlingLabel: '归堆费',
      handlingMode: 'fixed',
      handlingValue: 425,
      rotLabel: '烂木头',
      rotMode: 'per_piece',
      rotCount: 0,
      rotUnitPrice: 25,
      rotFixedAmount: 0,
    },
    roundDown: false,
    integerAmount: true,
    note: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  };
}

test('1. 真实复杂大单（432根）方数、占比、三档金额与实付总值 100% 精准回归', () => {
  const ord = makeOrder({
    counts: {
      4: 1,
      6: 1,
      8: 47,
      10: 105,
      12: 73,
      14: 75,
      16: 40,
      18: 43,
      20: 23,
      22: 13,
      24: 7,
      26: 4,
    },
  });
  const c = calculateOrder(ord);
  assert.equal(c.totalCount, 432);
  assert.equal(c.tier1Volume, 1.4884);
  assert.equal(c.tier2Volume, 9.251);
  assert.equal(c.tier3Volume, 24.927);
  assert.equal(c.totalVolume, 35.6664);
  assert.equal(c.volume10Plus, 34.178);
  assert.equal(roundTo(c.ratio14Plus * 100, 2), 72.93);
  assert.equal(c.tier1Amount, 1012);
  assert.equal(c.tier2Amount, 7031);
  assert.equal(c.tier3Amount, 18945);
  assert.equal(c.woodTotalAmount, 26988);
  assert.equal(c.handlingAmount, -425);
  assert.equal(c.rotAmount, 0);
  assert.equal(c.finalAmount, 26563);
});

test('2. 远离零四舍五入与扣费规则（正负数兼容、按方/固定、按根/固定、0根防NaN）', () => {
  // Excel ROUND(-4.5, 0) === -5
  assert.equal(roundTo(-4.5, 0), -5);
  assert.equal(roundTo(4.5, 0), 5);

  const ordPos = makeOrder({
    counts: { 10: 10, 14: 10 }, // 0.45 + 0.83 = 1.28 方
    prices: { tier1: 600, tier2: 700, tier3: 800 },
    deductions: {
      handlingLabel: '归堆费',
      handlingMode: 'per_cubic',
      handlingValue: 12,
      rotLabel: '烂木头',
      rotMode: 'per_piece',
      rotCount: 2,
      rotUnitPrice: 25,
      rotFixedAmount: 0,
    },
  });
  const ordNeg = makeOrder({
    ...ordPos,
    deductions: { ...ordPos.deductions, handlingValue: -12 },
  });

  const cPos = calculateOrder(ordPos);
  const cNeg = calculateOrder(ordNeg);
  assert.equal(cPos.handlingAmount, cNeg.handlingAmount);
  assert.equal(cPos.handlingAmount, -15); // round(-1.28 * 12) = -15.36 -> -15
  assert.equal(cPos.rotAmount, -50);
  assert.equal(cPos.finalAmount, 315 + 664 - 15 - 50);

  // 空单防 NaN / Infinity
  const empty = calculateOrder(makeOrder({ counts: {}, deductions: { ...ordPos.deductions, handlingValue: 0, rotCount: 0 } }));
  assert.equal(empty.totalCount, 0);
  assert.equal(empty.totalVolume, 0);
  assert.equal(empty.ratio14Plus, 0);
  assert.equal(empty.finalAmount, 0);
});

test('3. 日历日期合法性校验（拦截不存在日期、放行闰年与正常日期）', () => {
  assert.equal(isValidCalendarDate('2026-11-26'), true);
  assert.equal(isValidCalendarDate('2024-02-29'), true);
  assert.equal(isValidCalendarDate('2026-02-29'), false);
  assert.equal(isValidCalendarDate('2026-02-30'), false);
  assert.equal(isValidCalendarDate('2026-13-01'), false);
  assert.equal(isValidCalendarDate(''), false);
});

test('4. 智能凑单算法（优先达标且超出最少；总额不足时全选）', () => {
  const o1 = makeOrder({ id: 'o1', counts: { 20: 1000 }, prices: { tier1: 0, tier2: 0, tier3: 1000 }, deductions: { ...makeOrder().deductions, handlingValue: 0 } }); // 160 * 1000 = 160,000
  const o2 = makeOrder({ id: 'o2', counts: { 20: 1500 }, prices: { tier1: 0, tier2: 0, tier3: 1000 }, deductions: { ...makeOrder().deductions, handlingValue: 0 } }); // 240,000
  const o3 = makeOrder({ id: 'o3', counts: { 20: 2000 }, prices: { tier1: 0, tier2: 0, tier3: 1000 }, deductions: { ...makeOrder().deductions, handlingValue: 0 } }); // 320,000
  const o4 = makeOrder({ id: 'o4', counts: { 20: 2500 }, prices: { tier1: 0, tier2: 0, tier3: 1000 }, deductions: { ...makeOrder().deductions, handlingValue: 0 } }); // 400,000

  // 凑 500,000：最佳组合应为 o1(160k) + o3(320k)? 不达标(480k)；应为 o2(240k) + o3(320k) = 560k 或 o1(160k) + o4(400k) = 560k
  const picked = pickOrdersForTarget([o1, o2, o3, o4], 500000);
  const sum = [o1, o2, o3, o4]
    .filter((o) => picked.includes(o.id))
    .reduce((s, o) => s + calculateOrder(o).finalAmount, 0);
  assert.ok(sum >= 500000, `凑单总额应达标，实际=${sum}`);
  assert.equal(sum, 560000);

  // 目标大于全部总和时全选
  const allPicked = pickOrdersForTarget([o1, o2], 9999999);
  assert.equal(allPicked.length, 2);
});

test('5. 内置 Excel 模板 (public/template.xlsx) 结构与多表生成完整性校验', async () => {
  const tplPath = path.resolve(__dirname, '../public/template.xlsx');
  const buf = await fs.readFile(tplPath);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);

  assert.equal(wb.worksheets.length, 1, '模板必须恰好包含 1 个标准工作表');
  const ws = wb.worksheets[0];
  assert.equal(String(ws.getCell('A1').value || '').trim(), '永鸿木业有限公司');
  assert.equal(ws.getCell('A1').font?.name, '宋体');
  assert.equal(ws.getCell('A1').font?.charset, 134);
  assert.equal(ws.getCell('A1').font?.family, 1);
  // 校验全表第 1~23 行已统一收紧至 20 磅紧凑行高
  for (let r = 1; r <= 23; r++) {
    assert.equal(ws.getRow(r).height, 20, `模板第 ${r} 行行高应为 20 磅`);
  }
  assert.equal(String(ws.getCell('A3').value || '').trim(), '杉原木检码单');
  assert.equal(String(ws.getCell('D23').value || '').trim(), '14百分比');
  // 确认没有被删掉的 Row 24 备注行
  assert.equal(ws.getCell('A24').value, null);
  assert.equal(ws.getCell('D24').value, null);

  // 校验独立克隆样式设置数字格式后，金额列('0')绝不会污染共享样式的材积列(B)和方数列(D/E)
  const setCellNumFmt = (cell, fmt) => {
    const cloned = cell.style ? JSON.parse(JSON.stringify(cell.style)) : {};
    cloned.numFmt = fmt;
    cell.style = cloned;
  };
  ws.name = '测试客户_2026-11-26';
  ws.getCell('B5').value = 0.0113;
  setCellNumFmt(ws.getCell('B5'), 'General');
  ws.getCell('D8').value = { formula: 'B8*C8', result: 4.59 };
  setCellNumFmt(ws.getCell('D8'), 'General');
  ws.getCell('E8').value = { formula: 'D8+D9', result: 19.07 };
  setCellNumFmt(ws.getCell('E8'), 'General');
  ws.getCell('D20').value = { formula: 'E8+E5+E10', result: 84.848 };
  setCellNumFmt(ws.getCell('D20'), 'General');
  ws.getCell('G5').value = { formula: 'ROUND(E5*F5,0)', result: 37 };
  setCellNumFmt(ws.getCell('G5'), '0');
  ws.getCell('G23').value = { formula: 'ROUND(G20+G21+G22,0)', result: 26563 };
  setCellNumFmt(ws.getCell('G23'), '0');

  const outBuf = await wb.xlsx.writeBuffer();
  const wb2 = new ExcelJS.Workbook();
  await wb2.xlsx.load(outBuf);
  const ws2 = wb2.worksheets[0];
  assert.equal(ws2.name, '测试客户_2026-11-26');
  assert.equal(ws2.getCell('G23').result, 26563);
  assert.equal(ws2.getCell('G5').numFmt, '0');
  assert.equal(ws2.getCell('G23').numFmt, '0');
  // 材积与方数格绝不能被污染成整数格式 '0'
  for (const addr of ['B5', 'B8', 'D8', 'E8', 'D20', 'E20']) {
    assert.notEqual(ws2.getCell(addr).numFmt, '0', `${addr} 不得被污染为整数格式`);
  }

  // 确认导出层固定扣费模式不再往 E21/E22 写“固定”二字，且第 1-2 行抬头行高为 20
  const excelSrc = await fs.readFile(path.resolve(__dirname, '../src/utils/excel.ts'), 'utf8');
  assert.equal(excelSrc.includes("ws.getCell('E21').value = '固定'"), false);
  assert.equal(excelSrc.includes("ws.getCell('E22').value = '固定'"), false);
  assert.ok(excelSrc.includes('ws.getRow(1).height = 20;'));
  assert.ok(excelSrc.includes('ws.getRow(2).height = 20;'));
  assert.ok(excelSrc.includes("PUBLIC_EXPORT_FOLDER = 'Documents/永鸿木业/最新导出'"));
});

test('6. AI 手写单价格算式识别与数学除法反算纠偏校验', () => {
  // 场景 A：真实样张（8cm: 0.062×650=40 保留 650 不误改 645；下方涂改 15.099×780(看花眼)=11324 自动纠偏为 750）
  const p1 = resolveRecognizedPrices(
    { tier1: 650, tier2: 780, tier3: null },
    [
      { tier: 'tier1', volume: 0.062, unitPrice: 650, amount: 40 },
      { tier: 'tier23', volume: 15.099, unitPrice: 780, amount: 11324 },
    ],
    { 8: 2, 10: 23, 12: 42, 14: 71, 16: 34, 18: 11, 20: 2, 22: 1 }
  );
  assert.deepEqual(p1, { tier1: 650, tier2: 750, tier3: 750 });

  // 场景 B：AI 漏填 unitPrice 且漏标 tier，根据总方数 18.665 与 14185 自动反推出 tier2=760, tier3=760
  const p2 = resolveRecognizedPrices(
    { tier1: null, tier2: null, tier3: null },
    [{ tier: null, volume: 18.665, unitPrice: null, amount: 14185 }],
    { 10: 44, 12: 45, 14: 45, 16: 74, 18: 11, 20: 2, 22: 1, 24: 1 }
  );
  assert.equal(p2.tier2, 760);
  assert.equal(p2.tier3, 760);

  // 场景 C：非整十真实单价（如 755）精准保留，离谱异常值（如把总金额 14185 当单价）自动拦掉
  const p3 = resolveRecognizedPrices(
    { tier1: 14185, tier2: null, tier3: null },
    [{ tier: 'tier23', volume: 10.0, unitPrice: 750, amount: 7550 }],
    { 14: 120 }
  );
  assert.equal(p3.tier1, undefined);
  assert.equal(p3.tier2, 755);
  assert.equal(p3.tier3, 755);

  // 场景 D：真实单据回归（错抄加减小材/扣费后的实付金额，或小材漏抄方数时，绝不把正确的 710/770/750/680 篡改成 709/769/753/1010）
  const p4 = resolveRecognizedPrices(
    { tier1: 650, tier2: null, tier3: null },
    [
      { tier: 'tier1', volume: 0.279, unitPrice: 650, amount: 181 },
      { tier: 'tier23', volume: 17.324, unitPrice: 710, amount: 12281 },
    ],
    { 8: 9, 10: 95, 12: 68, 14: 57, 16: 21, 18: 13, 20: 1 }
  );
  assert.deepEqual(p4, { tier1: 650, tier2: 710, tier3: 710 });

  const p5 = resolveRecognizedPrices(
    { tier1: null, tier2: 770, tier3: 770 },
    [{ tier: 'tier23', volume: 84.834, unitPrice: 770, amount: 65262 }],
    { 10: 102, 12: 235, 14: 245, 16: 138, 18: 95, 20: 48, 22: 30, 24: 19, 26: 5, 28: 2 }
  );
  assert.deepEqual(p5, { tier2: 770, tier3: 770 });

  const p6 = resolveRecognizedPrices(
    { tier1: 680, tier2: 750, tier3: 750 },
    [
      { tier: 'tier1', volume: 0.434, unitPrice: 680, amount: 295 },
      { tier: 'tier1', volume: 0.362, unitPrice: 680, amount: 364 },
      { tier: 'tier23', volume: 32.955, unitPrice: 750, amount: 24716 },
    ],
    { 6: 2, 8: 30, 10: 112, 12: 158, 14: 99 }
  );
  assert.deepEqual(p6, { tier1: 680, tier2: 750, tier3: 750 });
});

const ZERO_DEDUCTIONS = {
  handlingLabel: '归堆费',
  handlingMode: 'fixed',
  handlingValue: 0,
  rotLabel: '烂木头',
  rotMode: 'fixed',
  rotCount: 0,
  rotUnitPrice: 25,
  rotFixedAmount: 0,
};

test('7. 按目标金额反推单子（65262 元示例、改单价自动联动、换一批分布）0 误差校验', () => {
  const profile = learnDiameterProfile([]);
  const pDefault = { tier1: 650, tier2: 760, tier3: 760 };
  const res1 = generateOrderByTargetAmount({
    targetAmount: 65262,
    prices: pDefault,
    deductions: ZERO_DEDUCTIONS,
    profile,
    seed: 1001,
  });

  assert.equal(res1.exact, true, `65262 应精确配平，实际原因: ${res1.reason}`);
  assert.equal(res1.finalAmount, 65262);
  const calc1 = calculateOrder({
    items: res1.items,
    prices: pDefault,
    deductions: ZERO_DEDUCTIONS,
    roundDown: false,
    integerAmount: true,
  });
  assert.equal(calc1.finalAmount, 65262);

  // 校验分布合理：不给 4/6/28~32cm 凭空造根，8cm 少于 10cm 以上
  const byDia = Object.fromEntries(res1.items.map((it) => [it.diameter, it.count]));
  for (const d of [4, 6, 28, 30, 32]) {
    assert.equal(byDia[d], 0, `${d}cm 默认不应造根`);
  }
  const count10Plus = res1.items.filter((it) => it.diameter >= 10).reduce((s, it) => s + it.count, 0);
  assert.ok(byDia[8] < count10Plus * 0.2, '8cm 应明显少于 10cm 以上');
  assert.ok(calc1.ratio14Plus >= 0.5 && calc1.ratio14Plus <= 0.85, '14cm以上占比应在合理收货范围');

  // 修改单价（涨价到 700/820/860）：同 seed 下总方数自然减少，但实付依然精确等于 65262
  const pHigher = { tier1: 700, tier2: 820, tier3: 860 };
  const resHigher = generateOrderByTargetAmount({
    targetAmount: 65262,
    prices: pHigher,
    deductions: ZERO_DEDUCTIONS,
    profile,
    seed: 1001,
  });
  assert.equal(resHigher.exact, true);
  const calcHigher = calculateOrder({
    items: resHigher.items,
    prices: pHigher,
    deductions: ZERO_DEDUCTIONS,
    roundDown: false,
    integerAmount: true,
  });
  assert.equal(calcHigher.finalAmount, 65262);
  assert.ok(calcHigher.totalVolume < calc1.totalVolume, '涨价后同金额所需总方数应减少');

  // 换一批（换 seed）：根数发生变化，依然精确等于 65262
  const res2 = generateOrderByTargetAmount({
    targetAmount: 65262,
    prices: pDefault,
    deductions: ZERO_DEDUCTIONS,
    profile,
    seed: 202609,
  });
  assert.equal(res2.exact, true);
  assert.equal(res2.finalAmount, 65262);
  assert.notDeepEqual(
    res1.items.map((x) => x.count),
    res2.items.map((x) => x.count),
    '换一批后根数组合应有自然变化'
  );
});

test('8. 学习已收录历史客户表格分布（自动排除 reverse/已删/空单）', () => {
  const real1 = makeOrder({
    id: 'real_1',
    counts: { 8: 12, 10: 50, 12: 60, 14: 70, 16: 45, 18: 30, 20: 15, 22: 8 },
  });
  const real2 = makeOrder({
    id: 'real_2',
    source: 'photo',
    counts: { 8: 8, 10: 40, 12: 55, 14: 80, 16: 50, 18: 35, 20: 18, 22: 10, 24: 4 },
  });
  const ignoredReverse = makeOrder({
    id: 'rev_1',
    source: 'reverse',
    counts: { 32: 999 },
  });
  const ignoredDeleted = makeOrder({
    id: 'del_1',
    deleted: true,
    counts: { 30: 999 },
  });
  const ignoredTiny = makeOrder({
    id: 'tiny_1',
    counts: { 4: 2 },
  });

  const profile = learnDiameterProfile([real1, real2, ignoredReverse, ignoredDeleted, ignoredTiny]);
  assert.equal(profile.sampleCount, 2, '只应统计 2 张真实有效历史单');
  assert.equal(profile.weights[14], 0, '被排除的 reverse 单里的 32cm 不得污染分布');
  assert.equal(profile.weights[13], 0, '被排除的已删单里的 30cm 不得污染分布');

  const res = generateOrderByTargetAmount({
    targetAmount: 65262,
    prices: { tier1: 650, tier2: 760, tier3: 760 },
    deductions: ZERO_DEDUCTIONS,
    profile,
    seed: 42,
  });
  assert.equal(res.exact, true);
  assert.equal(res.finalAmount, 65262);
});

test('9. 含固定归堆费、按方归堆费与烂木头扣费时，最终实付依然严格 0 误差', () => {
  const profile = learnDiameterProfile([]);
  const prices = { tier1: 650, tier2: 760, tier3: 760 };

  // 场景 A：按方归堆费 12 元/方 + 烂木头 3 根 × 25 元
  const dedPerCubic = {
    handlingLabel: '归堆费',
    handlingMode: 'per_cubic',
    handlingValue: 12,
    rotLabel: '烂木头',
    rotMode: 'per_piece',
    rotCount: 3,
    rotUnitPrice: 25,
    rotFixedAmount: 0,
  };
  const rA = generateOrderByTargetAmount({
    targetAmount: 65262,
    prices,
    deductions: dedPerCubic,
    profile,
    seed: 77,
  });
  assert.equal(rA.exact, true, `按方归堆费应精确配平，实际: ${rA.reason}`);
  const cA = calculateOrder({
    items: rA.items,
    prices,
    deductions: dedPerCubic,
    roundDown: false,
    integerAmount: true,
  });
  assert.equal(cA.finalAmount, 65262);
  assert.ok(cA.handlingAmount < 0 && cA.rotAmount === -75);

  // 场景 B：固定归堆费 425 元
  const dedFixed = {
    ...ZERO_DEDUCTIONS,
    handlingMode: 'fixed',
    handlingValue: 425,
  };
  const rB = generateOrderByTargetAmount({
    targetAmount: 28888,
    prices: { tier1: 680, tier2: 750, tier3: 780 },
    deductions: dedFixed,
    profile,
    seed: 88,
  });
  assert.equal(rB.exact, true);
  const cB = calculateOrder({
    items: rB.items,
    prices: { tier1: 680, tier2: 750, tier3: 780 },
    deductions: dedFixed,
    roundDown: false,
    integerAmount: true,
  });
  assert.equal(cB.finalAmount, 28888);
  assert.equal(cB.handlingAmount, -425);
});

test('10. 批量连续金额压测（400 个连续整数金额 × 多档单价组合 100% 精确 0 误差）', () => {
  const profile = learnDiameterProfile([]);
  const priceSets = [
    { tier1: 650, tier2: 760, tier3: 760 },
    { tier1: 600, tier2: 700, tier3: 800 },
    { tier1: 650, tier2: 750, tier3: 820 },
    { tier1: 700, tier2: 880, tier3: 1120 },
  ];

  const startMs = Date.now();
  for (let pIdx = 0; pIdx < priceSets.length; pIdx++) {
    const prices = priceSets[pIdx];
    const baseTarget = 15000 + pIdx * 17000;
    for (let offset = 0; offset < 100; offset++) {
      const target = baseTarget + offset;
      const res = generateOrderByTargetAmount({
        targetAmount: target,
        prices,
        deductions: ZERO_DEDUCTIONS,
        profile,
        seed: 5000 + offset,
      });
      assert.equal(res.exact, true, `单价组#${pIdx} 目标 ¥${target} 应 0 误差，实际: ${res.reason}`);
      const c = calculateOrder({
        items: res.items,
        prices,
        deductions: ZERO_DEDUCTIONS,
        roundDown: false,
        integerAmount: true,
      });
      assert.equal(c.finalAmount, target);
    }
  }
  const elapsed = Date.now() - startMs;
  assert.ok(elapsed < 4000, `400 次精确反推应足够快，实际耗时 ${elapsed}ms`);
});

test('11. 数学无解与非法边界严格拦截（绝不塞怪根或静默输出近似错单）', () => {
  const profile = learnDiameterProfile([]);
  const prices = { tier1: 650, tier2: 760, tier3: 760 };

  // 1 元、7 元、小数、负数、0 元均拦截
  for (const badTarget of [0, -100, 65262.5, 1, 7]) {
    const r = generateOrderByTargetAmount({
      targetAmount: badTarget,
      prices,
      deductions: ZERO_DEDUCTIONS,
      profile,
      seed: 1,
    });
    assert.equal(r.exact, false, `非法或过小金额 ${badTarget} 不得假装成功`);
    assert.equal(r.items.reduce((s, x) => s + x.count, 0), 0);
  }

  // 净单价 <= 0（按方归堆费 >= 单价）拦截
  const rBadFee = generateOrderByTargetAmount({
    targetAmount: 10000,
    prices: { tier1: 600, tier2: 600, tier3: 600 },
    deductions: { ...ZERO_DEDUCTIONS, handlingMode: 'per_cubic', handlingValue: 600 },
    profile,
    seed: 1,
  });
  assert.equal(rBadFee.exact, false);
  assert.ok(rBadFee.reason && rBadFee.reason.includes('单价'));

  // 极端偶数单价 2000 且 10~32cm 均为 0.001 倍数 -> 奇数元 10001 在仅 8~26cm (8cm 0.031*2000=62 也是偶数) 严格无解
  const rOdd = generateOrderByTargetAmount({
    targetAmount: 10001,
    prices: { tier1: 2000, tier2: 2000, tier3: 2000 },
    deductions: ZERO_DEDUCTIONS,
    profile,
    seed: 1,
  });
  assert.equal(rOdd.exact, false, '数学无解时绝不得返回近似错单');
  assert.equal(rOdd.items.reduce((s, x) => s + x.count, 0), 0);
});

test('12. 手写日期宽容解析、防「日」字错认、跨年补年与非法日期拦截', () => {
  const ref = '2026-11-27';

  // 常见手写格式全兼容（含中文间隔号·/•、尾随句点、少前导0、斜杠与全角字符）
  assert.equal(resolveRecognizedDate('10.16日', '2026-10-16', ref), '2026-10-16');
  assert.equal(resolveRecognizedDate('10·16日', '2026-10-16', ref), '2026-10-16');
  assert.equal(resolveRecognizedDate('11•8日', '2026-11-8', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('10.16.', '2026-10-16', ref), '2026-10-16');
  assert.equal(resolveRecognizedDate('11.8。', '', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('11.8日', '2026-11-8', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('10.13', '', ref), '2026-10-13');
  assert.equal(resolveRecognizedDate('', '2026-11-8', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('2026/11/8', '', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('10月16日', '', ref), '2026-10-16');
  assert.equal(resolveRecognizedDate('11月8号', '', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('26.11.8', '', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('日期：１０．１６日', '', ref), '2026-10-16');

  // dateRaw 优先纠偏：原文抄对了 11.8日 或 十月十六日，AI 在 date 里手滑写错时自动纠偏
  assert.equal(resolveRecognizedDate('11.8日', '2026-11-18', ref), '2026-11-08');
  assert.equal(resolveRecognizedDate('十月十六日', '2026-10-18', ref), '2026-10-16');
  assert.equal(resolveRecognizedDate('十一月八号', '', ref), '2026-11-08');

  // 跨年补年 & 闰日回溯：1月扫去年12.25日回退去年；2026年扫2.29日回溯至2024闰年
  assert.equal(resolveRecognizedDate('12.25日', '2027-12-25', '2027-01-05'), '2026-12-25');
  assert.equal(resolveRecognizedDate('', '2027-12-25', '2027-01-05'), '2027-12-25');
  assert.equal(resolveRecognizedDate('12.05日', '', ref), '2026-12-05');
  assert.equal(resolveRecognizedDate('2.29日', '', ref), '2024-02-29');

  // 否定/模糊/非法原文严禁回退采信 AI 猜测的 parsedDate
  assert.equal(resolveRecognizedDate('无', '2026-11-27', ref), undefined);
  assert.equal(resolveRecognizedDate('看不清', '2026-11-27', ref), undefined);
  assert.equal(resolveRecognizedDate('未写', '2026-11-27', ref), undefined);
  assert.equal(resolveRecognizedDate('11.88', '2026-11-18', ref), undefined);
  assert.equal(resolveRecognizedDate('11.88.', '2026-11-18', ref), undefined);
  assert.equal(resolveRecognizedDate('2026-02-30', '2026-02-28', ref), undefined);
  assert.equal(resolveRecognizedDate('2019-10-16', '', ref), undefined);
  assert.equal(resolveRecognizedDate('', '', ref), undefined);
});

test('13. 单据导出标记判定、改单防误判与客户卡片汇总状态校验', () => {
  const base = makeOrder({
    counts: { 10: 20, 14: 15 },
    exportedAt: 1700000000000,
    exportedDirty: false,
  });

  // 1) 单据状态判定
  assert.equal(getOrderExportStatus({}), 'unexported');
  assert.equal(getOrderExportStatus({ exportedAt: 1700000000000 }), 'exported');
  assert.equal(getOrderExportStatus({ exportedAt: 1700000000000, exportedDirty: true }), 'modified');

  // 2) 非导出相关字段变动（标记报账、更新 updatedAt、补备注）绝不误触发「已改未重导」
  const onlyMetaChanged = {
    ...base,
    reportedMonth: '2026-11',
    note: '内部备忘',
    updatedAt: base.updatedAt + 99999,
  };
  assert.equal(hasExportRelevantChanges(base, onlyMetaChanged), false);

  // 3) 导出相关账目或客户资料改动精准触发
  assert.equal(
    hasExportRelevantChanges(base, { ...base, customerName: '测试客户新' }),
    true
  );
  assert.equal(
    hasExportRelevantChanges(base, { ...base, prices: { ...base.prices, tier3: 820 } }),
    true
  );
  assert.equal(
    hasExportRelevantChanges(base, {
      ...base,
      items: base.items.map((x) => (x.diameter === 14 ? { ...x, count: 16 } : x)),
    }),
    true
  );

  // 4) 客户卡片汇总状态
  assert.equal(summarizeCustomerExportStatus([]).kind, 'empty');
  assert.equal(
    summarizeCustomerExportStatus([
      { exportedAt: 100 },
      { exportedAt: 200, exportedDirty: false },
    ]).kind,
    'all_exported'
  );
  assert.equal(
    summarizeCustomerExportStatus([{}, {}]).kind,
    'all_unexported'
  );
  const partial = summarizeCustomerExportStatus([
    { exportedAt: 100 },
    {},
  ]);
  assert.equal(partial.kind, 'partial');
  assert.equal(partial.pendingCount, 1);

  const modOnly = summarizeCustomerExportStatus([
    { exportedAt: 100 },
    { exportedAt: 200, exportedDirty: true },
  ]);
  assert.equal(modOnly.kind, 'modified_only');
  assert.equal(modOnly.modifiedCount, 1);
  assert.equal(modOnly.pendingCount, 1);
});

test('14. 正字符号串解析、满5自动进位、加X条与三方交叉核对全分支校验', () => {
  // 1) 逐字符号串解析（支持直观 1~4 数字尾笔 + 兼容旧汉字）与换行续记满 5 自动进位
  const t1 = parseTallyRecord({ marks: '正正正正正正正正正正正正正正3', extra: 0 });
  assert.deepEqual(t1, { full: 14, strokes: 3, extra: 0, tallyBaseCount: 73, totalCount: 73 });
  assert.equal(formatTallyText(t1), '14个正+3笔=73根');

  // 真机测试样张：10="正正"(10), 12="2"(T=2笔), 14="3"(F=3笔), 16="正4"(9)
  assert.equal(parseTallyRecord({ marks: '正正' })?.totalCount, 10);
  assert.equal(parseTallyRecord({ marks: '2' })?.totalCount, 2);
  assert.equal(parseTallyRecord({ marks: '3' })?.totalCount, 3);
  assert.equal(parseTallyRecord({ marks: '正4' })?.totalCount, 9);

  // 换行两段残笔合并进位：4正+3笔 + 2正+4笔 = 37笔 = 7正+2笔
  const tWrap = parseTallyRecord({ marks: '正正正正3 正正4', extra: 0 });
  assert.deepEqual(tWrap, { full: 7, strokes: 2, extra: 0, tallyBaseCount: 37, totalCount: 37 });
  assert.equal(formatTallyText(tWrap), '7个正+2笔=37根');

  // 含「加8条」未画正字追加
  const tExtra = parseTallyRecord({ marks: '正正正正正正正 4', extra: 8 });
  assert.deepEqual(tExtra, { full: 7, strokes: 4, extra: 8, tallyBaseCount: 39, totalCount: 47 });
  assert.equal(formatTallyText(tExtra), '7个正+4笔+另记8根=47根');

  // 纯尾笔（无完整正）与纯完整正（无尾笔）
  assert.equal(formatTallyText(parseTallyRecord({ marks: '4' })), '4笔=4根');
  assert.equal(formatTallyText(parseTallyRecord({ marks: '正正正' })), '3个正=15根');

  // 数值回退 + null/undefined 归一化 + 续行 strokes>=5 自动进位 + 拒绝多位数/boolean/说明文字
  assert.deepEqual(parseTallyRecord({ full: 6, strokes: 7, extra: null }), {
    full: 7,
    strokes: 2,
    extra: 0,
    tallyBaseCount: 37,
    totalCount: 37,
  });
  assert.deepEqual(parseTallyRecord({ full: null, strokes: 3 }), {
    full: 0,
    strokes: 3,
    extra: 0,
    tallyBaseCount: 3,
    totalCount: 3,
  });
  assert.equal(parseTallyRecord({ marks: '12' }), null, '连续两位数不得被误拆成1+2笔');
  assert.equal(parseTallyRecord({ marks: '无正字-未画' }), null);
  assert.equal(parseTallyRecord({ full: true, strokes: 2 }), null);
  assert.equal(parseTallyRecord({ full: 0, strokes: 0, extra: 5 }), null);

  // 2) 三方交叉核对全分支
  const audit = reconcileRecognitionAudit({
    counts: {
      10: 10, // 三方全一致 -> 不标黄
      12: 73, // C===V!==T：手写73与纸上4.526方一致，但正字数出72根
      14: 75, // T===V!==C：手写75，但正字和纸上方数均为73根(6.059方)
      16: 40, // C===T!==V：手写和正字均为40根，但纸上方数写成4.346(41根)
      18: 43, // 三方全不等：手写43、纸上方数5.808(44根)、正字42根
      20: 0,  // 纯正字未写手写根数且与纸上方数一致(23根=3.68方) -> 自动填23且不标黄
      22: 0,  // 纯正字未写手写根数(13根) -> 自动填13且不标黄
      24: 0,  // 纯正字(7根)未写手写根数，但纸上写方数2.025(应9根) -> 自动填7且标黄提醒方数不符
    },
    rawTallies: {
      '10': { marks: '正正', extra: 0 },
      '12': { marks: '正正正正正正正正正正正正正正2', extra: 0 }, // 72
      '14': { marks: '正正正正正正正正正正正正正正3', extra: 0 }, // 73
      '16': { marks: '正正正正正正正正', extra: 0 }, // 40
      '18': { marks: '正正正正正正正正2', extra: 0 }, // 42
      '20': { marks: '正正正正3', extra: 0 }, // 23
      '22': { marks: '正正3', extra: 0 }, // 13
      '24': { marks: '正2', extra: 0 }, // 7
    },
    rawHandwrittenVolumes: {
      '10': 0.45,
      '12': 4.526, // 73 * 0.062
      '14': 6.059, // 73 * 0.083
      '16': 4.346, // 41 * 0.106
      '18': 5.808, // 44 * 0.132
      '20': 3.68,  // 23 * 0.16
      '24': 2.025, // 9 * 0.225
    },
  });

  assert.equal(audit.validTallyCount, 8);
  assert.equal(audit.suspectDiameters[10], undefined, '三方完全一致不得标黄');
  assert.equal(audit.suspectDiameters[12], undefined, '手写根数与纸上方数闭环一致且无追加(extra=0)时不得因密集正字误差误标黄');
  assert.ok(audit.suspectDiameters[14].includes('14个正+3笔=73根') && audit.suspectDiameters[14].includes('与纸上方数一致'));
  assert.ok(audit.suspectDiameters[16].includes('手写与正字均为 40根') && audit.suspectDiameters[16].includes('应41根'));
  assert.ok(audit.suspectDiameters[18].includes('手写 43根') && audit.suspectDiameters[18].includes('应44根') && audit.suspectDiameters[18].includes('8个正+2笔=42根'));
  // 纯正字未写数字：自动填入根数且不标黄
  assert.equal(audit.resolvedCounts[20], 23);
  assert.equal(audit.suspectDiameters[20], undefined, '纯正字且与纸上方数一致不标黄');
  assert.equal(audit.resolvedCounts[22], 13);
  assert.equal(audit.suspectDiameters[22], undefined, '纯正字未写数字不标黄');
  // 纯正字但与纸上手写方数不符：自动填正字数并标黄提醒方数差
  assert.equal(audit.resolvedCounts[24], 7);
  assert.ok(audit.suspectDiameters[24].includes('按正字填入 1个正+2笔=7根') && audit.suspectDiameters[24].includes('应9根'));

  // 3) 写串径级/算错方数（如单据#5：10cm 写了 102 根，但方数按 8cm 算成 3.162）精准抓出；0.02方笔迹小噪点不误报
  const auditMismatchVol = reconcileRecognitionAudit({
    counts: { 10: 102, 14: 32 },
    rawTallies: {},
    rawHandwrittenVolumes: {
      '10': 3.162, // 102 * 0.031 = 3.162 (疑似按 8cm 算，10cm 应 4.59 方)
      '14': 2.676, // 32 * 0.083 = 2.656，仅差 0.02 方笔迹噪点，绝不误报
    },
  });
  assert.ok(
    auditMismatchVol.suspectDiameters[10]?.includes('疑似按8cm算的') &&
      auditMismatchVol.suspectDiameters[10]?.includes('4.59方')
  );
  assert.equal(auditMismatchVol.suspectDiameters[14], undefined, '0.02方笔迹小噪点不得误报');

  // 4) 阿里云通义千问 3.8 预设配置校验（防止回退到 403 的旧模型名）
  assert.equal(
    AI_PROVIDER_PRESETS.qwen.baseUrl,
    'https://dashscope.aliyuncs.com/compatible-mode/v1'
  );
  assert.equal(AI_PROVIDER_PRESETS.qwen.model, 'qwen3.8-max');
});

test('15. 双模型体检修复：纯正字漏检方数、一键建议值、核对优先级、10cm+裁切方数容差、旧设置迁移', () => {
  // 1) 纯正字行(17正+1笔=86根)纸上另写了不成整数倍的错方数 3.4：自动填86根并标黄（旧版会漏检）
  const a1 = reconcileRecognitionAudit({
    counts: {},
    rawTallies: { 8: { full: 17, strokes: 1, extra: 0 } },
    rawHandwrittenVolumes: { 8: 3.4 },
  });
  assert.equal(a1.resolvedCounts[8], 86);
  assert.ok(a1.suspectDiameters[8], '纯正字+明显错方数必须标黄');
  // 纯正字且未写方数：保持不标黄
  const a1b = reconcileRecognitionAudit({
    counts: {},
    rawTallies: { 8: { full: 17, strokes: 1, extra: 0 } },
    rawHandwrittenVolumes: {},
  });
  assert.equal(a1b.resolvedCounts[8], 86);
  assert.equal(a1b.suspectDiameters[8], undefined);

  // 2) 12cm 拍裁切方数 9.79(应 9.796=158根)：正字158与方数互相印证，手写48根被一键建议改为158，且优先级最高档
  const a2 = reconcileRecognitionAudit({
    counts: { 12: 48 },
    rawTallies: { 12: { full: 31, strokes: 3, extra: 0 } },
    rawHandwrittenVolumes: { 12: 9.79 },
  });
  assert.equal(a2.suspectSuggestions[12], 158);
  assert.ok(a2.suspectPriorities[12] >= 1200);
  assert.equal(a2.resolvedCounts[12], 48, '有手写数字时默认保留手写数字，仅标黄+建议');

  // 小径级(8cm)仍保持严格容差：3.162 少 1 根不会被宽松匹配成别的根数
  const a2b = reconcileRecognitionAudit({
    counts: { 8: 102 },
    rawTallies: {},
    rawHandwrittenVolumes: { 8: 3.17 },
  });
  assert.equal(a2b.suspectSuggestions[8], undefined);

  // 3) 优先级：正字与方数共同打脸手写 > 仅手写与追加记数差异
  const a3 = reconcileRecognitionAudit({
    counts: { 10: 9, 12: 48 },
    rawTallies: {
      10: { full: 1, strokes: 4, extra: 3 }, // 9 + 3 另加，测试 extra > 0 仍保留提醒
      12: { full: 31, strokes: 3, extra: 0 }, // 158根
    },
    rawHandwrittenVolumes: { 10: 0.405, 12: 9.796 },
  });
  assert.ok(a3.suspectPriorities[12] > a3.suspectPriorities[10]);
  assert.ok(a3.suspectDiameters[10]?.includes('追加记数'), '检测到 extra > 0 的「加X条」漏加必须保留标黄');
  assert.equal(a3.suspectSuggestions[10], undefined, '手写与方数一致时不提供误导性一键改数');

  // 4) 旧设置迁移与异常平台兜底（新装默认首选阿里云通义千问 3.8）
  const migrated = normalizeAppSettings({
    aiProvider: 'qwen',
    aiModel: 'qwen-vl-max-latest',
    aiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    aiApiKey: 'k',
  });
  assert.equal(migrated.aiModel, 'qwen3.8-max');
  assert.equal(migrated.aiApiKey, 'k');
  assert.equal(migrated.aiApiKeys?.qwen, 'k');
  const fallback = normalizeAppSettings({ aiProvider: 'unknown-x' });
  assert.equal(fallback.aiProvider, 'custom');
  const freshDefault = normalizeAppSettings(undefined);
  assert.equal(freshDefault.aiProvider, 'qwen');
  assert.equal(freshDefault.aiBaseUrl, AI_PROVIDER_PRESETS.qwen.baseUrl);
  assert.equal(freshDefault.aiModel, 'qwen3.8-max');
});

test('16. 多平台 Key 切换记忆/同步无损合并、纯小材单价归位与纸面总方数实时防漏行对账', () => {
  // 1) 多平台切换记忆 + 空串绝不覆盖 + custom 平台地址/模型独立记忆
  assert.equal(DEFAULT_SETTINGS.aiProvider, 'qwen');
  assert.equal(QWEN_MODEL_PRESETS.length, 3);
  assert.equal(QWEN_MODEL_PRESETS[1].model, 'qwen3.6-plus');
  assert.equal(
    normalizeAppSettings({ aiProvider: 'qwen', aiModel: 'qwen3.8-plus' }).aiModel,
    'qwen3.6-plus'
  );

  const s0 = normalizeAppSettings({
    aiProvider: 'deepseek',
    aiBaseUrl: AI_PROVIDER_PRESETS.deepseek.baseUrl,
    aiModel: AI_PROVIDER_PRESETS.deepseek.model,
    aiApiKey: 'sk-ds-111',
  });
  // 从 DeepSeek 切到未配 Key 的千问：不自动保存，DeepSeek Key 牢记在 aiApiKeys
  const toQwen = switchAiProviderSettings(s0, 'qwen');
  assert.equal(toQwen.canAutoSave, false);
  assert.equal(toQwen.next.aiApiKey, '');
  assert.equal(toQwen.next.aiApiKeys?.deepseek, 'sk-ds-111');

  // 填好千问 Key 后再切回 DeepSeek：自动带出 sk-ds-111 且允许立即自动保存
  const withQwenKey = snapshotProviderSettings({ ...toQwen.next, aiApiKey: 'sk-qw-222' });
  const backDs = switchAiProviderSettings(withQwenKey, 'deepseek');
  assert.equal(backDs.canAutoSave, true);
  assert.equal(backDs.next.aiApiKey, 'sk-ds-111');
  assert.equal(backDs.next.aiApiKeys?.qwen, 'sk-qw-222');

  // 误删空输入框时 snapshotProviderSettings 不得用空串抹掉已存 Key
  const cleared = snapshotProviderSettings({ ...backDs.next, aiApiKey: '   ' });
  assert.equal(cleared.aiApiKeys?.deepseek, 'sk-ds-111');

  // custom 平台切走再切回：必须恢复 custom 自己的 URL/Model，绝不把千问地址带进 custom
  const customReady = snapshotProviderSettings({
    ...withQwenKey,
    aiProvider: 'custom',
    aiBaseUrl: 'https://my-proxy.example.com/v1',
    aiModel: 'my-vision-model',
    aiApiKey: 'sk-custom-333',
  });
  const customToQwen = switchAiProviderSettings(customReady, 'qwen');
  assert.equal(customToQwen.canAutoSave, true);
  assert.equal(customToQwen.next.aiBaseUrl, AI_PROVIDER_PRESETS.qwen.baseUrl);
  const qwenBackCustom = switchAiProviderSettings(customToQwen.next, 'custom');
  assert.equal(qwenBackCustom.canAutoSave, true);
  assert.equal(qwenBackCustom.next.aiBaseUrl, 'https://my-proxy.example.com/v1');
  assert.equal(qwenBackCustom.next.aiModel, 'my-vision-model');
  assert.equal(qwenBackCustom.next.aiApiKey, 'sk-custom-333');

  // 2) 云端同步无损合并：即使本机 updatedAt 更大，云端另一平台的 Key 也不得被忽略；老云端单 Key 也不冲掉本机多平台 Key
  const sync1 = mergeAppSettingsForSync(
    { ...withQwenKey, aiProvider: 'qwen', aiApiKey: 'sk-qw-222', aiApiKeys: { qwen: 'sk-qw-222' } },
    { aiProvider: 'deepseek', aiApiKey: 'sk-ds-old' },
    2000,
    1000
  );
  assert.equal(sync1.changed, true);
  assert.equal(sync1.merged.aiProvider, 'qwen');
  assert.equal(sync1.merged.aiApiKeys?.qwen, 'sk-qw-222');
  assert.equal(sync1.merged.aiApiKeys?.deepseek, 'sk-ds-old');

  const sync2 = mergeAppSettingsForSync(
    { ...withQwenKey },
    { aiProvider: 'deepseek', aiApiKey: 'sk-ds-new' }, // 老版客户端未携带 aiApiKeys，且时间戳更新
    1000,
    3000
  );
  assert.equal(sync2.changed, true);
  assert.equal(sync2.merged.aiProvider, 'deepseek');
  assert.equal(sync2.merged.aiApiKey, 'sk-ds-new');
  assert.equal(sync2.merged.aiApiKeys?.deepseek, 'sk-ds-new');
  assert.equal(sync2.merged.aiApiKeys?.qwen, 'sk-qw-222', '旧版云端同步不得抹掉本机记住的千问 Key');

  // 3) 纯小材单（实测 P12）：仅 4~8cm，模型把唯一算式标成 tier23 或未标 tier 时必须归入 tier1 且不污染 tier2/tier3
  const p12Counts = { 4: 44, 6: 48, 8: 87 }; // 4.159 方
  const p12Prices = resolveRecognizedPrices(
    { tier2: 650, tier3: 650 },
    [{ tier: 'tier23', volume: 4.159, unitPrice: 650, amount: 2703 }],
    p12Counts
  );
  assert.equal(p12Prices.tier1, 650);
  assert.equal(p12Prices.tier2, undefined);
  assert.equal(p12Prices.tier3, undefined);

  // 未标 tier 的纯小材单也不得被 inferTierByVolume 错判为 tier23
  const p12Untagged = resolveRecognizedPrices(
    {},
    [{ volume: 4.159, unitPrice: 650, amount: 2703 }],
    p12Counts
  );
  assert.equal(p12Untagged.tier1, 650);
  assert.equal(p12Untagged.tier2, undefined);

  // 若 AI 漏掉全部中大材（纸上大单算式 32.9 方远大于识别出的 0.5 方小材），绝不把大材价 760 错归给小材 tier1
  const missedLargePrices = resolveRecognizedPrices(
    {},
    [{ tier: 'tier23', volume: 32.9, unitPrice: 760, amount: 25004 }],
    { 8: 16 }
  );
  assert.equal(missedLargePrices.tier1, undefined);
  assert.equal(missedLargePrices.tier2, 760);

  // 4) 纸面总方数实时对账防漏整行（实测 P02：千问漏 22cm 24 根，差 4.584 方，补齐后自动消退）
  const p02MissedCounts = { 4: 11, 6: 27, 8: 58, 10: 55, 12: 56, 14: 53, 16: 58, 18: 49, 20: 46, 24: 20, 26: 3 };
  const p02Formulas = [
    { tier: 'tier1', volume: 2.465, unitPrice: 680, amount: 1676 },
    { tier: 'tier23', volume: 40.192, unitPrice: 820, amount: 32957 },
  ];
  const p02Checks = resolvePaperVolumeChecks(p02Formulas, p02MissedCounts);
  assert.equal(p02Checks.length, 1);
  assert.equal(p02Checks[0].scope, '10plus');

  // 大单小材拆两笔写且 AI 只抄了其中一笔小材算式时，不得误报小材方数预警
  const splitSmallChecks = resolvePaperVolumeChecks(
    [
      { tier: 'tier1', volume: 0.536, unitPrice: 680, amount: 364 },
      { tier: 'tier23', volume: 40.192, unitPrice: 820, amount: 32957 },
    ],
    { ...p02MissedCounts, 22: 24 }
  );
  assert.equal(splitSmallChecks.length, 1);
  assert.equal(splitSmallChecks[0].scope, '10plus');

  const missedCalc = calculateOrder({
    items: createDefaultItems(p02MissedCounts),
    prices: { tier1: 680, tier2: 820, tier3: 820 },
    deductions: { handlingLabel: '归堆费', handlingMode: 'fixed', handlingValue: 510, rotLabel: '烂木头', rotMode: 'fixed', rotCount: 0, rotUnitPrice: 25, rotFixedAmount: 0 },
    roundDown: false,
    integerAmount: true,
  });
  const warnsBefore = evaluatePaperVolumeWarnings(p02Checks, missedCalc);
  assert.equal(warnsBefore.length, 1);
  assert.equal(warnsBefore[0].scope, '10plus');
  assert.ok(warnsBefore[0].message.includes('少了 4.584 方'));

  // 补齐 22cm 24 根后预警实时自动消失，且标准单小材单独算式绝不误报
  const fixedCalc = calculateOrder({
    items: createDefaultItems({ ...p02MissedCounts, 22: 24 }),
    prices: { tier1: 680, tier2: 820, tier3: 820 },
    deductions: { handlingLabel: '归堆费', handlingMode: 'fixed', handlingValue: 510, rotLabel: '烂木头', rotMode: 'fixed', rotCount: 0, rotUnitPrice: 25, rotFixedAmount: 0 },
    roundDown: false,
    integerAmount: true,
  });
  assert.equal(evaluatePaperVolumeWarnings(p02Checks, fixedCalc).length, 0);

  // 仅有一条 tier23 算式（无 tier1 算式）的标准单：纸上总账写的是 10cm+ 方数，对比不误报
  const only10PlusChecks = resolvePaperVolumeChecks(
    [{ tier: 'tier23', volume: 40.192, unitPrice: 820, amount: 32957 }],
    { ...p02MissedCounts, 22: 24 }
  );
  assert.equal(evaluatePaperVolumeWarnings(only10PlusChecks, fixedCalc).length, 0);

  // 乘积校验拦截脏算式（方数×单价明显不等于金额），避免误报
  const dirtyChecks = resolvePaperVolumeChecks(
    [{ tier: 'tier23', volume: 99.9, unitPrice: 750, amount: 11324 }],
    { ...p02MissedCounts, 22: 24 }
  );
  assert.equal(dirtyChecks.length, 0);
});

test('17. 极速紧凑 JSON：分段原子数组求和、10cm+ 累计总数数学总账消歧与紧凑算式数组兼容', () => {
  // 复现 11.23日 真实难单：8cm 两段独立小计 [14,16] 必须相加=30；
  // 12cm 模型输出 [99,158]（含邻行/上段数字），结合 v["12"]=9.796 与底部总账 32.955 自动消歧为 158，0 误差！
  const rawC = {
    '6': [2],
    '8': [14, 16],
    '10': [112],
    '12': [99, 158],
    '14': [99],
    '16': [49],
    '18': [15],
    '20': [9],
    '22': [4],
    '26': [2],
  };
  const rawV = {
    '8': 0.496,
    '10': 5.04,
    '12': 9.796,
    '14': 8.217,
    '16': 5.194,
    '18': 1.98,
    '20': 1.44,
    '22': 0.764,
    '26': 0.524,
  };
  const compactFormulas = [
    ['tier1', 0.5362, 680, 364],
    ['tier23', 32.955, 750, 24716],
  ];

  const resolved = resolveSegmentedCounts(rawC, rawV, compactFormulas);
  assert.equal(resolved[6], 2);
  assert.equal(resolved[8], 30, '小材独立两段 [14,16] 必须完整相加，不得因单段方数 0.496 误砍');
  assert.equal(resolved[12], 158, '10cm+ 累计总数 [99,158] 结合行方数与总账 32.955 必须精准消歧为 158');

  // 紧凑数组格式算式同样支持单价反算与总方数对账
  const prices = resolveRecognizedPrices({ tier1: 680, tier2: 750 }, compactFormulas, resolved);
  assert.equal(prices.tier1, 680);
  assert.equal(prices.tier2, 750);
  assert.equal(prices.tier3, 750);

  const checks = resolvePaperVolumeChecks(compactFormulas, resolved);
  assert.equal(checks.length, 1);
  assert.equal(checks[0].scope, '10plus');
  const calc = calculateOrder({
    items: createDefaultItems(resolved),
    prices: { tier1: 680, tier2: 750, tier3: 750 },
    deductions: { handlingLabel: '归堆费', handlingMode: 'fixed', handlingValue: 525, rotLabel: '烂木头', rotMode: 'fixed', rotCount: 0, rotUnitPrice: 25, rotFixedAmount: 0 },
    roundDown: false,
    integerAmount: true,
  });
  assert.equal(calc.volume10Plus, 32.955);
  assert.equal(evaluatePaperVolumeWarnings(checks, calc).length, 0);

  // 真正需要相加的 10cm+ 独立续行（例如 10cm=[50, 62] 合计 112，且总账恰好吻合 112 根），绝不误消歧
  const realSplit = resolveSegmentedCounts(
    { ...rawC, '10': [50, 62], '12': [158] },
    rawV,
    compactFormulas
  );
  assert.equal(realSplit[10], 112);

  // 旧版整数格式依然完全兼容
  const legacyInt = resolveSegmentedCounts({ '10': 105, '12': 80 });
  assert.equal(legacyInt[10], 105);
  assert.equal(legacyInt[12], 80);
});
