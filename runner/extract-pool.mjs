// مجموعة عمّال للاستخراج: توازي حقيقي على قد أنوية الجهاز.
// كل ملف في worker لوحده، وبيرجع نفس شكل extractText.
import { Worker } from 'node:worker_threads';

const WORKER_URL = new URL('./extract-worker.mjs', import.meta.url);

export function extractInWorker(payload) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_URL);
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      worker.terminate().catch(() => {});
      fn(value);
    };
    worker.once('message', (m) => {
      if (m && m.ok) finish(resolve, m.out);
      else finish(reject, new Error(m?.error || 'الاستخراج فشل'));
    });
    worker.once('error', (err) => finish(reject, err));
    worker.postMessage(payload);
  });
}
