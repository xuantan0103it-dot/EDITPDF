import React from 'react';
import { CheckCircle2, FileCheck2, X } from 'lucide-react';
import type { PdfStructureInfo } from '../types/pdfRepair';

interface StructureAuditModalProps {
  open: boolean;
  onClose: () => void;
  original: PdfStructureInfo;
  repaired: PdfStructureInfo | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const StructureAuditModal: React.FC<StructureAuditModalProps> = ({
  open,
  onClose,
  original,
  repaired,
}) => {
  if (!open) return null;

  const target = repaired || original;
  const rows = [
    {
      label: 'Phiên bản PDF Header',
      origVal: `PDF ${original.pdfVersion}`,
      newVal: repaired ? `PDF ${repaired.pdfVersion}` : 'Chờ xuất file',
      preserved: repaired ? original.pdfVersion === repaired.pdfVersion : true,
    },
    {
      label: 'Chuẩn lưu trữ (PDF/A)',
      origVal: original.pdfAConformance || (original.isPdfA ? 'PDF/A' : 'PDF tiêu chuẩn'),
      newVal: repaired
        ? repaired.pdfAConformance || (repaired.isPdfA ? 'PDF/A' : 'PDF tiêu chuẩn')
        : 'Chờ xuất file',
      preserved: repaired ? original.pdfAConformance === repaired.pdfAConformance : true,
    },
    {
      label: 'XMP Metadata (/Metadata)',
      origVal: original.hasXmpMetadata ? 'Có luồng XMP' : 'Không có',
      newVal: repaired ? (repaired.hasXmpMetadata ? 'Giữ nguyên XMP' : 'Không có') : 'Chờ xuất file',
      preserved: repaired ? original.hasXmpMetadata === repaired.hasXmpMetadata : true,
    },
    {
      label: 'OutputIntents / Hồ sơ màu',
      origVal: original.hasOutputIntents
        ? original.outputIntentCondition || 'Có OutputIntents'
        : 'Không có',
      newVal: repaired
        ? repaired.hasOutputIntents
          ? repaired.outputIntentCondition || 'Giữ nguyên OutputIntents'
          : 'Không có'
        : 'Chờ xuất file',
      preserved: repaired ? original.hasOutputIntents === repaired.hasOutputIntents : true,
    },
    {
      label: 'Lớp văn bản OCR',
      origVal:
        original.ocrPageCount > 0
          ? `Có OCR (${original.ocrPageCount}/${original.pageCount} trang · ${original.totalOcrChars.toLocaleString('vi-VN')} ký tự)`
          : 'Không phát hiện văn bản OCR',
      newVal: repaired
        ? repaired.ocrPageCount > 0
          ? `Bảo toàn (${repaired.ocrPageCount}/${repaired.pageCount} trang · ${repaired.totalOcrChars.toLocaleString('vi-VN')} ký tự)`
          : 'Không có OCR'
        : 'Chờ xuất file',
      preserved: repaired ? original.totalOcrChars === repaired.totalOcrChars : true,
    },
    {
      label: 'Cấu trúc Tag (/MarkInfo & StructTree)',
      origVal:
        original.hasMarkInfo || original.hasStructTree
          ? `${original.hasMarkInfo ? 'MarkInfo' : ''}${original.hasMarkInfo && original.hasStructTree ? ' + ' : ''}${original.hasStructTree ? 'StructTreeRoot' : ''}`
          : 'Không có',
      newVal: repaired
        ? repaired.hasMarkInfo || repaired.hasStructTree
          ? 'Giữ nguyên cấu trúc'
          : 'Không có'
        : 'Chờ xuất file',
      preserved: repaired
        ? original.hasMarkInfo === repaired.hasMarkInfo &&
          original.hasStructTree === repaired.hasStructTree
        : true,
    },
    {
      label: 'Dung lượng tệp',
      origVal: formatBytes(original.fileSizeBytes),
      newVal: repaired ? formatBytes(repaired.fileSizeBytes) : 'Chờ xuất file',
      preserved: true,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white border border-slate-200 rounded-lg max-w-3xl w-full max-h-[88vh] flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <FileCheck2 className="w-5 h-5 text-blue-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Kiểm tra cấu trúc PDF, OCR & chuẩn PDF/A
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-auto p-6 space-y-6">
          <div className="border border-slate-200 rounded-md overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-4 py-2.5">Thuộc tính cấu trúc</th>
                  <th className="px-4 py-2.5">File gốc</th>
                  <th className="px-4 py-2.5">File sau khi sửa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map((row) => (
                  <tr key={row.label} className="hover:bg-slate-50/60">
                    <td className="px-4 py-2.5 font-medium text-slate-800">{row.label}</td>
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-slate-600">
                      {row.origVal}
                    </td>
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums">
                      <span
                        className={`inline-flex items-center gap-1.5 ${
                          repaired && row.preserved ? 'text-emerald-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        {repaired && row.preserved && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                        {row.newVal}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-2.5">
            <h3 className="text-sm font-semibold text-slate-900">
              Chi tiết lớp văn bản OCR theo từng trang ({target.pageCount} trang)
            </h3>
            <div className="border border-slate-200 rounded-md divide-y divide-slate-200 max-h-56 overflow-y-auto">
              {target.pages.map((p) => (
                <div key={p.pageNumber} className="px-4 py-2.5 text-xs flex items-start gap-4">
                  <span className="font-mono tabular-nums font-semibold text-slate-700 shrink-0 w-16">
                    Trang {p.pageNumber}
                  </span>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0 w-24">
                    {p.ocrCharCount.toLocaleString('vi-VN')} ký tự
                  </span>
                  <p className="text-slate-600 truncate">
                    {p.hasOcrText ? p.ocrSample : 'Trang ảnh scan thuần túy (không có lớp text OCR)'}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end rounded-b-lg">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
};
