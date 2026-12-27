import type { repairRasterImage } from './imageRepair';

type Args = Parameters<typeof repairRasterImage>;
type Result = ReturnType<typeof repairRasterImage>;
interface Job { args: Args; resolve: (r: Result) => void; reject: (e: Error) => void }

/** Số trang sửa cùng lúc. Chừa lại một nhân cho giao diện, tối đa 4 để không tốn quá nhiều bộ nhớ. */
export const POOL_SIZE = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));

const idle: Worker[] = [];
const queue: Job[] = [];
let created = 0;

const pump = () => {
  while (queue.length && (idle.length || created < POOL_SIZE)) {
    const worker = idle.pop() ?? (created++, new Worker(new URL('./repair.worker.ts', import.meta.url), { type: 'module' }));
    const job = queue.shift()!;
    worker.onmessage = (e: MessageEvent<{ result?: Result; error?: string }>) => {
      idle.push(worker);
      if (e.data.result) job.resolve(e.data.result);
      else job.reject(new Error(e.data.error));
      pump();
    };
    worker.onerror = () => {
      worker.terminate();
      created--;
      job.reject(new Error('Không đủ bộ nhớ hoặc lỗi khi sửa ảnh trang.'));
      pump();
    };
    worker.postMessage({ args: job.args });
  }
};

/** Như repairRasterImage nhưng chạy ở luồng riêng, nên cửa sổ không bị đơ và nhiều trang chạy cùng lúc. */
export const repairInWorker = (...args: Args): Promise<Result> =>
  new Promise((resolve, reject) => {
    queue.push({ args, resolve, reject });
    pump();
  });
