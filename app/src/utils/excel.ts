import ExcelJS from 'exceljs';
import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import type { Customer, TimberOrder } from '../types';
import { calculateOrder } from './timber';
import { ExportFiles } from './nativeExport';

export const PUBLIC_EXPORT_FOLDER = 'Documents/永鸿木业/最新导出';
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

let templateBufferCache: ArrayBuffer | null = null;

async function loadTemplateBuffer(): Promise<ArrayBuffer> {
  if (templateBufferCache) return templateBufferCache;
  const res = await fetch('./template.xlsx');
  if (!res.ok) {
    throw new Error('内置 Excel 范本加载失败');
  }
  templateBufferCache = await res.arrayBuffer();
  return templateBufferCache;
}

/** 清理 Excel Sheet 名称中的非法字符，并保证 <= 31 字符且唯一 */
function makeUniqueSheetName(baseName: string, usedNames: Set<string>): string {
  const safe = baseName.replace(/[\\/*?:[\]]/g, '-').trim() || '检码单';
  let name = safe.slice(0, 31);
  let idx = 2;
  while (usedNames.has(name)) {
    const suffix = `(${idx})`;
    name = `${safe.slice(0, 31 - suffix.length)}${suffix}`;
    idx++;
  }
  usedNames.add(name);
  return name;
}

/** 清理文件名中的非法字符、URI 保留符(#/%)、控制字符并限制合理长度 */
function sanitizeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|#%\x00-\x1f\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/g, '');
  return cleaned || '永鸿木业';
}

/** 将模板工作表的全部单元格值、样式、合并单元格、列宽、行高精确复制到目标工作表 */
function cloneWorksheetFromTemplate(
  source: ExcelJS.Worksheet,
  target: ExcelJS.Worksheet
) {
  // 列宽
  source.columns.forEach((col, i) => {
    if (col && col.width) {
      target.getColumn(i + 1).width = col.width;
    }
  });

  // 行高与单元格样式/内容
  source.eachRow({ includeEmpty: true }, (srcRow, rowNumber) => {
    const dstRow = target.getRow(rowNumber);
    if (srcRow.height) dstRow.height = srcRow.height;
    srcRow.eachCell({ includeEmpty: true }, (srcCell, colNumber) => {
      const dstCell = dstRow.getCell(colNumber);
      dstCell.value = srcCell.value;
      if (srcCell.style) {
        dstCell.style = JSON.parse(JSON.stringify(srcCell.style));
      }
    });
  });

  // 合并单元格（使用 mergeCellsWithoutStyle 完整保留已克隆的单元格边框与样式）
  const merges = (source.model as unknown as { merges?: string[] }).merges || [];
  for (const range of merges) {
    try {
      target.mergeCellsWithoutStyle(range);
    } catch {
      // 忽略已合并冲突
    }
  }

  // 页面打印设置
  if (source.pageSetup) {
    target.pageSetup = JSON.parse(JSON.stringify(source.pageSetup));
  }
}

/** 独立克隆样式后再设置数字格式，彻底杜绝 ExcelJS 模板单元格共享 style 引用导致方数/材积被金额列污染成整数 */
function setCellNumFmt(cell: ExcelJS.Cell, fmt: string) {
  const cloned = cell.style ? JSON.parse(JSON.stringify(cell.style)) : {};
  cloned.numFmt = fmt;
  cell.style = cloned;
}

/** 将单笔 TimberOrder 写入已套用范本的工作表（同时写入公式 + 缓存结果，确保微信预览不显示 0） */
function fillOrderIntoWorksheet(ws: ExcelJS.Worksheet, order: TimberOrder) {
  const calc = calculateOrder(order);

  // Row 1-2: 公司抬头（采用原表紧凑行高 20+20=40 磅，并显式保留完整宋体字符集与衬线家族，防止在部分表格软件回退成粗黑体）
  ws.getRow(1).height = 20;
  ws.getRow(2).height = 20;
  const titleCell = ws.getCell('A1');
  titleCell.value = order.companyName || '永鸿木业有限公司';
  titleCell.font = {
    name: '宋体',
    size: 26,
    bold: true,
    family: 1,
    charset: 134,
    color: { theme: 1 },
  };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };

  // Row 3: 杉原木检码单 | 顾客 | C3姓名 | 电话 | E3手机号 | 时间 | G3日期 (纯文本 yyyy/m/d，全平台统一不翻中文长日期)
  ws.getCell('A3').value = '杉原木检码单';
  ws.getCell('B3').value = '顾客';
  ws.getCell('C3').value = order.customerName;
  ws.getCell('D3').value = '电话';
  ws.getCell('E3').value = order.customerPhone || '';
  ws.getCell('F3').value = '时间';

  const [y, m, d] = order.date.split('-').map(Number);
  ws.getCell('G3').value = y && m && d ? `${y}/${m}/${d}` : order.date;
  setCellNumFmt(ws.getCell('G3'), '@');

  // Row 5~19: 15 个径级 (4cm ~ 32cm) —— 材积和方数一律使用 General 完整保留所有小数位，不截断不限制
  order.items.forEach((item, idx) => {
    const rowNum = 5 + idx;
    ws.getCell(`A${rowNum}`).value = item.diameter;
    ws.getCell(`B${rowNum}`).value = item.unitVolume;
    setCellNumFmt(ws.getCell(`B${rowNum}`), 'General');
    ws.getCell(`C${rowNum}`).value = item.count || 0;
    setCellNumFmt(ws.getCell(`C${rowNum}`), '0');
    ws.getCell(`D${rowNum}`).value = {
      formula: `B${rowNum}*C${rowNum}`,
      result: calc.rowVolumes[idx],
    };
    setCellNumFmt(ws.getCell(`D${rowNum}`), 'General');
  });

  const digits = order.integerAmount ? 0 : 2;
  // 纯数字无逗号，与用户标准表完全一致
  const moneyFmt = order.integerAmount ? '0' : '0.00';

  // 三档方数和、单价、总值（与 App 远离零四舍五入精度 100% 一致）
  // 4-8cm (Row 5-7)
  ws.getCell('E5').value = { formula: 'D5+D6+D7', result: calc.tier1Volume };
  setCellNumFmt(ws.getCell('E5'), 'General');
  ws.getCell('F5').value = order.prices.tier1;
  setCellNumFmt(ws.getCell('F5'), 'General');
  ws.getCell('G5').value = { formula: `ROUND(E5*F5,${digits})`, result: calc.tier1Amount };
  setCellNumFmt(ws.getCell('G5'), moneyFmt);

  // 10-12cm (Row 8-9)
  ws.getCell('E8').value = { formula: 'D8+D9', result: calc.tier2Volume };
  setCellNumFmt(ws.getCell('E8'), 'General');
  ws.getCell('F8').value = order.prices.tier2;
  setCellNumFmt(ws.getCell('F8'), 'General');
  ws.getCell('G8').value = { formula: `ROUND(E8*F8,${digits})`, result: calc.tier2Amount };
  setCellNumFmt(ws.getCell('G8'), moneyFmt);

  // 14-32cm (Row 10-19)
  ws.getCell('E10').value = {
    formula: 'D10+D11+D12+D13+D14+D15+D16+D17+D18+D19',
    result: calc.tier3Volume,
  };
  setCellNumFmt(ws.getCell('E10'), 'General');
  ws.getCell('F10').value = order.prices.tier3;
  setCellNumFmt(ws.getCell('F10'), 'General');
  ws.getCell('G10').value = { formula: `ROUND(E10*F10,${digits})`, result: calc.tier3Amount };
  setCellNumFmt(ws.getCell('G10'), moneyFmt);

  // Row 20: 总方数、10cm以上方数（全部保留完整小数位，不限制）、木材总值
  ws.getCell('D20').value = { formula: 'E8+E5+E10', result: calc.totalVolume };
  setCellNumFmt(ws.getCell('D20'), 'General');
  ws.getCell('E20').value = { formula: 'E8+E10', result: calc.volume10Plus };
  setCellNumFmt(ws.getCell('E20'), 'General');
  ws.getCell('G20').value = { formula: `ROUND(G5+G8+G10,${digits})`, result: calc.woodTotalAmount };
  setCellNumFmt(ws.getCell('G20'), moneyFmt);

  // Row 21: 归堆费 / 自定义扣费1（按方时 E21 写“每方”、F21 填单价；固定金额时 E21/F21 留空，只在 G21 填扣款额）
  const ded = order.deductions;
  const handlingNeg = -Math.abs(Number(ded.handlingValue) || 0);
  ws.getCell('D21').value = ded.handlingLabel || '归堆费';
  if (ded.handlingMode === 'per_cubic') {
    ws.getCell('E21').value = '每方';
    ws.getCell('F21').value = handlingNeg;
    setCellNumFmt(ws.getCell('F21'), 'General');
    ws.getCell('G21').value = { formula: `ROUND(D20*F21,${digits})`, result: calc.handlingAmount };
  } else {
    ws.getCell('E21').value = null;
    ws.getCell('F21').value = null;
    ws.getCell('G21').value = calc.handlingAmount;
  }
  setCellNumFmt(ws.getCell('G21'), moneyFmt);

  // Row 22: 总根数、烂木头 / 自定义扣费2（按根时填根数与单价；固定金额时 E22/F22 留空，只在 G22 填扣款额）
  ws.getCell('C22').value = {
    formula: 'C5+C6+C7+C8+C9+C10+C11+C12+C13+C14+C15+C16+C17+C18+C19',
    result: calc.totalCount,
  };
  setCellNumFmt(ws.getCell('C22'), '0');
  ws.getCell('D22').value = ded.rotLabel || '烂木头';
  if (ded.rotMode === 'per_piece') {
    const rotUnit = Math.abs(Number(ded.rotUnitPrice) || 0);
    ws.getCell('E22').value = Math.abs(Number(ded.rotCount) || 0);
    setCellNumFmt(ws.getCell('E22'), '0');
    ws.getCell('F22').value = rotUnit;
    setCellNumFmt(ws.getCell('F22'), 'General');
    ws.getCell('G22').value = { formula: `ROUND(-E22*F22,${digits})`, result: calc.rotAmount };
  } else {
    ws.getCell('E22').value = null;
    ws.getCell('F22').value = null;
    ws.getCell('G22').value = calc.rotAmount;
  }
  setCellNumFmt(ws.getCell('G22'), moneyFmt);

  // Row 23: 14百分比 & 最终总值（表外不再多出第 24 行）
  ws.getCell('D23').value = '14百分比';
  ws.getCell('E23').value = {
    formula: 'IF(E20=0,0,E10/E20)',
    result: calc.ratio14Plus,
  };
  setCellNumFmt(ws.getCell('E23'), '0.00%');

  ws.getCell('G23').value =
    !order.integerAmount && order.roundDown
      ? { formula: 'INT(ROUND(G20+G21+G22,2))', result: calc.finalAmount }
      : { formula: `ROUND(G20+G21+G22,${digits})`, result: calc.finalAmount };
  setCellNumFmt(ws.getCell('G23'), moneyFmt);
}

/** 生成单个客户的独立 Excel（该客户每笔单据占一个按日期命名的 Sheet） */
export async function buildCustomerExcelBuffer(
  orders: TimberOrder[]
): Promise<ArrayBuffer> {
  if (orders.length === 0) {
    throw new Error('没有可导出的检码单');
  }
  const tplBuf = await loadTemplateBuffer();
  const sorted = [...orders].sort((a, b) => a.date.localeCompare(b.date));

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(tplBuf);
  const templateSheet = wb.worksheets[0];

  const usedNames = new Set<string>();

  // 第一张单直接复用模板 Sheet（样式 100% 原始保真）
  if (sorted.length === 1) {
    templateSheet.name = makeUniqueSheetName(sorted[0].date, usedNames);
    fillOrderIntoWorksheet(templateSheet, sorted[0]);
  } else {
    // 多张单时，先复制出 N-1 张模板 Sheet，再依次填值
    const targetSheets: ExcelJS.Worksheet[] = [templateSheet];
    const firstName = makeUniqueSheetName(sorted[0].date, usedNames);
    for (let i = 1; i < sorted.length; i++) {
      const sheetName = makeUniqueSheetName(sorted[i].date, usedNames);
      const newSheet = wb.addWorksheet(sheetName);
      cloneWorksheetFromTemplate(templateSheet, newSheet);
      targetSheets.push(newSheet);
    }
    templateSheet.name = firstName;
    sorted.forEach((ord, idx) => {
      fillOrderIntoWorksheet(targetSheets[idx], ord);
    });
  }

  return wb.xlsx.writeBuffer();
}

export interface CustomerExportGroupInput {
  key: string;
  customerName: string;
  orders: TimberOrder[];
}

export interface PreparedCustomerExcel {
  key: string;
  customerName: string;
  filename: string;
  orderIds: string[];
  orderCount: number;
  totalAmount: number;
  savedPath: string;
  cacheUri?: string;
  shared: boolean;
}

export interface MultiCustomerExportResult {
  items: PreparedCustomerExcel[];
  canceledSingle?: boolean;
  /** 是否已真实写入公共目录 Documents/永鸿木业/最新导出 供微信一次多选 */
  savedToPublicFolder: boolean;
  publicFolderLabel: string;
}

/** 统一构造简洁的客户表格文件名：永鸿木业——客户名.xlsx */
export function buildCustomerExcelFilename(customerName: string, dupIndex = 1): string {
  const safe = sanitizeFileName(customerName || '未命名客户');
  return dupIndex <= 1 ? `永鸿木业——${safe}.xlsx` : `永鸿木业——${safe}(${dupIndex}).xlsx`;
}

function makeBatchTag(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const uniq = Math.random().toString(36).slice(2, 6);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}/${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}_${uniq}`;
}

function isShareCancelError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /cancel/i.test(msg);
}

/**
 * 批量导出客户独立 Excel（供「凑单报账」与「按客户汇总多选导出」共用）：
 * - 直接按调用方已确定的客户分组出表，绝不拍平重分导致同客户被拆成两张表；
 * - 先在内存中全量生成所有 Excel 无错后再写盘，避免中途报错把公共目录旧文件删空；
 * - 多户安卓端：通过原生 MediaStore 原子清空并写入唯一公共目录 Documents/永鸿木业/最新导出，
 *   按月历史归档改存应用私有目录，彻底杜绝微信「手机文件」出现双份重名表格。
 */
export async function prepareMultiCustomerExcels(
  groups: CustomerExportGroupInput[]
): Promise<MultiCustomerExportResult> {
  const validGroups = groups.filter((g) => g.orders.length > 0);
  if (validGroups.length === 0) {
    throw new Error('没有可导出的检码单');
  }

  // 1. 先在内存中全量生成所有客户 Excel，确保全部无错后再碰手机目录
  const usedFileNames = new Set<string>();
  const built: Array<{
    key: string;
    customerName: string;
    filename: string;
    orderIds: string[];
    orderCount: number;
    totalAmount: number;
    blob: Blob;
    base64: string;
  }> = [];

  for (const grp of validGroups) {
    const cusName = grp.customerName || grp.orders[0]?.customerName || '未命名客户';
    let dup = 1;
    let filename = buildCustomerExcelFilename(cusName, dup);
    while (usedFileNames.has(filename)) {
      dup += 1;
      filename = buildCustomerExcelFilename(cusName, dup);
    }
    usedFileNames.add(filename);

    const buf = await buildCustomerExcelBuffer(grp.orders);
    const blob = new Blob([buf], { type: XLSX_MIME });
    const base64 = arrayBufferToBase64(buf);
    const totalAmount = grp.orders.reduce((s, o) => s + calculateOrder(o).finalAmount, 0);

    built.push({
      key: grp.key,
      customerName: cusName,
      filename,
      orderIds: grp.orders.map((o) => o.id),
      orderCount: grp.orders.length,
      totalAmount,
      blob,
      base64,
    });
  }

  const batchTag = makeBatchTag();

  // 2. 只有 1 户：一步直接保存私有归档 + Cache 并立刻拉起微信分享（不写最新导出、不弹多户清单）
  if (built.length === 1) {
    const single = built[0];
    const res = await saveAndShareBlob(single.blob, single.filename, single.filename, batchTag);
    return {
      items: [
        {
          key: single.key,
          customerName: single.customerName,
          filename: single.filename,
          orderIds: single.orderIds,
          orderCount: single.orderCount,
          totalAmount: single.totalAmount,
          savedPath: res.savedPath,
          cacheUri: res.cacheUri,
          shared: res.shared,
        },
      ],
      canceledSingle: Boolean(res.canceled),
      savedToPublicFolder: false,
      publicFolderLabel: PUBLIC_EXPORT_FOLDER,
    };
  }

  // 3. 多户（>= 2 户）：安卓端优先原子写入公共目录 Documents/永鸿木业/最新导出 并刷新媒体库
  let savedToPublicFolder = false;
  let publicFolderLabel = PUBLIC_EXPORT_FOLDER;
  if (Capacitor.isNativePlatform()) {
    try {
      const pubRes = await ExportFiles.saveBatchToPublicFolder({
        subDir: PUBLIC_EXPORT_FOLDER,
        files: built.map((b) => ({
          filename: b.filename,
          base64: b.base64,
          mimeType: XLSX_MIME,
        })),
      });
      savedToPublicFolder = Boolean(pubRes?.savedToPublicFolder);
      if (pubRes?.displayPath) {
        publicFolderLabel = pubRes.displayPath;
      }
    } catch {
      savedToPublicFolder = false;
    }
  }

  // 为每户写应用私有历史备份与 Cache 副本（供弹窗内每户「发给微信」按钮使用，不写公共目录防微信双份重名）
  const results: PreparedCustomerExcel[] = [];
  for (const item of built) {
    const saved = await saveBlobWithoutShare(item.blob, item.filename, batchTag);
    results.push({
      key: item.key,
      customerName: item.customerName,
      filename: item.filename,
      orderIds: item.orderIds,
      orderCount: item.orderCount,
      totalAmount: item.totalAmount,
      savedPath: savedToPublicFolder
        ? `${publicFolderLabel}/${item.filename}`
        : saved.savedPath,
      cacheUri: saved.cacheUri,
      shared: false,
    });
  }

  return {
    items: results,
    savedToPublicFolder,
    publicFolderLabel,
  };
}

/** 月底凑单发会计：按客户各自生成独立 Excel（文件名统一为「永鸿木业——客户名.xlsx」，无汇总表、无压缩包） */
export async function prepareAccountingCustomerExcels(
  orders: TimberOrder[]
): Promise<MultiCustomerExportResult> {
  if (orders.length === 0) {
    throw new Error('没有可导出的检码单');
  }

  const byCustomer = new Map<string, CustomerExportGroupInput>();
  for (const ord of orders) {
    const key = ord.customerId
      ? `id__${ord.customerId}`
      : `${ord.customerName}__${ord.customerPhone || ''}`;
    let grp = byCustomer.get(key);
    if (!grp) {
      grp = {
        key,
        customerName: ord.customerName || '未命名客户',
        orders: [],
      };
      byCustomer.set(key, grp);
    }
    grp.orders.push(ord);
  }

  return prepareMultiCustomerExcels(Array.from(byCustomer.values()));
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * 保存私有历史归档与 Cache 分享副本（不写公共 Documents 目录，避免微信「手机文件」列表出现双份同名表格）
 */
export async function saveBlobWithoutShare(
  blob: Blob,
  filename: string,
  batchTag: string = makeBatchTag()
): Promise<{ savedPath: string; cacheUri?: string }> {
  if (!Capacitor.isNativePlatform()) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return { savedPath: filename };
  }

  const buf = await blob.arrayBuffer();
  const base64 = arrayBufferToBase64(buf);

  await Filesystem.writeFile({
    path: `exports/${batchTag}/${filename}`,
    data: base64,
    directory: Directory.Data,
    recursive: true,
  });
  const savedPath = `应用本地目录/exports/${batchTag}/${filename}`;

  const cacheResult = await Filesystem.writeFile({
    path: `share/${batchTag}/${filename}`,
    data: base64,
    directory: Directory.Cache,
    recursive: true,
  });

  return { savedPath, cacheUri: cacheResult.uri };
}

/** 分享已缓存的本地文件（捕获取消分享不弹报错、不误标已发送） */
export async function shareCachedExcelFile(
  cacheUri: string,
  filename: string
): Promise<{ shared: boolean; canceled: boolean }> {
  try {
    await Share.share({
      title: filename,
      files: [cacheUri],
      dialogTitle: '发送表格给微信或保存到其他应用',
    });
    return { shared: true, canceled: false };
  } catch (err) {
    if (isShareCancelError(err)) {
      return { shared: false, canceled: true };
    }
    throw err;
  }
}

/**
 * 统一保存并分享文件：
 * - 安卓端：先归档保存到 Documents/永鸿木业/YYYY-MM/DD_HHMMSS/，再写 Cache 副本调起系统分享
 * - 浏览器端：直接触发下载
 */
export async function saveAndShareBlob(
  blob: Blob,
  filename: string,
  shareTitle?: string,
  batchTag: string = makeBatchTag()
): Promise<{ savedPath: string; cacheUri?: string; shared: boolean; canceled?: boolean }> {
  const saved = await saveBlobWithoutShare(blob, filename, batchTag);
  if (!Capacitor.isNativePlatform() || !saved.cacheUri) {
    return { savedPath: saved.savedPath, shared: false };
  }

  const shareRes = await shareCachedExcelFile(saved.cacheUri, shareTitle || filename);
  return {
    savedPath: saved.savedPath,
    cacheUri: saved.cacheUri,
    shared: shareRes.shared,
    canceled: shareRes.canceled,
  };
}

/** 快捷导出单客户（1张或多张单）并分享，文件名统一为「永鸿木业——客户名.xlsx」 */
export async function exportCustomerOrders(
  customer: Pick<Customer, 'name'>,
  orders: TimberOrder[]
) {
  const buf = await buildCustomerExcelBuffer(orders);
  const blob = new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const filename = buildCustomerExcelFilename(customer.name);
  return saveAndShareBlob(blob, filename, filename);
}
