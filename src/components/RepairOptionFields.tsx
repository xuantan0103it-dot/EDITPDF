import React from 'react';
import type { RepairOptions } from '../types/pdfRepair';

interface RepairOptionFieldsProps {
  options: RepairOptions;
  onChange: (patch: Partial<RepairOptions>) => void;
}

export const RepairOptionFields: React.FC<RepairOptionFieldsProps> = ({ options, onChange }) => (
  <div className="space-y-4">
    {/* Option 1: Left/Right Black Borders */}
    <div className="space-y-2.5">
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          checked={options.removeLeftRightBorders}
          onChange={(e) => onChange({ removeLeftRightBorders: e.target.checked })}
          className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
        />
        <div>
          <div className="text-sm font-medium text-slate-800">
            Xóa vệt đen ở các mép trang
          </div>
          <div className="text-xs text-slate-500">
            Khử sọc, mảng đen sát mép · tự bảo vệ chữ và bảng
          </div>
        </div>
      </label>

      {options.removeLeftRightBorders && (
        <div className="pl-6 space-y-2.5 text-xs">
          <div className="space-y-1">
            <div className="flex justify-between text-slate-600">
              <span>Vùng quét mép mỗi bên</span>
              <span className="font-mono tabular-nums font-medium text-slate-900">
                {options.borderMarginPercent}%
              </span>
            </div>
            <input
              type="range"
              min={3}
              max={18}
              step={1}
              value={options.borderMarginPercent}
              onChange={(e) =>
                onChange({ borderMarginPercent: Number(e.target.value) })
              }
              className="w-full accent-blue-700"
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-slate-600">
              <span>Ngưỡng nhận diện đen</span>
              <span className="font-mono tabular-nums font-medium text-slate-900">
                {options.borderDarkThreshold}
              </span>
            </div>
            <input
              type="range"
              min={80}
              max={195}
              step={5}
              value={options.borderDarkThreshold}
              onChange={(e) =>
                onChange({ borderDarkThreshold: Number(e.target.value) })
              }
              className="w-full accent-blue-700"
            />
          </div>

          <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={options.cleanEdgeStreaks}
              onChange={(e) => onChange({ cleanEdgeStreaks: e.target.checked })}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span>Xóa vệt đen, mảng đen ở cả 4 mép và góc</span>
          </label>
          <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={options.cleanOuterSpecks}
              onChange={(e) => onChange({ cleanOuterSpecks: e.target.checked })}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span>Xóa đốm đen nhỏ ở mép ngoài</span>
          </label>
        </div>
      )}
    </div>

    <div className="border-t border-slate-100 pt-3 space-y-2.5">
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          checked={options.removeStampHorizontalLines}
          onChange={(e) =>
            onChange({ removeStampHorizontalLines: e.target.checked })
          }
          className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
        />
        <div>
          <div className="text-sm font-medium text-slate-800">
            Xóa đường kẻ ngang màu tím & qua mộc đỏ
          </div>
          <div className="text-xs text-slate-500">
            Khử vạch tím nét mỏng & nối nét dấu mộc
          </div>
        </div>
      </label>

      {options.removeStampHorizontalLines && (
        <div className="pl-6 space-y-2 text-xs">
          <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={options.fixPurpleHorizontalLines}
              onChange={(e) =>
                onChange({ fixPurpleHorizontalLines: e.target.checked })
              }
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span>Khử đường kẻ ngang nét mỏng màu tím</span>
          </label>
          <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={options.fixWhiteStampStreaks}
              onChange={(e) => onChange({ fixWhiteStampStreaks: e.target.checked })}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span>Khử đường kẻ trắng đứt nét qua mộc</span>
          </label>
          <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={options.fixDarkStampStreaks}
              onChange={(e) => onChange({ fixDarkStampStreaks: e.target.checked })}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span>Khử đường kẻ đen/xám ngang mộc</span>
          </label>
          <div className="space-y-1 pt-0.5">
            <div className="flex justify-between text-slate-600">
              <span>Độ nhạy phát hiện đường/mộc</span>
              <span className="font-mono tabular-nums font-medium text-slate-900">
                {options.stampSensitivity}/10
              </span>
            </div>
            <input
              type="range"
              min={2}
              max={10}
              step={1}
              value={options.stampSensitivity}
              onChange={(e) =>
                onChange({ stampSensitivity: Number(e.target.value) })
              }
              className="w-full accent-blue-700"
            />
          </div>
        </div>
      )}
    </div>

    <div className="border-t border-slate-100 pt-3">
      <label className="flex items-start gap-2.5 cursor-pointer">
        <input
          type="checkbox"
          checked={options.removeDocumentInkSpecks}
          onChange={(e) =>
            onChange({ removeDocumentInkSpecks: e.target.checked })
          }
          className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
        />
        <div>
          <div className="text-sm font-medium text-slate-800">
            Xóa đốm mực đen dư trên văn bản
          </div>
          <div className="text-xs text-slate-500">
            Khử chấm mực, bụi scan · giữ dấu tiếng Việt & dấu câu
          </div>
        </div>
      </label>
    </div>
  </div>
);
