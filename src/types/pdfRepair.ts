export interface RepairOptions {
  removeLeftRightBorders: boolean;
  borderMarginPercent: number; // 3 to 18 (% of page width on each side)
  borderDarkThreshold: number; // 80 to 190 (luminance below which counts as dark border)
  cleanEdgeStreaks: boolean; // Xóa mảng đen, vệt đen dính vào bốn mép và các góc
  cleanOuterSpecks: boolean; // Remove tiny scanner dust specks in outermost 3% margin
  removeStampHorizontalLines: boolean; // Fix horizontal lines crossing red stamps & thin purple scan lines
  fixPurpleHorizontalLines: boolean; // Detect & erase thin tilted purple horizontal lines
  fixWhiteStampStreaks: boolean; // Fix white dropout lines across red stamps
  fixDarkStampStreaks: boolean; // Fix dark/gray horizontal lines crossing red stamps
  stampSensitivity: number; // 1 to 10 (controls tolerance for faint streaks/stamps)
  removeDocumentInkSpecks: boolean; // Remove isolated stray black ink specks on the document while preserving Vietnamese diacritics
}

export interface ManualRegionEdit {
  id: string;
  pageNumber: number; // 1-indexed
  mode: 'whiten' | 'bridge-horizontal';
  // Normalized coordinates in [0, 1] relative to upright page dimensions
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageStructureSummary {
  pageNumber: number;
  widthPts: number;
  heightPts: number;
  rotation: number;
  hasOcrText: boolean;
  ocrCharCount: number;
  ocrSample: string;
  imageCount: number;
}

export interface PdfStructureInfo {
  fileName: string;
  fileSizeBytes: number;
  pdfVersion: string;
  pageCount: number;
  isPdfA: boolean;
  pdfAConformance: string | null; // e.g., "PDF/A-1b", "PDF/A-2b"
  hasXmpMetadata: boolean;
  hasOutputIntents: boolean;
  outputIntentCondition: string | null;
  hasMarkInfo: boolean;
  hasStructTree: boolean;
  ocrPageCount: number;
  totalOcrChars: number;
  pages: PageStructureSummary[];
}

export interface PageRepairReport {
  pageNumber: number;
  included: boolean;
  imageXObjectsProcessed: number;
  leftBordersRemoved: number;
  rightBordersRemoved: number;
  edgeStreaksRemoved: number;
  outerSpecksRemoved: number;
  tableBoxesProtected: number;
  stampRegionsDetected: number;
  purpleLinesRemoved: number;
  whiteStampStreaksFixed: number;
  darkStampStreaksFixed: number;
  documentInkSpecksRemoved: number;
  manualEditsApplied: number;
  modified: boolean;
  imageResolution: string;
}

export interface ProcessingProgress {
  currentPage: number;
  totalPages: number;
  stage: 'analyzing' | 'repairing' | 'saving' | 'verifying';
  message: string;
}

export type CompareViewMode = 'split' | 'side-by-side' | 'repaired' | 'original';
