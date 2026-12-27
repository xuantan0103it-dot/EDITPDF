import { GoogleGenAI, Type } from '@google/genai';

const AUTO_MODELS = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-2.5-flash'];

const describeError = (err: any, model = ''): string => {
  const message = err?.message || String(err);
  if (/API_KEY_INVALID|API key not valid/i.test(message)) return 'Khóa Gemini API không hợp lệ. Mở Cấu hình để nhập lại khóa.';
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT/i.test(message)) return 'Không kết nối được tới Google Gemini. Kiểm tra Internet rồi thử lại.';
  if (/RESOURCE_EXHAUSTED|"code":\s*429/i.test(message)) return 'Khóa API đã hết hạn mức của model này. Chờ ít phút hoặc chọn model khác trong Cấu hình.';
  if (/UNAVAILABLE|"code":\s*503/i.test(message)) return 'Máy chủ Google đang quá tải. Thử lại sau ít giây.';
  if (model && /NOT_FOUND|"code":\s*404/i.test(message)) return 'Khóa API không dùng được model này. Chọn model khác trong Cấu hình.';
  return 'Gemini không trả lời được. Thử lại hoặc chọn model khác trong Cấu hình.';
};

const PROMPT = `Ảnh là một trang tài liệu hành chính đã scan và đã được làm sạch một lần. Hãy tìm các lỗi do máy scan CÒN SÓT LẠI.

Chỉ báo hai loại:
- "whiten": vạch đen, sọc đen, bóng đen sát mép giấy, vết bẩn hoặc đốm mực nằm trên nền giấy trống.
- "bridge-horizontal": đường kẻ ngang mảnh do máy scan (trắng, tím, xám) cắt ngang qua dấu mộc đỏ hoặc chữ ký.

TUYỆT ĐỐI KHÔNG báo: chữ in, chữ viết tay, chữ ký, dấu tiếng Việt, dấu câu, dòng chấm, gạch chân, đường kẻ và khung bảng, dấu mộc, hình vẽ, số trang.
Khung phải ôm sát vết lỗi và không chạm vào nội dung. Vùng "whiten" sẽ bị xóa trắng hoàn toàn, nên không chắc thì không báo.
box_2d là [ymin, xmin, ymax, xmax] theo thang 0 đến 1000. Không còn lỗi thì trả về mảng rỗng.`;

const SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      mode: { type: Type.STRING, enum: ['whiten', 'bridge-horizontal'] },
      box_2d: { type: Type.ARRAY, items: { type: Type.NUMBER } },
    },
    required: ['mode', 'box_2d'],
  },
};

export interface Region { mode: 'whiten' | 'bridge-horizontal'; x: number; y: number; width: number; height: number }

/** Vùng xóa trắng làm mất mọi thứ bên trong, nên chỉ nhận vùng nhỏ hoặc dải hẹp. */
export const toRegions = (raw: unknown): { regions: Region[]; skipped: number } => {
  const regions: Region[] = [];
  let skipped = 0;
  for (const item of Array.isArray(raw) ? raw : []) {
    const box = Array.isArray(item?.box_2d) ? item.box_2d.map(Number) : [];
    const mode = item?.mode;
    if ((mode !== 'whiten' && mode !== 'bridge-horizontal') || box.length !== 4 || !box.every(Number.isFinite)) { skipped++; continue; }
    const [y0, x0, y1, x1] = box.map((v: number) => Math.min(1, Math.max(0, v / 1000)));
    const width = x1 - x0;
    const height = y1 - y0;
    const safe = mode === 'whiten' ? Math.min(width, height) <= 0.05 : height <= 0.02;
    if (width <= 0 || height <= 0 || !safe) { skipped++; continue; }
    regions.push({ mode, x: x0, y: y0, width, height });
  }
  return { regions, skipped };
};

export async function findDefects(jpegBase64: string, apiKey: string, model: string) {
  if (!apiKey) return { error: 'Chưa có khóa Gemini API. Mở Cấu hình để nhập khóa.' };
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 90_000 } });
  let lastError: unknown;
  for (const name of model ? [model] : AUTO_MODELS) {
    try {
      const response = await ai.models.generateContent({
        model: name,
        contents: [{ inlineData: { mimeType: 'image/jpeg', data: jpegBase64 } }, { text: PROMPT }],
        config: { temperature: 0, responseMimeType: 'application/json', responseSchema: SCHEMA },
      });
      return toRegions(JSON.parse(response.text || ''));
    } catch (err) {
      lastError = err;
    }
  }
  return { error: describeError(lastError, model) };
}

export async function listModels(apiKey: string) {
  try {
    const models: { id: string; label: string }[] = [];
    for await (const m of await new GoogleGenAI({ apiKey }).models.list({ config: { pageSize: 100 } })) {
      const id = (m.name || '').replace(/^models\//, '');
      if (id.startsWith('gemini') && m.supportedActions?.includes('generateContent')) models.push({ id, label: m.displayName || id });
    }
    return { models };
  } catch (err) {
    return { error: describeError(err) };
  }
}
