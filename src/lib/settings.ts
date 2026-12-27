import type { RepairOptions } from '../types/pdfRepair';

/** Tùy chọn sửa lỗi mặc định của bản web gốc, thêm cleanEdgeStreaks. */
export const FACTORY_OPTIONS: RepairOptions = {
  removeLeftRightBorders: true,
  borderMarginPercent: 8,
  borderDarkThreshold: 145,
  cleanEdgeStreaks: true,
  cleanOuterSpecks: true,
  removeStampHorizontalLines: true,
  fixPurpleHorizontalLines: true,
  fixWhiteStampStreaks: true,
  fixDarkStampStreaks: true,
  stampSensitivity: 6,
  removeDocumentInkSpecks: true,
};

export interface SavedSettings {
  model: string; // rỗng: tự động
  options: RepairOptions; // tùy chọn sửa lỗi dùng khi mở ứng dụng và khi bấm Mặc định
  jpegQuality: number; // 60 đến 100
  suffix: string; // thêm vào tên file đã sửa
  saveMode: 'ask' | 'beside'; // hỏi nơi lưu, hoặc lưu cạnh file gốc
}

export const FACTORY_SETTINGS: SavedSettings = {
  model: '',
  options: FACTORY_OPTIONS,
  jpegQuality: 93,
  suffix: '_da_sua',
  saveMode: 'ask',
};

export const mergeSettings = (saved: Partial<SavedSettings>): SavedSettings => ({
  ...FACTORY_SETTINGS,
  ...saved,
  options: { ...FACTORY_OPTIONS, ...saved.options },
});
