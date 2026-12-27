import { repairRasterImage } from './imageRepair';

self.onmessage = (e: MessageEvent<{ args: Parameters<typeof repairRasterImage> }>) => {
  const { args } = e.data;
  try {
    const result = repairRasterImage(...args);
    postMessage({ result });
  } catch (err) {
    postMessage({ error: err instanceof Error ? err.message : 'Lỗi khi sửa ảnh trang.' });
  }
};
