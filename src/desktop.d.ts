import type { SavedSettings } from './lib/settings';
import type { ScannedFolder } from './components/FolderBatch';
import type { ManualRegionEdit } from './types/pdfRepair';

export type FoundRegion = Pick<ManualRegionEdit, 'mode' | 'x' | 'y' | 'width' | 'height'>;

declare global {
  interface Window {
    desktop: {
      pathOf(file: File): string;
      savePdf(data: Uint8Array, source: string, name: string): Promise<{ saved: boolean; filePath?: string; error?: string }>;
      pickFolder(): Promise<ScannedFolder | null>;
      scanFolder(path: string): Promise<ScannedFolder | null>;
      pickParent(): Promise<string>;
      beginFolder(root: string, parent: string, suffix: string): Promise<{ dir?: string; error?: string }>;
      readInFolder(root: string, rel: string): Promise<Uint8Array>;
      writeInFolder(dir: string, rel: string, data: Uint8Array): Promise<{ error?: string }>;
      openFolder(dir: string): Promise<void>;
      showInFolder(path: string): Promise<void>;
      getSettings(): Promise<{ hasKey: boolean; settings: Partial<SavedSettings> }>;
      saveSettings(settings: SavedSettings): Promise<void>;
      setApiKey(key: string): Promise<void>;
      listModels(): Promise<{ models?: { id: string; label: string }[]; error?: string }>;
      openApiKeyPage(): Promise<void>;
      findDefects(jpegBase64: string): Promise<{ regions?: FoundRegion[]; skipped?: number; error?: string }>;
    };
  }
}
