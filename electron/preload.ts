import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('desktop', {
  pathOf: (file: File) => webUtils.getPathForFile(file),
  savePdf: (data: Uint8Array, source: string, name: string) => ipcRenderer.invoke('pdf:save', data, source, name),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  scanFolder: (path: string) => ipcRenderer.invoke('folder:scan', path),
  pickParent: () => ipcRenderer.invoke('folder:pick-parent'),
  beginFolder: (root: string, parent: string, suffix: string) => ipcRenderer.invoke('folder:begin', root, parent, suffix),
  readInFolder: (root: string, rel: string) => ipcRenderer.invoke('folder:read', root, rel),
  writeInFolder: (dir: string, rel: string, data: Uint8Array) => ipcRenderer.invoke('folder:write', dir, rel, data),
  openFolder: (dir: string) => ipcRenderer.invoke('folder:open', dir),
  showInFolder: (path: string) => ipcRenderer.invoke('files:show', path),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings: unknown) => ipcRenderer.invoke('settings:save', settings),
  setApiKey: (key: string) => ipcRenderer.invoke('api-key:set', key),
  listModels: () => ipcRenderer.invoke('models:list'),
  openApiKeyPage: () => ipcRenderer.invoke('api-key:page'),
  findDefects: (jpegBase64: string) => ipcRenderer.invoke('gemini:find-defects', jpegBase64),
});
