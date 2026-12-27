import React, { useEffect, useRef, useState } from 'react';
import { FolderInput, FolderOpen, Play, RefreshCw, SlidersHorizontal, Square } from 'lucide-react';
import { RepairOptionFields } from './RepairOptionFields';
import { inspectPdfStructure, processPdfFile } from '../lib/pdfProcessor';
import { POOL_SIZE } from '../lib/repairPool';
import type { SavedSettings } from '../lib/settings';
import { celebrate } from '../themes/fireworks';
import type { RepairOptions } from '../types/pdfRepair';

type Status = 'wait' | 'run' | 'fixed' | 'clean' | 'error';
interface Row { rel: string; size: number; checked: boolean; status: Status; note: string }
export interface ScannedFolder { root: string; files: { rel: string; size: number }[]; unreadable: number }

class Stopped extends Error {}

interface Props {
  hidden: boolean;
  folder: ScannedFolder | null;
  options: RepairOptions;
  settings: SavedSettings;
  onOptions: (patch: Partial<RepairOptions>) => void;
  onDefaults: () => void;
  onPick: () => void;
  onRunning: (running: boolean) => void;
  onOpenFile: (rel: string, root: string) => void;
}

const button =
  'inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap';
const megabytes = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
const LABEL: Record<Status, string> = { wait: 'Chờ', run: 'Đang xử lý', fixed: 'Đã sửa', clean: 'Không có lỗi', error: 'Lỗi' };
const TONE: Record<Status, string> = { wait: 'text-slate-500', run: 'text-blue-700', fixed: 'text-emerald-700', clean: 'text-slate-600', error: 'text-red-700' };

export const FolderBatch: React.FC<Props> = ({ hidden, folder, options, settings, onOptions, onDefaults, onPick, onRunning, onOpenFile }) => {
  const [rows, setRows] = useState<Row[]>([]);
  const [parent, setParent] = useState(''); // rỗng: cạnh thư mục gốc
  const [outDir, setOutDir] = useState('');
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null);
  const [usedOptions, setUsedOptions] = useState('');
  const stop = useRef(false);

  useEffect(() => {
    if (!folder) return;
    // Bỏ chọn sẵn những file do chính ứng dụng tạo ra ở lần chạy trước.
    const made = (rel: string) => rel.split(/[\\/]/).some((part) => part.replace(/( \(\d+\))?(\.pdf)?$/i, '').endsWith(settings.suffix));
    setRows(folder.files.map((f) => ({ ...f, checked: !made(f.rel), status: 'wait', note: made(f.rel) ? 'File đã sửa lần trước' : '' })));
    setParent('');
    setOutDir('');
    setUsedOptions('');
    setMessage(folder.unreadable ? { text: `Có ${folder.unreadable} thư mục con không mở được nên đã bỏ qua.`, bad: true } : null);
  }, [folder]);

  // Đóng cửa sổ giữa chừng thì hỏi lại.
  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const patch = (rel: string, change: Partial<Row>) => setRows((list) => list.map((r) => (r.rel === rel ? { ...r, ...change } : r)));

  const chosen = rows.filter((r) => r.checked);
  const waiting = chosen.filter((r) => r.status === 'wait');
  const failed = chosen.filter((r) => r.status === 'error');
  const finished = chosen.filter((r) => r.status === 'fixed' || r.status === 'clean');
  const signature = JSON.stringify([options, settings.jpegQuality]);
  const changed = outDir !== '' && signature !== usedOptions;
  const again = changed || (waiting.length === 0 && failed.length === 0);
  const startLabel = !outDir
    ? `Bắt đầu (${chosen.length} file)`
    : changed
      ? 'Chạy lại với tùy chọn mới'
      : waiting.length
        ? `Tiếp tục (${waiting.length + failed.length} file)`
        : failed.length
          ? `Thử lại ${failed.length} file lỗi`
          : 'Chạy lại từ đầu';

  const start = async () => {
    if (!folder || !chosen.length) return;
    const fresh = !outDir || again;
    const targets = fresh ? chosen : [...waiting, ...failed];
    setMessage(null);
    let dir = outDir;
    if (fresh) {
      const made = await window.desktop.beginFolder(folder.root, parent, settings.suffix);
      if (!made.dir) {
        setMessage({ text: made.error || 'Không tạo được thư mục kết quả.', bad: true });
        return;
      }
      dir = made.dir;
      setOutDir(dir);
      setUsedOptions(signature);
    }
    const names = new Set(targets.map((r) => r.rel));
    setRows((list) => list.map((r) => (names.has(r.rel) || fresh ? { ...r, status: 'wait', note: names.has(r.rel) ? '' : r.note } : r)));
    stop.current = false;
    setRunning(true);
    onRunning(true);

    let good = 0;
    let bad = 0;
    const queue = [...targets];
    const work = async () => {
      for (let row = queue.shift(); row && !stop.current; row = queue.shift()) {
        const { rel } = row;
        patch(rel, { status: 'run', note: 'Đang mở' });
        try {
          const bytes = await window.desktop.readInFolder(folder.root, rel);
          await inspectPdfStructure(bytes, rel); // báo lỗi rõ với file hỏng hoặc bị khóa
          const { repairedBytes, reports } = await processPdfFile(
            bytes,
            rel,
            options,
            [],
            {},
            (p) => {
              if (stop.current) throw new Stopped();
              patch(rel, { note: p.stage === 'repairing' ? `Trang ${p.currentPage}/${p.totalPages}` : 'Đang ghi file' });
            },
            settings.jpegQuality / 100
          );
          const fixed = reports.filter((r) => r.modified).length;
          // Không trang nào phải sửa thì chép nguyên file gốc.
          const saved = await window.desktop.writeInFolder(dir, rel, fixed ? repairedBytes : bytes);
          if (saved.error) throw new Error(saved.error);
          good++;
          patch(rel, fixed ? { status: 'fixed', note: `${fixed}/${reports.length} trang` } : { status: 'clean', note: 'Đã chép nguyên file' });
        } catch (err) {
          if (err instanceof Stopped) {
            patch(rel, { status: 'wait', note: '' });
          } else {
            bad++;
            const text = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : 'Không xử lý được file này.';
            patch(rel, { status: 'error', note: text });
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(POOL_SIZE, targets.length) }, work));

    setRunning(false);
    setStopping(false);
    onRunning(false);
    if (stop.current) {
      setMessage({ text: `Đã dừng. Xong ${good} file, bấm Tiếp tục để làm nốt.` });
    } else {
      setMessage({ text: bad ? `Xong ${good} file, ${bad} file lỗi. File lỗi không có trong thư mục kết quả.` : `Đã xử lý xong ${good} file.`, bad: bad > 0 });
      if (good) celebrate();
    }
  };

  const allChecked = rows.length > 0 && chosen.length === rows.length;
  const done = finished.length + failed.length;

  if (!folder) {
    return (
      <main hidden={hidden} className="flex-1 max-w-5xl w-full mx-auto px-6 py-10">
        <div className="bg-white border-2 border-dashed border-slate-300 rounded-lg p-12 text-center">
          <FolderInput className="w-10 h-10 mx-auto mb-4 text-slate-600" />
          <p className="text-base font-semibold text-slate-900">Kéo thả một thư mục vào đây hoặc bấm để chọn</p>
          <p className="text-sm text-slate-500 mt-1.5">Lấy mọi file PDF, kể cả trong thư mục con. File gốc không bị thay đổi.</p>
          <button type="button" onClick={onPick} className="mt-6 inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800">
            <FolderOpen className="w-4 h-4" /> Chọn thư mục
          </button>
        </div>
      </main>
    );
  }

  return (
    <div hidden={hidden} className={hidden ? '' : 'flex-1 flex flex-col lg:flex-row min-h-0'}>
      <section aria-label="Tùy chọn cho thư mục" className="w-full lg:w-[296px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-slate-600" /> Tùy chọn sửa lỗi
          </h2>
          <button type="button" disabled={running} onClick={onDefaults} className="text-xs font-medium text-blue-700 hover:text-blue-800 disabled:opacity-50">Mặc định</button>
        </div>
        <fieldset disabled={running} className="disabled:opacity-60">
          <RepairOptionFields options={options} onChange={onOptions} />
        </fieldset>
      </section>

      <main className="flex-1 min-w-0 p-4 lg:p-6 space-y-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <dl className="min-w-0 flex-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-slate-500">Thư mục</dt>
              <dd className="font-medium text-slate-900 break-all">{folder.root}</dd>
              <dt className="text-slate-500">Lưu vào</dt>
              <dd className="text-slate-700 break-all">
                {outDir && !(changed || running) ? outDir : outDir && running ? outDir : `Thư mục mới có đuôi "${settings.suffix}" ${parent ? `trong ${parent}` : 'cạnh thư mục gốc'}`}
              </dd>
            </dl>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={running} onClick={onPick} className={button}><FolderOpen className="w-4 h-4" /> Đổi thư mục</button>
              <button
                type="button"
                disabled={running}
                onClick={async () => {
                  const picked = await window.desktop.pickParent();
                  if (!picked) return;
                  setParent(picked);
                  // Nơi lưu mới thì làm lại từ đầu để kết quả không nằm ở hai chỗ.
                  setOutDir('');
                  setRows((list) => list.map((r) => ({ ...r, status: 'wait', note: '' })));
                }}
                className={button}
              >
                Đổi nơi lưu
              </button>
              {outDir && <button type="button" onClick={() => window.desktop.openFolder(outDir)} className={button}>Mở kết quả</button>}
              {running ? (
                <button type="button" disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 whitespace-nowrap">
                  <Square className="w-4 h-4" /> {stopping ? 'Đang dừng...' : 'Dừng'}
                </button>
              ) : (
                <button type="button" disabled={!chosen.length} onClick={start} className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap">
                  <Play className="w-4 h-4" /> {startLabel}
                </button>
              )}
            </div>
          </div>
          {(running || done > 0) && (
            <div className="flex items-center gap-3">
              <div role="progressbar" aria-label="Tiến độ" aria-valuemin={0} aria-valuemax={chosen.length} aria-valuenow={done} className="h-2 flex-1 rounded-full bg-slate-200 overflow-hidden">
                <div className="h-full bg-blue-700 transition-[width]" style={{ width: `${(100 * done) / Math.max(1, chosen.length)}%` }} />
              </div>
              <span className="font-mono text-xs tabular-nums text-slate-700">{done}/{chosen.length} file</span>
            </div>
          )}
          {message && <p role={message.bad ? 'alert' : 'status'} className={message.bad ? 'text-red-700' : 'text-emerald-700'}>{message.text}</p>}
        </div>

        {rows.length === 0 ? (
          <p className="bg-white border border-slate-200 rounded-lg p-8 text-center text-sm text-slate-600">Thư mục này không có file PDF nào.</p>
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full table-fixed text-sm">
              <thead className="bg-slate-100 text-left text-xs text-slate-600">
                <tr>
                  <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Chọn tất cả" disabled={running} checked={allChecked} onChange={() => setRows((list) => list.map((r) => ({ ...r, checked: !allChecked })))} /></th>
                  <th className="px-2 py-2 font-semibold">File PDF ({rows.length})</th>
                  <th className="w-24 px-2 py-2 text-right font-semibold">Dung lượng</th>
                  <th className="w-[34%] px-4 py-2 font-semibold">Trạng thái</th>
                  <th className="w-24 px-2 py-2"><span className="sr-only">Xem</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map((r) => (
                  <tr key={r.rel} className={r.checked ? '' : 'text-slate-400'}>
                    <td className="px-3 py-2"><input type="checkbox" aria-label={`Chọn ${r.rel}`} disabled={running} checked={r.checked} onChange={() => patch(r.rel, { checked: !r.checked })} /></td>
                    <td className="px-2 py-2 break-words">{r.rel}</td>
                    <td className="px-2 py-2 text-right font-mono text-xs tabular-nums">{megabytes(r.size)}</td>
                    <td className="px-4 py-2">
                      <span className={`inline-flex items-center gap-1.5 font-medium ${TONE[r.status]}`}>
                        {r.status === 'run' && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                        {r.checked || r.status !== 'wait' ? LABEL[r.status] : 'Không chọn'}
                      </span>
                      {r.note && <span className="ml-2 text-xs text-slate-600">{r.note}</span>}
                    </td>
                    <td className="px-2 py-2 text-right"><button type="button" onClick={() => onOpenFile(r.rel, folder.root)} title="Mở file này trong trình sửa" className="text-xs font-medium text-blue-700 hover:underline">Mở xem</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  );
};
