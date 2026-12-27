import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, safeStorage, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { findDefects, listModels } from './gemini';

const API_KEY_PAGE = 'https://aistudio.google.com/apikey';
const ORIGIN = 'app://docfix';
const rendererDir = path.join(__dirname, '../renderer');
const userFile = (name: string) => path.join(app.getPath('userData'), name);
let mainWindow: BrowserWindow | null = null;

// Giao diện chạy trên app:// thay vì file:// để pdf.js nạp được worker, wasm và ảnh mẫu như trên web.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2',
};
const serveRenderer = async (request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  const file = path.join(rendererDir, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(rendererDir + path.sep)) return new Response(null, { status: 403 });
  try {
    const data = await fs.promises.readFile(file);
    return new Response(new Uint8Array(data), { headers: { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' } });
  } catch {
    return new Response(null, { status: 404 });
  }
};

// Khóa API được Windows mã hóa theo tài khoản người dùng và không bao giờ gửi lại cho giao diện.
const readApiKey = (): string => {
  try {
    return safeStorage.decryptString(fs.readFileSync(userFile('api-key.bin')));
  } catch {
    return process.env.GEMINI_API_KEY || '';
  }
};
const readSettings = (): any => {
  try {
    return JSON.parse(fs.readFileSync(userFile('settings.json'), 'utf8')) || {};
  } catch {
    return {};
  }
};
const writeAtomic = (file: string, data: string | Uint8Array) => {
  fs.writeFileSync(`${file}.tmp`, data);
  fs.renameSync(`${file}.tmp`, file);
};

const handle = (channel: string, fn: (...args: any[]) => unknown) => {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('Yêu cầu không hợp lệ');
    return fn(...args);
  });
};

handle('settings:get', () => ({ hasKey: readApiKey() !== '', settings: readSettings() }));
handle('settings:save', (settings) => writeAtomic(userFile('settings.json'), JSON.stringify(settings)));
handle('api-key:set', (key: string) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows không hỗ trợ mã hóa khóa API trên máy này.');
  writeAtomic(userFile('api-key.bin'), safeStorage.encryptString(String(key).trim()));
});
handle('api-key:page', () => shell.openExternal(API_KEY_PAGE));
handle('models:list', () => listModels(readApiKey()));
handle('gemini:find-defects', (jpeg: string) => findDefects(jpeg, readApiKey(), readSettings().model || ''));
handle('files:show', (file: string) => shell.showItemInFolder(file));

const samePath = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

handle('pdf:save', async (data: Uint8Array, source: string, name: string) => {
  const fileName = name.replace(/[<>:"/\\|?*]/g, '_');
  const folder = source ? path.dirname(source) : app.getPath('documents');
  let target = path.join(folder, fileName);
  if (source && readSettings().saveMode === 'beside') {
    const base = target.replace(/\.pdf$/i, '');
    for (let n = 2; fs.existsSync(target); n++) target = `${base} (${n}).pdf`;
  } else {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow!, {
      title: 'Lưu PDF đã sửa', defaultPath: target, filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return { saved: false };
    target = filePath;
  }
  if (source && samePath(target, source)) return { saved: false, error: 'Không ghi đè lên file gốc. Hãy chọn tên khác.' };
  try {
    writeAtomic(target, data);
    return { saved: true, filePath: target };
  } catch (err: any) {
    fs.rmSync(`${target}.tmp`, { force: true });
    const busy = err?.code === 'EBUSY' || err?.code === 'EPERM';
    return { saved: false, error: busy ? `Không ghi được "${path.basename(target)}". Hãy đóng file này rồi thử lại.` : `Không ghi được file: ${err?.message}` };
  }
});

// Xử lý cả thư mục: chỉ đọc trong thư mục đã chọn và chỉ ghi vào thư mục kết quả do ứng dụng tạo.
const sources = new Set<string>();
const outputs = new Set<string>();
const inside = (known: Set<string>, dir: string, rel: string) => {
  const file = path.resolve(dir, rel);
  if (!known.has(dir) || !file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)) throw new Error('File nằm ngoài thư mục đã chọn.');
  return file;
};
const scanFolder = async (dir: string) => {
  const root = path.resolve(dir);
  if (!(await fs.promises.stat(root).catch(() => null))?.isDirectory()) return null;
  const files: { rel: string; size: number }[] = [];
  let unreadable = 0;
  const walk = async (folder: string): Promise<void> => {
    const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => { unreadable++; return []; });
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (!/^(\$|System Volume Information$)/i.test(entry.name)) await walk(full);
      } else if (entry.isFile() && /\.pdf$/i.test(entry.name)) {
        const info = await fs.promises.stat(full).catch(() => null);
        files.push({ rel: path.relative(root, full), size: info?.size ?? 0 });
      }
    }
  };
  await walk(root);
  files.sort((a, b) => a.rel.localeCompare(b.rel, 'vi', { numeric: true }));
  sources.add(root);
  return { root, files, unreadable };
};
const pickDirectory = async (title: string): Promise<string> => {
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow!, { title, properties: ['openDirectory', 'createDirectory'] });
  return canceled ? '' : filePaths[0] || '';
};
handle('folder:pick', async () => {
  const dir = await pickDirectory('Chọn thư mục chứa file PDF');
  return dir ? scanFolder(dir) : null;
});
handle('folder:scan', (dir: string) => scanFolder(dir));
handle('folder:pick-parent', () => pickDirectory('Chọn nơi đặt thư mục kết quả'));
handle('folder:begin', (root: string, parent: string, suffix: string) => {
  const base = path.join(parent || path.dirname(root), (path.basename(root) || 'PDF') + suffix.replace(/[<>:"/\\|?*]/g, '_'));
  for (let n = 1; n < 1000; n++) {
    const dir = n === 1 ? base : `${base} (${n})`;
    try {
      fs.mkdirSync(dir);
      outputs.add(dir);
      return { dir };
    } catch (err: any) {
      if (err?.code !== 'EEXIST') return { error: `Không tạo được thư mục "${dir}". Hãy bấm Đổi nơi lưu để chọn chỗ khác.` };
    }
  }
  return { error: 'Đã có quá nhiều thư mục kết quả ở đây. Hãy chọn nơi lưu khác.' };
});
handle('folder:read', async (root: string, rel: string) => {
  const file = inside(sources, root, rel);
  try {
    return new Uint8Array(await fs.promises.readFile(file));
  } catch {
    throw new Error('Không đọc được file. Kiểm tra xem file còn ở chỗ cũ không.');
  }
});
handle('folder:write', async (dir: string, rel: string, data: Uint8Array) => {
  const file = inside(outputs, dir, rel);
  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(`${file}.tmp`, data);
    await fs.promises.rename(`${file}.tmp`, file);
    return {};
  } catch (err: any) {
    await fs.promises.rm(`${file}.tmp`, { force: true }).catch(() => {});
    return { error: err?.code === 'ENOSPC' ? 'Ổ đĩa đã đầy, không ghi được file.' : `Không ghi được file kết quả (${err?.code || 'lỗi không rõ'}).` };
  }
});
handle('folder:open', (dir: string) => { if (outputs.has(dir)) return shell.openPath(dir).then(() => undefined); });

const createWindow = () => {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // thu nhỏ cửa sổ thì vẫn xử lý tiếp
    },
  });
  const { webContents } = mainWindow;
  mainWindow.once('ready-to-show', () => { mainWindow?.maximize(); });
  mainWindow.on('closed', () => { mainWindow = null; });
  // Thả nhầm tệp ra ngoài vùng tải lên không được làm cửa sổ chuyển trang.
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow!, {
      type: 'question', message: 'Đang xử lý thư mục. Đóng ứng dụng sẽ dừng lại giữa chừng.', buttons: ['Tiếp tục xử lý', 'Đóng ứng dụng'], defaultId: 0, cancelId: 0,
    });
    if (choice === 1) event.preventDefault(); // cho phép đóng
  });
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('context-menu', (_event, params) => {
    if (params.isEditable) {
      Menu.buildFromTemplate([{ role: 'cut', label: 'Cắt' }, { role: 'copy', label: 'Sao chép' }, { role: 'paste', label: 'Dán' }]).popup();
    } else if (params.selectionText) {
      Menu.buildFromTemplate([{ role: 'copy', label: 'Sao chép' }]).popup();
    }
  });
  mainWindow.loadURL(`${ORIGIN}/`);
};

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  app.whenReady().then(() => {
    protocol.handle('app', serveRenderer);
    Menu.setApplicationMenu(null);
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
}
