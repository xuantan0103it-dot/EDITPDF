import React, { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, Settings, X } from 'lucide-react';
import { FACTORY_SETTINGS, type SavedSettings } from '../lib/settings';
import { RepairOptionFields } from './RepairOptionFields';

export type SettingsTab = 'gemini' | 'edit';

interface SettingsDialogProps {
  tab: SettingsTab;
  hasKey: boolean;
  settings: SavedSettings;
  onClose: () => void;
  onSaved: (settings: SavedSettings) => void;
}

const field = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm';
const plain =
  'inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap';

export const SettingsDialog: React.FC<SettingsDialogProps> = ({ tab: initialTab, hasKey, settings, onClose, onSaved }) => {
  const [tab, setTab] = useState(initialTab);
  const [draft, setDraft] = useState(settings);
  const [key, setKey] = useState('');
  const [keyStored, setKeyStored] = useState(hasKey);
  const [models, setModels] = useState<{ id: string; label: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const set = (patch: Partial<SavedSettings>) => setDraft((d) => ({ ...d, ...patch }));

  const loadModels = async () => {
    setLoading(true);
    setError('');
    const result = await window.desktop.listModels();
    setLoading(false);
    if (result.models) setModels(result.models);
    else setError(result.error || 'Không tải được danh sách model.');
  };

  useEffect(() => {
    if (hasKey) loadModels();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const storeKey = async () => {
    if (!key.trim()) return;
    await window.desktop.setApiKey(key);
    setKey('');
    setKeyStored(true);
  };

  const fetchModels = async () => {
    try {
      await storeKey();
      await loadModels();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lưu được khóa API.');
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await storeKey();
      const next = { ...draft, suffix: draft.suffix.trimEnd() || FACTORY_SETTINGS.suffix };
      await window.desktop.saveSettings(next);
      onSaved(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không lưu được cấu hình.');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4" onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Cấu hình"
        onSubmit={save}
        onClick={(e) => e.stopPropagation()}
        className="bg-white border border-slate-200 rounded-lg max-w-xl w-full max-h-[88vh] flex flex-col shadow-xl"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 className="flex items-center gap-2.5 text-base font-semibold text-slate-900">
            <Settings className="w-5 h-5 text-blue-700" /> Cấu hình
          </h2>
          <button type="button" onClick={onClose} aria-label="Đóng" className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div role="tablist" className="flex gap-6 px-6 border-b border-slate-200 text-sm font-medium">
          {([['gemini', 'API Gemini'], ['edit', 'Chỉnh sửa']] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={`py-3 -mb-px border-b-2 ${tab === id ? 'border-blue-700 text-slate-900' : 'border-transparent text-slate-600 hover:text-slate-900'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="overflow-y-auto p-6 space-y-5 text-sm">
          {tab === 'gemini' ? (
            <>
              <p className="text-slate-600 leading-relaxed">
                Gemini chỉ dùng cho nút <strong>Nhờ Gemini tìm lỗi</strong>. Mỗi lần bấm, ảnh trang đang xem được gửi tới
                Google. Các chức năng khác chạy trên máy và không cần khóa.
              </p>
              <div>
                <label htmlFor="api-key" className="mb-1 block font-medium text-slate-900">Khóa Gemini API</label>
                <input
                  id="api-key"
                  type="password"
                  autoFocus
                  autoComplete="off"
                  placeholder={keyStored ? 'Đã lưu. Nhập khóa mới nếu muốn thay' : 'Dán khóa API vào đây'}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                  className={field}
                />
                <div className="mt-2 flex items-center justify-between gap-4 text-slate-500">
                  <span>Khóa được Windows mã hóa và chỉ lưu trên máy này.</span>
                  <button type="button" onClick={() => window.desktop.openApiKeyPage()} className="inline-flex shrink-0 items-center gap-1 text-blue-700 hover:underline">
                    Lấy khóa <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="model" className="mb-1 block font-medium text-slate-900">Model Gemini</label>
                <div className="flex gap-2">
                  <select id="model" value={draft.model} onChange={(e) => set({ model: e.target.value })} className={field + ' min-w-0 flex-1'}>
                    <option value="">Tự động</option>
                    {draft.model && !models.some((m) => m.id === draft.model) && <option value={draft.model}>{draft.model}</option>}
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>{m.label === m.id ? m.id : `${m.label} (${m.id})`}</option>
                    ))}
                  </select>
                  <button type="button" onClick={fetchModels} disabled={loading || (!keyStored && !key.trim())} className={plain}>
                    <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} /> Tải danh sách
                  </button>
                </div>
                <p className="mt-2 text-slate-500">
                  {models.length > 0 ? `Khóa này dùng được ${models.length} model Gemini.` : 'Danh sách lấy trực tiếp từ Google theo khóa của bạn.'}
                </p>
              </div>
            </>
          ) : (
            <>
              <section className="space-y-3">
                <h3 className="font-semibold text-slate-900">Tùy chọn sửa lỗi mặc định</h3>
                <p className="text-slate-500">Dùng mỗi khi mở ứng dụng và khi bấm Mặc định ở thanh bên. Lưu xong sẽ áp dụng cả cho file đang mở.</p>
                <RepairOptionFields options={draft.options} onChange={(patch) => setDraft((d) => ({ ...d, options: { ...d.options, ...patch } }))} />
              </section>
              <section className="space-y-4 border-t border-slate-200 pt-5">
                <h3 className="font-semibold text-slate-900">Lưu file</h3>
                <div>
                  <label htmlFor="save-mode" className="mb-1 block font-medium text-slate-900">Nơi lưu PDF đã sửa</label>
                  <select id="save-mode" value={draft.saveMode} onChange={(e) => set({ saveMode: e.target.value as SavedSettings['saveMode'] })} className={field}>
                    <option value="ask">Hỏi nơi lưu mỗi lần</option>
                    <option value="beside">Lưu ngay cạnh file gốc</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="suffix" className="mb-1 block font-medium text-slate-900">Thêm vào sau tên file</label>
                  <input id="suffix" value={draft.suffix} maxLength={40} onChange={(e) => set({ suffix: e.target.value.replace(/[<>:"/\\|?*]/g, '') })} className={field} />
                  <p className="mt-1 text-slate-500">Ví dụ: hồ sơ{draft.suffix.trimEnd() || FACTORY_SETTINGS.suffix}.pdf</p>
                </div>
                <div>
                  <label htmlFor="jpeg-quality" className="mb-1 flex justify-between font-medium text-slate-900">
                    Chất lượng ảnh JPEG khi ghi lại
                    <span className="font-mono tabular-nums">{draft.jpegQuality}%</span>
                  </label>
                  <input id="jpeg-quality" type="range" min={60} max={100} step={1} value={draft.jpegQuality} onChange={(e) => set({ jpegQuality: Number(e.target.value) })} className="w-full accent-blue-700" />
                  <p className="mt-1 text-slate-500">Càng cao ảnh càng rõ và file càng nặng. Chỉ ảnh hưởng tới trang có sửa.</p>
                </div>
              </section>
              <button type="button" onClick={() => setDraft({ ...FACTORY_SETTINGS, model: draft.model })} className="font-medium text-blue-700 hover:text-blue-800">
                Khôi phục cấu hình gốc
              </button>
            </>
          )}
          {error && <p role="alert" className="text-red-700">{error}</p>}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end gap-2 rounded-b-lg">
          <button type="button" onClick={onClose} className={plain}>Hủy</button>
          <button type="submit" className="px-4 py-2 text-sm font-semibold text-white bg-blue-700 rounded-md hover:bg-blue-800">Lưu cấu hình</button>
        </div>
      </form>
    </div>
  );
};
