import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Eraser,
  FileCheck2,
  FileUp,
  FolderOpen,
  Info,
  LoaderCircle,
  MousePointer2,
  Play,
  RefreshCw,
  RotateCcw,
  ScissorsLineDashed,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Upload,
} from 'lucide-react';
import { SplitCompareCanvas, type ManualToolMode } from './components/SplitCompareCanvas';
import { RepairOptionFields } from './components/RepairOptionFields';
import { FolderBatch, type ScannedFolder } from './components/FolderBatch';
import { SettingsDialog, type SettingsTab } from './components/SettingsDialog';
import { StructureAuditModal } from './components/StructureAuditModal';
import { repairRasterImage, type ImageRepairStats } from './lib/imageRepair';
import {
  createSamplePdfFromImages,
  inspectPdfStructure,
  processPdfFile,
  renderOriginalPagePreview,
} from './lib/pdfProcessor';
import { FACTORY_SETTINGS, mergeSettings, type SavedSettings } from './lib/settings';
import { loadTheme, ThemeBanner, ThemePicker } from './themes/Theme';
import type {
  CompareViewMode,
  ManualRegionEdit,
  PageRepairReport,
  PdfStructureInfo,
  ProcessingProgress,
  RepairOptions,
} from './types/pdfRepair';

/** Ảnh trang gửi cho Gemini. */
function toJpegBase64(img: { width: number; height: number; rgba: Uint8ClampedArray }): string {
  const canvas = document.createElement('canvas');
  canvas.width = img.width;
  canvas.height = img.height;
  canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.rgba), img.width, img.height), 0, 0);
  return canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewCacheRef = useRef<
    Map<number, { width: number; height: number; rgba: Uint8ClampedArray }>
  >(new Map());

  const [originalBytes, setOriginalBytes] = useState<Uint8Array | null>(null);
  const [repairedBytes, setRepairedBytes] = useState<Uint8Array | null>(null);
  const [originalStructure, setOriginalStructure] = useState<PdfStructureInfo | null>(null);
  const [repairedStructure, setRepairedStructure] = useState<PdfStructureInfo | null>(null);
  const [reports, setReports] = useState<PageRepairReport[]>([]);

  const [settings, setSettings] = useState<SavedSettings>(FACTORY_SETTINGS);
  const [hasKey, setHasKey] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [sourcePath, setSourcePath] = useState('');
  const [notice, setNotice] = useState<{ text: string; path?: string } | null>(null);
  const [asking, setAsking] = useState(false);

  const [options, setOptions] = useState<RepairOptions>(FACTORY_SETTINGS.options);
  const [manualEdits, setManualEdits] = useState<ManualRegionEdit[]>([]);
  const [includedPages, setIncludedPages] = useState<Record<number, boolean>>({});
  const [needsReexport, setNeedsReexport] = useState(false);
  // Đếm số lần thay đổi: chỉnh trong lúc đang xuất thì kết quả vừa xuất đã cũ, phải xuất lại.
  const revisionRef = useRef(0);
  const markChanged = () => {
    revisionRef.current++;
    setNeedsReexport(true);
  };
  const fileRef = useRef(0);

  const [currentPage, setCurrentPage] = useState(1);
  const [viewMode, setViewMode] = useState<CompareViewMode>('split');
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [toolMode, setToolMode] = useState<ManualToolMode>('none');

  const [previewOriginal, setPreviewOriginal] = useState<{
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [progress, setProgress] = useState<ProcessingProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [showAuditModal, setShowAuditModal] = useState(false);
  const [activeSection, setActiveSection] = useState<'workspace' | 'folder' | 'guide'>('workspace');
  // Mở file chỉ hiện trang gốc; bấm Bắt đầu mới xử lý.
  const [started, setStarted] = useState(false);
  const [folder, setFolder] = useState<ScannedFolder | null>(null);
  const [folderRunning, setFolderRunning] = useState(false);
  const [theme, setTheme] = useState(loadTheme);

  useEffect(() => {
    window.desktop.getSettings().then(({ hasKey: stored, settings: saved }) => {
      const merged = mergeSettings(saved);
      setHasKey(stored);
      setSettings(merged);
      setOptions(merged.options);
    });
  }, []);

  const runFullExport = useCallback(
    async (
      bytes: Uint8Array,
      fileName: string,
      opts: RepairOptions,
      edits: ManualRegionEdit[],
      inclusions: Record<number, boolean>
    ) => {
      const revision = revisionRef.current;
      setErrorMsg(null);
      setProgress({
        currentPage: 0,
        totalPages: 1,
        stage: 'repairing',
        message: 'Đang chuẩn bị xử lý các trang PDF...',
      });
      try {
        const result = await processPdfFile(
          bytes,
          fileName,
          opts,
          edits,
          inclusions,
          setProgress,
          settings.jpegQuality / 100
        );
        setRepairedBytes(result.repairedBytes);
        setReports(result.reports);
        setRepairedStructure(result.repairedStructure);
        setNeedsReexport(revision !== revisionRef.current);
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi không xác định khi xử lý file PDF.';
        setErrorMsg(msg);
        return false;
      } finally {
        setProgress(null);
      }
    },
    [settings.jpegQuality]
  );

  const loadPdfBytes = useCallback(
    async (bytes: Uint8Array, fileName: string, path: string) => {
      setErrorMsg(null);
      setNotice(null);
      setProgress({
        currentPage: 0,
        totalPages: 1,
        stage: 'analyzing',
        message: 'Đang phân tích cấu trúc PDF, lớp OCR và chuẩn PDF/A...',
      });
      try {
        const structure = await inspectPdfStructure(bytes, fileName);
        fileRef.current++;
        previewCacheRef.current.clear();
        setPreviewOriginal(null);
        setRepairedBytes(null);
        setRepairedStructure(null);
        setManualEdits([]);
        setStarted(false);
        setNeedsReexport(false);
        setToolMode('none');
        setCurrentPage(1);
        setActiveSection('workspace');
        const defaultInclusions: Record<number, boolean> = {};
        for (let i = 1; i <= structure.pageCount; i++) {
          defaultInclusions[i] = true;
        }
        setOriginalBytes(bytes);
        setSourcePath(path);
        setReports([]);
        setOriginalStructure(structure);
        setIncludedPages(defaultInclusions);
        setProgress(null);
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Không thể đọc tệp PDF. Vui lòng kiểm tra xem tệp có bị đặt mật khẩu hoặc hỏng hay không.';
        setErrorMsg(msg);
        setProgress(null);
      }
    },
    []
  );

  const handleStart = async () => {
    if (!originalBytes || !originalStructure || progress) return;
    setNotice(null);
    const done = await runFullExport(originalBytes, originalStructure.fileName, options, manualEdits, includedPages);
    if (done) setStarted(true);
  };

  const openFolder = (scanned: ScannedFolder | null) => {
    if (!scanned) return;
    setFolder(scanned);
    setActiveSection('folder');
  };

  const handlePickFolder = async () => {
    if (!folderRunning) openFolder(await window.desktop.pickFolder());
  };

  const handleOpenFromFolder = async (rel: string, root: string) => {
    if (progress) return;
    try {
      const bytes = await window.desktop.readInFolder(root, rel);
      await loadPdfBytes(bytes, rel.split(/[\\/]/).pop()!, `${root.replace(/[\\/]$/, '')}\\${rel}`);
    } catch {
      setErrorMsg('Không đọc được tệp này. Kiểm tra xem tệp còn ở chỗ cũ không.');
    }
  };

  /** Thả một file PDF thì mở để sửa, thả một thư mục thì đưa vào danh sách xử lý. */
  const handleDrop = async (data: DataTransfer) => {
    if (data.files.length !== 1) {
      if (data.files.length > 1) setErrorMsg('Mỗi lần chỉ thả một file PDF hoặc một thư mục. Muốn xử lý nhiều file, hãy thả cả thư mục chứa chúng.');
      return;
    }
    const file = data.files[0];
    if (!data.items[0]?.webkitGetAsEntry()?.isDirectory) return handleFileSelected(file);
    if (folderRunning) setErrorMsg('Đang xử lý một thư mục. Hãy chờ xong hoặc bấm Dừng trước.');
    else openFolder(await window.desktop.scanFolder(window.desktop.pathOf(file)));
  };

  const handleFileSelected = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setErrorMsg('Vui lòng chọn tệp có định dạng .pdf');
      return;
    }
    if (progress) return;
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      await loadPdfBytes(buf, file.name, window.desktop.pathOf(file));
    } catch {
      setErrorMsg('Không đọc được tệp này. Kiểm tra xem tệp còn ở chỗ cũ không.');
    }
  };

  const handleLoadSamplePdf = async () => {
    setErrorMsg(null);
    setProgress({
      currentPage: 0,
      totalPages: 3,
      stage: 'analyzing',
      message: 'Đang tạo PDF mẫu có lớp OCR & PDF/A từ 3 hình minh họa...',
    });
    try {
      const { bytes, fileName } = await createSamplePdfFromImages();
      await loadPdfBytes(bytes, fileName, '');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể tạo PDF mẫu.';
      setErrorMsg(msg);
      setProgress(null);
    }
  };

  // Load original page preview image whenever currentPage or originalBytes changes
  useEffect(() => {
    if (!originalBytes || !originalStructure) return;
    const cached = previewCacheRef.current.get(currentPage);
    if (cached) {
      setPreviewOriginal(cached);
      return;
    }

    let cancelled = false;
    setPreviewLoading(true);
    renderOriginalPagePreview(originalBytes, currentPage, 1400)
      .then((img) => {
        if (cancelled) return;
        previewCacheRef.current.set(currentPage, img);
        setPreviewOriginal(img);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : 'Lỗi kết xuất xem trước trang.');
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [originalBytes, originalStructure, currentPage]);

  // Instant client-side live preview of repaired current page
  const livePreview = useMemo<{
    image: { width: number; height: number; rgba: Uint8ClampedArray } | null;
    stats: ImageRepairStats | null;
  }>(() => {
    if (!previewOriginal || !started) return { image: null, stats: null };
    const isIncluded = includedPages[currentPage] !== false;
    if (!isIncluded) {
      return {
        image: previewOriginal,
        stats: {
          leftBordersRemoved: 0,
          rightBordersRemoved: 0,
          edgeStreaksRemoved: 0,
          outerSpecksRemoved: 0,
          tableBoxesProtected: 0,
          stampRegionsDetected: 0,
          purpleLinesRemoved: 0,
          whiteStampStreaksFixed: 0,
          darkStampStreaksFixed: 0,
          documentInkSpecksRemoved: 0,
          manualEditsApplied: 0,
          modified: false,
        },
      };
    }

    const pageEdits = manualEdits.filter((e) => e.pageNumber === currentPage);
    // Preview image from pdf.js is already visually upright, so rotation = 0
    const { repairedData, stats } = repairRasterImage(
      previewOriginal.rgba,
      previewOriginal.width,
      previewOriginal.height,
      0,
      options,
      pageEdits
    );

    return {
      image: {
        width: previewOriginal.width,
        height: previewOriginal.height,
        rgba: repairedData,
      },
      stats,
    };
  }, [previewOriginal, options, manualEdits, includedPages, currentPage, started]);

  const updateOptions = (patch: Partial<RepairOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
    if (originalBytes) markChanged();
  };

  const handleTogglePageIncluded = (pageNum: number) => {
    setIncludedPages((prev) => ({
      ...prev,
      [pageNum]: prev[pageNum] === false,
    }));
    markChanged();
  };

  const handleAddManualEdit = (edit: Omit<ManualRegionEdit, 'id'>) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setManualEdits((prev) => [...prev, { ...edit, id }]);
    markChanged();
  };

  const handleRemoveManualEdit = (id: string) => {
    setManualEdits((prev) => prev.filter((e) => e.id !== id));
    markChanged();
  };

  const handleResetPageEdits = () => {
    setManualEdits((prev) => prev.filter((e) => e.pageNumber !== currentPage));
    markChanged();
  };

  const handleDownloadRepaired = async () => {
    if (!originalBytes || !originalStructure) return;

    setNotice(null);
    const revision = revisionRef.current;
    let bytesToDownload = repairedBytes;
    if (needsReexport || !bytesToDownload) {
      setErrorMsg(null);
      setProgress({
        currentPage: 0,
        totalPages: originalStructure.pageCount,
        stage: 'repairing',
        message: 'Đang cập nhật thay đổi mới nhất vào file PDF...',
      });
      try {
        const result = await processPdfFile(
          originalBytes,
          originalStructure.fileName,
          options,
          manualEdits,
          includedPages,
          setProgress,
          settings.jpegQuality / 100
        );
        setRepairedBytes(result.repairedBytes);
        setReports(result.reports);
        setRepairedStructure(result.repairedStructure);
        setNeedsReexport(revision !== revisionRef.current);
        bytesToDownload = result.repairedBytes;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Không thể xuất file PDF.');
        setProgress(null);
        return;
      } finally {
        setProgress(null);
      }
    }

    if (!bytesToDownload) return;
    const baseName = originalStructure.fileName.replace(/\.pdf$/i, '');
    try {
      const result = await window.desktop.savePdf(bytesToDownload, sourcePath, `${baseName}${settings.suffix}.pdf`);
      if (result.error) setErrorMsg(result.error);
      else if (result.saved) setNotice({ text: `Đã lưu ${result.filePath}`, path: result.filePath });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không lưu được file PDF.');
    }
  };

  const handleSettingsSaved = (next: SavedSettings) => {
    const editChanged =
      JSON.stringify(next.options) !== JSON.stringify(settings.options) || next.jpegQuality !== settings.jpegQuality;
    setSettings(next);
    setSettingsTab(null);
    window.desktop.getSettings().then((s) => setHasKey(s.hasKey));
    if (!editChanged) return;
    setOptions(next.options);
    if (originalBytes) markChanged();
  };

  /** Gửi ảnh trang đang xem cho Gemini, thêm các vết lỗi còn sót thành vùng sửa thủ công để người dùng xem lại. */
  const handleAskGemini = async () => {
    if (!livePreview.image) return;
    if (!hasKey) {
      setSettingsTab('gemini');
      return;
    }
    const file = fileRef.current;
    const page = currentPage;
    setAsking(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const { regions, skipped = 0, error } = await window.desktop.findDefects(toJpegBase64(livePreview.image));
      if (file !== fileRef.current) return; // đã mở file khác trong lúc chờ
      if (error || !regions) {
        setErrorMsg(error || 'Gemini không trả lời được.');
        return;
      }
      regions.forEach((region) => handleAddManualEdit({ ...region, pageNumber: page }));
      const ignored = skipped ? ` Đã bỏ qua ${skipped} vùng quá lớn hoặc không hợp lệ.` : '';
      setNotice({
        text: regions.length
          ? `Gemini đã thêm ${regions.length} vùng sửa ở trang ${page}. Hãy xem lại các khung màu xanh trước khi lưu; bấm Hoàn tác vùng nếu không đúng.${ignored}`
          : `Gemini không tìm thấy vết lỗi nào cần sửa thêm ở trang ${page}.${ignored}`,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không gọi được Gemini.');
    } finally {
      setAsking(false);
    }
  };

  const currentPageManualEdits = manualEdits.filter((e) => e.pageNumber === currentPage);
  const currentPageReport = reports.find((r) => r.pageNumber === currentPage);
  const totalFixedPages = reports.filter((r) => r.modified).length;

  return (
    <div
      className={`theme-${theme.id} themed min-h-screen flex flex-col bg-slate-50 text-slate-900`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        handleDrop(e.dataTransfer);
      }}
    >
      <ThemeBanner key={theme.id} theme={theme} />
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          handleFileSelected(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-6 h-14 flex items-center justify-between gap-8">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setActiveSection('workspace');
          }}
          className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          DocFix PDF
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            type="button"
            onClick={() => setActiveSection('workspace')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
              activeSection === 'workspace'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Trình sửa trang PDF
          </button>
          <button
            type="button"
            onClick={() => setActiveSection('folder')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
              activeSection === 'folder'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Xử lý thư mục{folderRunning ? ' (đang chạy)' : ''}
          </button>
          {originalStructure && (
            <button
              type="button"
              onClick={() => setShowAuditModal(true)}
              className="whitespace-nowrap shrink-0 py-1 border-b-2 border-transparent hover:text-slate-900 transition-colors"
            >
              Kiểm tra OCR & PDF/A
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveSection('guide')}
            className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
              activeSection === 'guide'
                ? 'border-blue-700 text-slate-900'
                : 'border-transparent hover:text-slate-900'
            }`}
          >
            Quy tắc xử lý
          </button>
          {originalStructure && (
            <button
              type="button"
              disabled={Boolean(progress)}
              onClick={() => fileInputRef.current?.click()}
              className="disabled:opacity-50 whitespace-nowrap shrink-0 py-1 border-b-2 border-transparent hover:text-slate-900 transition-colors"
            >
              Mở tệp khác
            </button>
          )}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <ThemePicker value={theme} onChange={(t) => { localStorage.setItem('theme', t.id); setTheme(t); }} />
          <button
            type="button"
            onClick={() => setSettingsTab('gemini')}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Settings className="w-4 h-4" />
            <span>Cấu hình</span>
          </button>
          {activeSection === 'folder' ? null : originalStructure && !started ? (
            <button
              type="button"
              disabled={Boolean(progress)}
              onClick={handleStart}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Play className="w-4 h-4" />
              <span>Bắt đầu</span>
            </button>
          ) : originalStructure ? (
            <button
              type="button"
              disabled={Boolean(progress)}
              onClick={handleDownloadRepaired}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-4 h-4" />
              <span>{needsReexport ? 'Cập nhật & Lưu PDF' : 'Lưu PDF đã sửa'}</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={Boolean(progress)}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-4 h-4" />
              <span>Chọn file PDF</span>
            </button>
          )}
        </div>
      </header>

      {/* Error Alert Banner */}
      {errorMsg && (
        <div className="bg-red-50 border-b border-red-200 px-6 py-3 flex items-center justify-between gap-4 text-sm text-red-800">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-red-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-xs font-semibold text-red-700 hover:text-red-900 whitespace-nowrap"
          >
            Đóng
          </button>
        </div>
      )}

      {notice && (
        <div role="status" className="bg-emerald-50 border-b border-emerald-200 px-6 py-3 flex items-center justify-between gap-4 text-sm text-emerald-900">
          <span className="min-w-0 break-words">{notice.text}</span>
          <div className="flex items-center gap-4 shrink-0 text-xs font-semibold">
            {notice.path && (
              <button type="button" onClick={() => window.desktop.showInFolder(notice.path!)} className="hover:underline">
                Mở thư mục
              </button>
            )}
            <button type="button" onClick={() => setNotice(null)} className="hover:underline">
              Đóng
            </button>
          </div>
        </div>
      )}

      {/* Progress Overlay Bar */}
      {progress && (
        <div className="bg-blue-50 border-b border-blue-200 px-6 py-3">
          <div className="max-w-7xl mx-auto flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 text-sm font-medium text-blue-900">
              <RefreshCw className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
              <span>{progress.message}</span>
            </div>
            <span className="font-mono text-xs tabular-nums font-semibold text-blue-800">
              {progress.currentPage}/{progress.totalPages} trang
            </span>
          </div>
        </div>
      )}

      {/* Main Content */}
      <FolderBatch
        hidden={activeSection !== 'folder'}
        folder={folder}
        options={options}
        settings={settings}
        onOptions={updateOptions}
        onDefaults={() => updateOptions(settings.options)}
        onPick={handlePickFolder}
        onRunning={setFolderRunning}
        onOpenFile={handleOpenFromFolder}
      />
      {activeSection === 'folder' ? null : activeSection === 'guide' ? (
        <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-10 space-y-8">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-6">
            <div className="space-y-1">
              <h1 className="text-2xl font-bold text-slate-900">
                Cơ chế sửa lỗi trang PDF scan & bảo toàn cấu trúc gốc
              </h1>
              <p className="text-sm text-slate-600">
                Xử lý trực tiếp trên luồng ảnh XObject bên trong PDF mà không kết xuất lại văn bản
                hay làm mất dữ liệu lưu trữ.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveSection('workspace')}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Quay lại trình sửa
            </button>
          </div>

          <div className="grid md:grid-cols-3 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900">
                  01. Xóa sọc đen sát 2 mép trái/phải & bảo vệ bảng
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Phát hiện dải sọc đen to nằm sát hai mép trái, phải của trang scan. Tự động khoanh
                  vùng khung bảng biểu nội dung (kẻ ngang nhiều hàng) để bảo vệ tuyệt đối viền bảng.
                </p>
              </div>
              <div className="border border-slate-200 rounded overflow-hidden bg-slate-100">
                <img
                  src="/assets/aistudio/h_nh_1_df6e9041.jpg"
                  alt="Minh họa trang PDF có vạch đen ở hai bên trái và phải"
                  referrerPolicy="no-referrer"
                  className="w-full h-44 object-contain bg-white"
                />
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900">
                  02. Xóa đường kẻ ngang qua dấu mộc đỏ
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Tự động nhận diện dấu mộc đỏ, xóa đường kẻ trắng/tím/xám cắt ngang qua con dấu và
                  chữ ký, sau đó nội suy phục hồi liền nét tự nhiên.
                </p>
              </div>
              <div className="border border-slate-200 rounded overflow-hidden bg-slate-100">
                <img
                  src="/assets/aistudio/h_nh_2_c08a5e63.jpg"
                  alt="Minh họa dấu mộc đỏ có đường kẻ cắt ngang"
                  referrerPolicy="no-referrer"
                  className="w-full h-44 object-contain bg-white"
                />
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900">
                  03. Xóa đường kẻ ngang nét mỏng màu tím
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Dò đường thẳng theo phổ màu tím/tím nhạt (kể cả khi đường kẻ chạy chéo nghiêng),
                  xóa sạch vệt tím trong khi giữ nguyên chữ in đen và khung bảng.
                </p>
              </div>
              <div className="border border-slate-200 rounded overflow-hidden bg-slate-100">
                <img
                  src="/assets/aistudio/image_2a368838.png"
                  alt="Minh họa đường kẻ ngang nét mỏng màu tím"
                  referrerPolicy="no-referrer"
                  className="w-full h-44 object-contain bg-white"
                />
              </div>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">
              03. Nguyên tắc giữ nguyên cấu trúc OCR & chuẩn PDF/A
            </h2>
            <ul className="text-sm text-slate-600 space-y-2 list-disc pl-5">
              <li>
                Không dùng phương pháp chụp ảnh cả trang rồi tạo PDF mới (cách đó sẽ xóa sạch lớp
                chữ OCR và phá vỡ PDF/A).
              </li>
              <li>
                Giữ nguyên toàn bộ luồng nội dung <code className="font-mono text-xs">/Contents</code>{' '}
                chứa lớp văn bản OCR ẩn (<code className="font-mono text-xs">3 Tr</code>), font chữ,
                tọa độ trang, mục lục và chú thích.
              </li>
              <li>
                Giữ nguyên <code className="font-mono text-xs">/Metadata</code> (XMP PDF/A),{' '}
                <code className="font-mono text-xs">/OutputIntents</code>,{' '}
                <code className="font-mono text-xs">/ICCBased</code> color space,{' '}
                <code className="font-mono text-xs">/MarkInfo</code> và phiên bản header PDF gốc.
              </li>
            </ul>
          </div>
        </main>
      ) : !originalStructure ? (
        /* Empty Upload State */
        <main className="flex-1 max-w-5xl w-full mx-auto px-6 py-10 flex flex-col justify-center gap-8">
          <div className="space-y-2 max-w-2xl">
            <h1 className="text-3xl font-bold tracking-tight text-slate-900 text-balance">
              Làm sạch vạch đen hai bên mép và đường kẻ ngang qua dấu mộc đỏ trên PDF scan
            </h1>
            <p className="text-base text-slate-600 leading-relaxed">
              Chọn một tệp PDF hoặc cả thư mục, rồi bấm Bắt đầu. Ứng dụng cập nhật trực tiếp ảnh trang scan bên trong
              tệp, giữ nguyên hoàn toàn lớp văn bản đã OCR và cấu trúc chuẩn PDF/A gốc.
            </p>
          </div>

          {/* Primary Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
            }}
            className={`bg-white border-2 border-dashed rounded-lg p-10 text-center cursor-pointer transition-colors ${
              isDragOver
                ? 'border-blue-600 bg-blue-50/50'
                : 'border-slate-300 hover:border-slate-400 hover:bg-slate-50/50'
            }`}
          >
            <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center mx-auto mb-4 text-slate-700">
              <FileUp className="w-6 h-6" />
            </div>
            <p className="text-base font-semibold text-slate-900">
              Kéo thả file PDF hoặc thư mục vào đây, hoặc bấm để chọn
            </p>
            <p className="text-sm text-slate-500 mt-1.5">
              Hỗ trợ tệp PDF scan 1 hoặc nhiều trang, PDF đã OCR và PDF/A · Xử lý ngay trên
              máy, chỉ gửi ảnh trang ra ngoài khi bạn bấm Nhờ Gemini tìm lỗi
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <span className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-md">
                <Upload className="w-4 h-4" />
                Chọn file PDF
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handlePickFolder();
                }}
                onKeyDown={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
              >
                <FolderOpen className="w-4 h-4 text-blue-700" />
                Chọn thư mục
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleLoadSamplePdf();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors"
              >
                <Sparkles className="w-4 h-4 text-blue-700" />
                Thử ngay với PDF mẫu (3 trang lỗi minh họa)
              </button>
            </div>
          </div>

          {/* 3-Column Visual Defect Reference */}
          <div className="grid md:grid-cols-3 gap-5">
            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="font-semibold text-slate-800">Lỗi 1 · Sọc đen 2 mép trái/phải</span>
                <span>Bảo vệ khung bảng</span>
              </div>
              <div className="border border-slate-200 rounded overflow-hidden bg-slate-50">
                <img
                  src="/assets/aistudio/h_nh_1_df6e9041.jpg"
                  alt="Hình 1: Trang PDF bị vạch đen hai bên trái phải"
                  referrerPolicy="no-referrer"
                  className="w-full h-36 object-contain bg-white"
                />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Xóa sọc đen sát 2 mép trái, phải trang scan mà vẫn xác định rõ và giữ nguyên đường
                kẻ bảng nội dung bên trong.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="font-semibold text-slate-800">Lỗi 2 · Kẻ ngang qua mộc đỏ</span>
                <span>Phục hồi nét mộc</span>
              </div>
              <div className="border border-slate-200 rounded overflow-hidden bg-slate-50">
                <img
                  src="/assets/aistudio/h_nh_2_c08a5e63.jpg"
                  alt="Hình 2: Dấu mộc đỏ bị đường kẻ cắt ngang"
                  referrerPolicy="no-referrer"
                  className="w-full h-36 object-contain bg-white"
                />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Nhận diện dấu mộc đỏ, xóa đường kẻ ngang mảnh cắt qua con dấu (trắng/tím/xám) và nối
                lại nét mộc, chữ ký.
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span className="font-semibold text-slate-800">Lỗi 3 · Đường kẻ mỏng màu tím</span>
                <span>Kể cả đường nghiêng</span>
              </div>
              <div className="border border-slate-200 rounded overflow-hidden bg-slate-50">
                <img
                  src="/assets/aistudio/image_2a368838.png"
                  alt="Hình 3: Đường kẻ ngang nét mỏng màu tím"
                  referrerPolicy="no-referrer"
                  className="w-full h-36 object-contain bg-white"
                />
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Nhận diện chính xác đường kẻ ngang nét mỏng màu tím (thẳng hoặc hơi nghiêng) và xóa
                sạch mà không chạm vào chữ in đen.
              </p>
            </div>
          </div>
        </main>
      ) : (
        /* Active PDF Workbench */
        <div className="flex-1 flex flex-col lg:flex-row min-h-0">
          {/* Left Sidebar (280px on desktop) */}
          <aside className="w-full lg:w-[296px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col overflow-y-auto">
            {/* Repair Controls */}
            <div className="p-4 border-b border-slate-200 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <SlidersHorizontal className="w-4 h-4 text-slate-600" />
                  <span>Tùy chọn sửa lỗi</span>
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setOptions(settings.options);
                    markChanged();
                  }}
                  className="text-xs font-medium text-blue-700 hover:text-blue-800"
                >
                  Mặc định
                </button>
              </div>

              <RepairOptionFields options={options} onChange={updateOptions} />

              <button
                type="button"
                disabled={Boolean(progress)}
                onClick={handleStart}
                className="w-full py-2 px-3 text-xs font-semibold text-slate-800 bg-slate-100 border border-slate-300 rounded-md hover:bg-slate-200 disabled:opacity-50 transition-colors flex items-center justify-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{started ? 'Áp dụng cho tất cả' : 'Bắt đầu xử lý'} {originalStructure.pageCount} trang</span>
              </button>
            </div>

            {/* Document Structure Summary */}
            <div className="p-4 border-b border-slate-200 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">Cấu trúc tệp gốc</span>
                <button
                  type="button"
                  onClick={() => setShowAuditModal(true)}
                  className="text-blue-700 hover:text-blue-800 font-medium"
                >
                  Chi tiết
                </button>
              </div>
              <div className="text-slate-700 font-medium truncate" title={originalStructure.fileName}>
                {originalStructure.fileName}
              </div>
              <div className="grid grid-cols-2 gap-y-1.5 text-slate-600">
                <span>Định dạng:</span>
                <span className="font-mono tabular-nums text-right text-slate-900">
                  {originalStructure.pdfAConformance || `PDF ${originalStructure.pdfVersion}`}
                </span>
                <span>Lớp OCR:</span>
                <span className="font-mono tabular-nums text-right text-slate-900">
                  {originalStructure.ocrPageCount > 0
                    ? `${originalStructure.ocrPageCount}/${originalStructure.pageCount} trang`
                    : 'Không có'}
                </span>
                <span>Dung lượng:</span>
                <span className="font-mono tabular-nums text-right text-slate-900">
                  {formatFileSize(originalStructure.fileSizeBytes)}
                </span>
              </div>
            </div>

            {/* Page List */}
            <div className="p-4 space-y-2 flex-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900">
                  Danh sách trang ({originalStructure.pageCount})
                </span>
                {reports.length > 0 && (
                  <span className="font-mono tabular-nums text-emerald-700">
                    {totalFixedPages} trang đã sửa
                  </span>
                )}
              </div>

              <div className="space-y-1 max-h-64 lg:max-h-none overflow-y-auto">
                {originalStructure.pages.map((p) => {
                  const rep = reports.find((r) => r.pageNumber === p.pageNumber);
                  const isActive = currentPage === p.pageNumber;
                  const isChecked = includedPages[p.pageNumber] !== false;
                  const fixCount = rep
                    ? rep.leftBordersRemoved +
                      rep.rightBordersRemoved +
                      rep.edgeStreaksRemoved +
                      rep.purpleLinesRemoved +
                      rep.whiteStampStreaksFixed +
                      rep.darkStampStreaksFixed +
                      rep.documentInkSpecksRemoved +
                      rep.manualEditsApplied
                    : 0;

                  return (
                    <div
                      key={p.pageNumber}
                      className={`flex items-center gap-2 px-2.5 py-2 rounded-md border text-xs transition-colors ${
                        isActive
                          ? 'bg-blue-50/70 border-blue-300 text-slate-900'
                          : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => handleTogglePageIncluded(p.pageNumber)}
                        title="Cho phép sửa trang này"
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600 shrink-0"
                      />
                      <button
                        type="button"
                        onClick={() => setCurrentPage(p.pageNumber)}
                        className="flex-1 flex items-center justify-between text-left min-w-0"
                      >
                        <span className="font-medium font-mono tabular-nums">
                          Trang {p.pageNumber}
                        </span>
                        <span className="text-[11px] truncate ml-2">
                          {!isChecked ? (
                            <span className="text-slate-400">Giữ nguyên</span>
                          ) : rep?.modified ? (
                            <span className="text-emerald-700 font-medium font-mono tabular-nums">
                              Đã sửa ({fixCount})
                            </span>
                          ) : rep ? (
                            <span className="text-slate-500">Sạch</span>
                          ) : (
                            <span className="text-slate-400">Chờ</span>
                          )}
                        </span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </aside>

          {/* Main Inspector Area */}
          <main className="flex-1 flex flex-col min-w-0 p-4 lg:p-6 gap-4">
            {/* Inspector Toolbar */}
            <div className="bg-white border border-slate-200 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
              {/* Page Navigation */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  aria-label="Trang trước"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-2 text-xs font-mono tabular-nums font-medium text-slate-800 whitespace-nowrap">
                  Trang {currentPage} / {originalStructure.pageCount}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= originalStructure.pageCount}
                  onClick={() =>
                    setCurrentPage((p) => Math.min(originalStructure.pageCount, p + 1))
                  }
                  className="p-1.5 rounded border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  aria-label="Trang sau"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {/* View Mode Segmented Control */}
              <div hidden={!started} className={started ? 'flex items-center gap-1 p-1 bg-slate-100 rounded-md' : ''}>
                {(
                  [
                    { id: 'split', label: 'Kéo so sánh' },
                    { id: 'side-by-side', label: 'Song song' },
                    { id: 'repaired', label: 'Bản đã sửa' },
                    { id: 'original', label: 'Bản gốc' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setViewMode(m.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                      viewMode === m.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {/* Manual Touch-Up Tools + Zoom */}
              <div className="flex items-center gap-2 flex-wrap">
                <div hidden={!started} className={started ? 'flex items-center gap-1 p-1 bg-slate-100 rounded-md' : ''}>
                  <button
                    type="button"
                    onClick={() => setToolMode('none')}
                    title="Chế độ xem & kéo thanh chia"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      toolMode === 'none'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <MousePointer2 className="w-3.5 h-3.5" />
                    <span>Xem</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('whiten')}
                    title="Khoanh vùng để xóa trắng vạch/đốm đen thủ công"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      toolMode === 'whiten'
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    <span>Xóa trắng vùng</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setToolMode('bridge-horizontal')}
                    title="Khoanh vùng đường kẻ ngang qua mộc để nối nét thủ công"
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                      toolMode === 'bridge-horizontal'
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <ScissorsLineDashed className="w-3.5 h-3.5" />
                    <span>Nối nét ngang</span>
                  </button>
                </div>

                <button
                  type="button"
                  hidden={!started}
                  disabled={asking || !livePreview.image || includedPages[currentPage] === false}
                  onClick={handleAskGemini}
                  title="Gửi ảnh trang này tới Google Gemini để tìm vết lỗi còn sót"
                  className="[&:not([hidden])]:inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  {asking ? <LoaderCircle className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                  <span>{asking ? 'Gemini đang xem...' : 'Nhờ Gemini tìm lỗi'}</span>
                </button>

                {currentPageManualEdits.length > 0 && (
                  <button
                    type="button"
                    onClick={handleResetPageEdits}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md hover:bg-red-100 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Hoàn tác vùng ({currentPageManualEdits.length})</span>
                  </button>
                )}

                <select
                  aria-label="Tỷ lệ thu phóng"
                  value={zoom === 'fit' ? 'fit' : String(zoom)}
                  onChange={(e) =>
                    setZoom(e.target.value === 'fit' ? 'fit' : Number(e.target.value))
                  }
                  className="px-2.5 py-1.5 text-xs font-mono font-medium text-slate-700 bg-white border border-slate-200 rounded-md"
                >
                  <option value="fit">Vừa khung</option>
                  <option value="0.75">75%</option>
                  <option value="1">100%</option>
                  <option value="1.5">150%</option>
                  <option value="2">200%</option>
                </select>
              </div>
            </div>

            {toolMode !== 'none' && (
              <div className="bg-blue-50 border border-blue-200 rounded-md px-4 py-2 text-xs text-blue-900 flex items-center justify-between gap-4">
                <span>
                  {toolMode === 'whiten'
                    ? 'Đang bật công cụ Xóa trắng vùng: Kéo chuột khoanh một hình chữ nhật quanh vạch đen hoặc vết bẩn còn sót trên trang để xóa sạch.'
                    : 'Đang bật công cụ Nối nét ngang: Kéo chuột khoanh một dải hẹp phủ qua đường kẻ cắt ngang dấu mộc đỏ để phục hồi nét con dấu và chữ ký.'}
                </span>
                <button
                  type="button"
                  onClick={() => setToolMode('none')}
                  className="font-semibold text-blue-800 hover:underline whitespace-nowrap shrink-0"
                >
                  Xong
                </button>
              </div>
            )}

            {/* Split / Side-by-side Canvas */}
            <SplitCompareCanvas
              originalImage={previewOriginal}
              repairedImage={livePreview.image}
              viewMode={started ? viewMode : 'original'}
              zoom={zoom}
              toolMode={toolMode}
              manualEdits={manualEdits}
              currentPage={currentPage}
              loading={previewLoading}
              onAddManualEdit={handleAddManualEdit}
              onRemoveManualEdit={handleRemoveManualEdit}
            />

            {/* Bottom Page Summary & Export Bar */}
            <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                <span className="font-semibold text-slate-900">
                  Kết quả trang {currentPage}:
                </span>
                {livePreview.stats ? (
                  <>
                    <span className="font-mono tabular-nums">
                      Sọc trái: {livePreview.stats.leftBordersRemoved}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Sọc phải: {livePreview.stats.rightBordersRemoved}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Vệt mép: {livePreview.stats.edgeStreaksRemoved}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-emerald-700">
                      Bảng bảo vệ: {livePreview.stats.tableBoxesProtected}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Đường kẻ tím đã xóa: {livePreview.stats.purpleLinesRemoved}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Đốm mực đã xóa:{' '}
                      {livePreview.stats.documentInkSpecksRemoved +
                        livePreview.stats.outerSpecksRemoved}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      Mộc đỏ: {livePreview.stats.stampRegionsDetected} (sửa:{' '}
                      {livePreview.stats.whiteStampStreaksFixed +
                        livePreview.stats.darkStampStreaksFixed}
                      )
                    </span>
                    {currentPageReport?.imageResolution && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          XObject: {currentPageReport.imageResolution}
                        </span>
                      </>
                    )}
                  </>
                ) : (
                  <span>{started ? 'Đang phân tích...' : 'Chưa xử lý. Chỉnh tùy chọn bên trái nếu cần, rồi bấm Bắt đầu.'}</span>
                )}
              </div>

              <div hidden={!started} className={started ? 'flex items-center gap-2.5 shrink-0' : ''}>
                <button
                  type="button"
                  onClick={() => setShowAuditModal(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                >
                  <FileCheck2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>
                    {repairedStructure
                      ? `Đã giữ nguyên ${repairedStructure.pdfAConformance || 'cấu trúc'} & ${repairedStructure.ocrPageCount} trang OCR`
                      : 'Xem kiểm tra cấu trúc'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(progress)}
                  onClick={handleDownloadRepaired}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {repairedBytes && !needsReexport ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  <span>
                    {needsReexport ? 'Xuất lại & Lưu PDF đã sửa' : 'Lưu PDF đã sửa'}
                  </span>
                </button>
              </div>
            </div>
          </main>
        </div>
      )}

      {settingsTab && (
        <SettingsDialog
          tab={settingsTab}
          hasKey={hasKey}
          settings={settings}
          onClose={() => setSettingsTab(null)}
          onSaved={handleSettingsSaved}
        />
      )}

      {originalStructure && (
        <StructureAuditModal
          open={showAuditModal}
          onClose={() => setShowAuditModal(false)}
          original={originalStructure}
          repaired={repairedStructure}
        />
      )}
    </div>
  );
}
