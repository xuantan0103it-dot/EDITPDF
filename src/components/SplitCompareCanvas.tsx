import React, { useEffect, useRef, useState } from 'react';
import { MoveHorizontal, Trash2 } from 'lucide-react';
import type { CompareViewMode, ManualRegionEdit } from '../types/pdfRepair';

export type ManualToolMode = 'none' | 'whiten' | 'bridge-horizontal';

interface SplitCompareCanvasProps {
  originalImage: { width: number; height: number; rgba: Uint8ClampedArray } | null;
  repairedImage: { width: number; height: number; rgba: Uint8ClampedArray } | null;
  viewMode: CompareViewMode;
  zoom: number | 'fit';
  toolMode: ManualToolMode;
  manualEdits: ManualRegionEdit[];
  currentPage: number;
  loading: boolean;
  onAddManualEdit: (edit: Omit<ManualRegionEdit, 'id'>) => void;
  onRemoveManualEdit: (id: string) => void;
}

function drawRgbaToCanvas(
  canvas: HTMLCanvasElement | null,
  img: { width: number; height: number; rgba: Uint8ClampedArray } | null
) {
  if (!canvas || !img) return;
  if (canvas.width !== img.width) canvas.width = img.width;
  if (canvas.height !== img.height) canvas.height = img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const imageData = new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height);
  ctx.putImageData(imageData, 0, 0);
}

export const SplitCompareCanvas: React.FC<SplitCompareCanvasProps> = ({
  originalImage,
  repairedImage,
  viewMode,
  zoom,
  toolMode,
  manualEdits,
  currentPage,
  loading,
  onAddManualEdit,
  onRemoveManualEdit,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const origCanvasRef = useRef<HTMLCanvasElement>(null);
  const repCanvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);

  const [splitPct, setSplitPct] = useState(50);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [containerWidth, setContainerWidth] = useState(900);

  // Manual rectangle drawing state (normalized 0..1)
  const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
  const [drawCurrent, setDrawCurrent] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    drawRgbaToCanvas(origCanvasRef.current, originalImage);
  }, [originalImage, viewMode]);

  useEffect(() => {
    drawRgbaToCanvas(repCanvasRef.current, repairedImage || originalImage);
  }, [repairedImage, originalImage, viewMode]);

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => {
      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      const pct = Math.max(2, Math.min(98, ((e.clientX - rect.left) / rect.width) * 100));
      setSplitPct(pct);
    };
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingSplit]);

  const imgW = originalImage?.width || 1000;
  const imgH = originalImage?.height || 1400;

  let displayW: number;
  if (zoom === 'fit') {
    const availW = Math.max(320, containerWidth - 48);
    displayW = viewMode === 'side-by-side' ? Math.min(imgW, (availW - 24) / 2) : Math.min(imgW, availW);
  } else {
    displayW = Math.round(imgW * zoom);
  }
  const displayH = Math.round((displayW / imgW) * imgH);

  const getNormalizedPoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return { x: 0, y: 0 };
    const rect = stage.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (toolMode === 'none') return;
    e.preventDefault();
    const pt = getNormalizedPoint(e);
    setDrawStart(pt);
    setDrawCurrent(pt);
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawStart) return;
    setDrawCurrent(getNormalizedPoint(e));
  };

  const handleStagePointerUp = () => {
    if (!drawStart || !drawCurrent || toolMode === 'none') {
      setDrawStart(null);
      setDrawCurrent(null);
      return;
    }
    const x = Math.min(drawStart.x, drawCurrent.x);
    const y = Math.min(drawStart.y, drawCurrent.y);
    const width = Math.abs(drawCurrent.x - drawStart.x);
    const height = Math.abs(drawCurrent.y - drawStart.y);

    if (width > 0.004 && height > 0.003) {
      onAddManualEdit({
        pageNumber: currentPage,
        mode: toolMode,
        x,
        y,
        width,
        height,
      });
    }
    setDrawStart(null);
    setDrawCurrent(null);
  };

  const activeBox =
    drawStart && drawCurrent
      ? {
          left: `${Math.min(drawStart.x, drawCurrent.x) * 100}%`,
          top: `${Math.min(drawStart.y, drawCurrent.y) * 100}%`,
          width: `${Math.abs(drawCurrent.x - drawStart.x) * 100}%`,
          height: `${Math.abs(drawCurrent.y - drawStart.y) * 100}%`,
        }
      : null;

  const pageEdits = manualEdits.filter((e) => e.pageNumber === currentPage);

  if (loading || !originalImage) {
    return (
      <div
        ref={containerRef}
        className="flex-1 flex items-center justify-center bg-slate-100/80 border border-slate-200 rounded-lg min-h-[540px] p-6"
      >
        <div className="text-center space-y-2">
          <div className="w-8 h-8 border-2 border-slate-300 border-t-blue-700 rounded-full animate-spin mx-auto" />
          <p className="text-sm font-medium text-slate-700">Đang kết xuất trang PDF...</p>
        </div>
      </div>
    );
  }

  if (viewMode === 'side-by-side') {
    return (
      <div
        ref={containerRef}
        className="flex-1 overflow-auto bg-slate-100/80 border border-slate-200 rounded-lg p-6 min-h-[540px]"
      >
        <div className="flex flex-wrap items-start justify-center gap-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600">
              <span>Bản gốc</span>
              <span className="font-mono tabular-nums text-slate-500">
                {imgW}×{imgH}px
              </span>
            </div>
            <div className="bg-white border border-slate-300 shadow-sm">
              <canvas
                ref={origCanvasRef}
                style={{ width: `${displayW}px`, height: `${displayH}px` }}
                className="block"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-slate-700">
              <span>Bản đã sửa</span>
              <span className="font-mono tabular-nums text-emerald-700">Đã xử lý</span>
            </div>
            <div
              ref={stageRef}
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              style={{ width: `${displayW}px`, height: `${displayH}px` }}
              className={`relative bg-white border border-slate-300 shadow-sm select-none ${
                toolMode !== 'none' ? 'cursor-crosshair' : ''
              }`}
            >
              <canvas
                ref={repCanvasRef}
                style={{ width: `${displayW}px`, height: `${displayH}px` }}
                className="block"
              />
              {pageEdits.map((edit) => (
                <div
                  key={edit.id}
                  style={{
                    left: `${edit.x * 100}%`,
                    top: `${edit.y * 100}%`,
                    width: `${edit.width * 100}%`,
                    height: `${edit.height * 100}%`,
                  }}
                  className="absolute border border-blue-600 bg-blue-500/10 group pointer-events-auto"
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveManualEdit(edit.id);
                    }}
                    title="Xóa vùng chỉnh sửa này"
                    className="hidden group-hover:flex items-center justify-center w-5 h-5 bg-red-600 text-white rounded-sm -top-2.5 -right-2.5 absolute shadow"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              ))}
              {activeBox && (
                <div
                  style={activeBox}
                  className="absolute border-2 border-dashed border-blue-700 bg-blue-600/15 pointer-events-none"
                />
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 overflow-auto bg-slate-100/80 border border-slate-200 rounded-lg p-6 min-h-[540px] flex justify-center items-start"
    >
      <div className="space-y-2">
        {viewMode === 'split' && (
          <div className="flex items-center justify-between text-xs text-slate-600 px-1">
            <span>Trái: Bản gốc</span>
            <span className="font-mono tabular-nums text-slate-500">
              Kéo thanh chia ({Math.round(splitPct)}%) · {imgW}×{imgH}px
            </span>
            <span className="font-medium text-emerald-700">Phải: Bản đã sửa</span>
          </div>
        )}

        <div
          ref={stageRef}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          style={{ width: `${displayW}px`, height: `${displayH}px` }}
          className={`relative bg-white border border-slate-300 shadow-sm overflow-hidden select-none ${
            toolMode !== 'none' ? 'cursor-crosshair' : ''
          }`}
        >
          {/* Base Layer: Repaired (or Original when viewMode === 'original') */}
          <canvas
            ref={viewMode === 'original' ? origCanvasRef : repCanvasRef}
            style={{ width: `${displayW}px`, height: `${displayH}px` }}
            className="block"
          />

          {/* Split Overlay Layer: Original clipped to left splitPct% */}
          {viewMode === 'split' && (
            <>
              <div
                style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
                className="absolute inset-0 pointer-events-none"
              >
                <canvas
                  ref={origCanvasRef}
                  style={{ width: `${displayW}px`, height: `${displayH}px` }}
                  className="block"
                />
              </div>

              {/* Split Handle */}
              {toolMode === 'none' && (
                <div
                  style={{ left: `${splitPct}%` }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setDraggingSplit(true);
                  }}
                  className="absolute inset-y-0 -translate-x-1/2 w-6 flex items-center justify-center cursor-ew-resize group z-20"
                >
                  <div className="w-0.5 h-full bg-blue-700 shadow-sm" />
                  <div className="absolute w-7 h-7 rounded-md bg-blue-700 text-white flex items-center justify-center shadow border border-white group-hover:bg-blue-800 transition-colors">
                    <MoveHorizontal className="w-3.5 h-3.5" />
                  </div>
                </div>
              )}
            </>
          )}

          {/* Existing manual region overlays */}
          {viewMode !== 'original' &&
            pageEdits.map((edit) => (
              <div
                key={edit.id}
                style={{
                  left: `${edit.x * 100}%`,
                  top: `${edit.y * 100}%`,
                  width: `${edit.width * 100}%`,
                  height: `${edit.height * 100}%`,
                }}
                className="absolute border border-blue-600/80 bg-blue-500/10 group z-10"
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveManualEdit(edit.id);
                  }}
                  title="Xóa vùng chỉnh sửa này"
                  className="hidden group-hover:flex items-center justify-center w-5 h-5 bg-red-600 text-white rounded-sm -top-2.5 -right-2.5 absolute shadow"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}

          {/* Active drag selection box */}
          {activeBox && (
            <div
              style={activeBox}
              className="absolute border-2 border-dashed border-blue-700 bg-blue-600/15 pointer-events-none z-30"
            />
          )}
        </div>
      </div>
    </div>
  );
};
