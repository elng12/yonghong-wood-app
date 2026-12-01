import React from 'react';
import { ArrowLeft, Share2, X } from 'lucide-react';
import type { CalculatedOrder, TimberOrder } from '../types';
import { formatVolume, roundTo } from '../utils/timber';

interface Props {
  open: boolean;
  order: TimberOrder;
  calc: CalculatedOrder;
  exporting: boolean;
  onClose: () => void;
  onConfirmExport: () => Promise<void>;
}

function formatSlashDate(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (y && m && d) return `${y}/${m}/${d}`;
  return dateStr;
}

export const TablePreviewModal: React.FC<Props> = ({
  open,
  order,
  calc,
  exporting,
  onClose,
  onConfirmExport,
}) => {
  if (!open) return null;

  const isInt = Boolean(order.integerAmount);
  // 纯数字无逗号，与导出 Excel 完全一致
  const fmtAmt = (n: number) => (isInt ? String(Math.round(n)) : n.toFixed(2));
  const ded = order.deductions;
  const handlingNeg = -Math.abs(Number(ded.handlingValue) || 0);
  const rotUnit = Math.abs(Number(ded.rotUnitPrice) || 0);

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex flex-col">
      {/* 顶栏 */}
      <div className="bg-emerald-700 text-white px-3 py-3 flex items-center justify-between shrink-0">
        <div className="font-bold text-base">表格生成预览（与导出 Excel 一致）</div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-full hover:bg-emerald-800"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* 1:1 仿 Excel 范本表格主体 */}
      <div className="flex-1 overflow-auto bg-slate-200 p-1.5">
        <div className="bg-white shadow-md rounded-lg p-2 max-w-xl mx-auto">
          <table className="w-full border-collapse text-[11px] sm:text-xs text-slate-900 table-fixed">
            <colgroup>
              <col style={{ width: '15%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '12%' }} />
              <col style={{ width: '13%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '11%' }} />
              <col style={{ width: '19%' }} />
            </colgroup>
            <tbody>
              {/* Row 1-2: 公司抬头 */}
              <tr>
                <td
                  colSpan={7}
                  className="border border-slate-800 py-1.5 text-center font-serif font-extrabold text-base sm:text-lg tracking-widest bg-white"
                >
                  {order.companyName || '永鸿木业有限公司'}
                </td>
              </tr>

              {/* Row 3: 7 列完全对齐用户最新标准表 */}
              <tr className="text-center">
                <td className="border border-slate-800 py-1 font-bold bg-slate-50 px-0.5 text-[10px]">
                  杉原木检码单
                </td>
                <td className="border border-slate-800 py-1 font-bold bg-slate-50">
                  顾客
                </td>
                <td className="border border-slate-800 py-1 font-bold truncate px-0.5">
                  {order.customerName || '未填'}
                </td>
                <td className="border border-slate-800 py-1 font-bold bg-slate-50">
                  电话
                </td>
                <td className="border border-slate-800 py-1 font-semibold text-[9.5px] leading-tight break-all px-0.5">
                  {order.customerPhone || ''}
                </td>
                <td className="border border-slate-800 py-1 font-bold bg-slate-50">
                  时间
                </td>
                <td className="border border-slate-800 py-1 font-semibold text-[9.5px] sm:text-[11px] whitespace-nowrap px-0.5">
                  {formatSlashDate(order.date)}
                </td>
              </tr>

              {/* Row 4: 表头 */}
              <tr className="bg-slate-100 font-bold text-center">
                <td className="border border-slate-800 py-1 w-[16%]">检尺径</td>
                <td className="border border-slate-800 py-1 w-[12%]">材积</td>
                <td className="border border-slate-800 py-1 w-[12%]">数量</td>
                <td className="border border-slate-800 py-1 w-[13%]">方数</td>
                <td className="border border-slate-800 py-1 w-[18%]">方数和</td>
                <td className="border border-slate-800 py-1 w-[11%]">价格</td>
                <td className="border border-slate-800 py-1 w-[18%]">总值</td>
              </tr>

              {/* Row 5-19: 15个径级 (4~32cm) */}
              {order.items.map((item, idx) => {
                const vol = calc.rowVolumes[idx];
                return (
                  <tr
                    key={item.diameter}
                    className={`text-center ${item.count > 0 ? 'bg-emerald-50/30' : ''}`}
                  >
                    <td className="border border-slate-800 py-[2.5px] font-semibold">
                      {item.diameter}
                    </td>
                    <td className="border border-slate-800 py-[2.5px] text-slate-600">
                      {item.unitVolume}
                    </td>
                    <td className="border border-slate-800 py-[2.5px] font-bold">
                      {item.count || 0}
                    </td>
                    <td className="border border-slate-800 py-[2.5px]">
                      {vol > 0 ? formatVolume(vol) : 0}
                    </td>

                    {/* 4-8cm 合并 3 行 */}
                    {idx === 0 && (
                      <>
                        <td
                          rowSpan={3}
                          className="border border-slate-800 py-1 font-bold bg-white"
                        >
                          {formatVolume(calc.tier1Volume)}
                        </td>
                        <td
                          rowSpan={3}
                          className="border border-slate-800 py-1 font-semibold bg-white"
                        >
                          {order.prices.tier1}
                        </td>
                        <td
                          rowSpan={3}
                          className="border border-slate-800 py-1 font-bold bg-white"
                        >
                          {fmtAmt(calc.tier1Amount)}
                        </td>
                      </>
                    )}

                    {/* 10-12cm 合并 2 行 */}
                    {idx === 3 && (
                      <>
                        <td
                          rowSpan={2}
                          className="border border-slate-800 py-1 font-bold bg-white"
                        >
                          {formatVolume(calc.tier2Volume)}
                        </td>
                        <td
                          rowSpan={2}
                          className="border border-slate-800 py-1 font-semibold bg-white"
                        >
                          {order.prices.tier2}
                        </td>
                        <td
                          rowSpan={2}
                          className="border border-slate-800 py-1 font-bold bg-white"
                        >
                          {fmtAmt(calc.tier2Amount)}
                        </td>
                      </>
                    )}

                    {/* 14-32cm 合并 10 行 */}
                    {idx === 5 && (
                      <>
                        <td
                          rowSpan={10}
                          className="border border-slate-800 py-1 font-bold bg-white"
                        >
                          {formatVolume(calc.tier3Volume)}
                        </td>
                        <td
                          rowSpan={10}
                          className="border border-slate-800 py-1 font-semibold bg-white"
                        >
                          {order.prices.tier3}
                        </td>
                        <td
                          rowSpan={10}
                          className="border border-slate-800 py-1 font-bold bg-white"
                        >
                          {fmtAmt(calc.tier3Amount)}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}

              {/* Row 20: 总方数 | 10cm以上方数 | 木材总值 */}
              <tr className="text-center font-bold bg-slate-50">
                <td className="border border-slate-800 py-1" colSpan={2}></td>
                <td className="border border-slate-800 py-1">总方数</td>
                <td className="border border-slate-800 py-1">
                  {formatVolume(calc.totalVolume)}
                </td>
                <td className="border border-slate-800 py-1">
                  {formatVolume(calc.volume10Plus)}
                </td>
                <td className="border border-slate-800 py-1"></td>
                <td className="border border-slate-800 py-1">
                  {fmtAmt(calc.woodTotalAmount)}
                </td>
              </tr>

              {/* Row 21: 总根数标签 | 归堆费 */}
              <tr className="text-center">
                <td className="border border-slate-800 py-1" colSpan={2}></td>
                <td className="border border-slate-800 py-1 font-bold bg-slate-50">
                  总根数
                </td>
                <td className="border border-slate-800 py-1 font-semibold">
                  {ded.handlingLabel || '归堆费'}
                </td>
                <td className="border border-slate-800 py-1">
                  {ded.handlingMode === 'per_cubic' ? '每方' : ''}
                </td>
                <td className="border border-slate-800 py-1">
                  {ded.handlingMode === 'per_cubic' ? handlingNeg : ''}
                </td>
                <td className="border border-slate-800 py-1 font-bold text-rose-600">
                  {fmtAmt(calc.handlingAmount)}
                </td>
              </tr>

              {/* Row 22: 总根数值 | 烂木头 */}
              <tr className="text-center">
                <td className="border border-slate-800 py-1" colSpan={2}></td>
                <td className="border border-slate-800 py-1 font-extrabold text-emerald-800">
                  {calc.totalCount}
                </td>
                <td className="border border-slate-800 py-1 font-semibold">
                  {ded.rotLabel || '烂木头'}
                </td>
                <td className="border border-slate-800 py-1">
                  {ded.rotMode === 'per_piece' ? ded.rotCount || 0 : ''}
                </td>
                <td className="border border-slate-800 py-1">
                  {ded.rotMode === 'per_piece' ? rotUnit : ''}
                </td>
                <td className="border border-slate-800 py-1 font-bold text-rose-600">
                  {fmtAmt(calc.rotAmount)}
                </td>
              </tr>

              {/* Row 23: 14百分比 | 最终实付总值 */}
              <tr className="text-center font-bold bg-amber-50/70">
                <td className="border border-slate-800 py-1.5" colSpan={3}></td>
                <td className="border border-slate-800 py-1.5 text-slate-700">14百分比</td>
                <td className="border border-slate-800 py-1.5 font-extrabold text-blue-800">
                  {roundTo(calc.ratio14Plus * 100, 2).toFixed(2)}%
                </td>
                <td className="border border-slate-800 py-1.5"></td>
                <td className="border border-slate-800 py-1.5 font-extrabold text-emerald-800 text-sm">
                  {fmtAmt(calc.finalAmount)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* 底部确认按钮 */}
      <div className="bg-white border-t border-slate-200 px-3 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] grid grid-cols-2 gap-3 shrink-0">
        <button
          type="button"
          onClick={onClose}
          className="py-3 bg-slate-100 active:bg-slate-200 text-slate-800 font-bold rounded-xl text-sm flex items-center justify-center gap-1.5"
        >
          <ArrowLeft className="w-4 h-4" />
          返回修改
        </button>
        <button
          type="button"
          disabled={exporting}
          onClick={onConfirmExport}
          className="py-3 bg-emerald-600 active:bg-emerald-700 text-white font-bold rounded-xl text-sm flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50"
        >
          <Share2 className="w-4 h-4" />
          {exporting ? '正在生成...' : '确认保存并导出Excel'}
        </button>
      </div>
    </div>
  );
};
