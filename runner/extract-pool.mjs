// مجموعة عمّال دائمة للاستخراج: بنفتح الـ workers مرة واحدة وبنغذّيهم شغل.
// كل ملف في worker لوحده، عشان pdftotext و7z وffmpeg بيمسكوا الـ thread
// اللي بيشغلوا فيه، فالتوازي الحقيقي محتاج threads مش استدعاءات متزامنة.
import { Worker } from 'node:worker_threads';

const WORKER_URL = new URL('./extract-worker.mjs', import.meta.url);

export function createExtractPool(size = 4) {
  const workers = [];
  const idle = [];
  const queue = [];
  let closed = false;

  const make = () => {
    const w = new Worker(WORKER_URL);
    w.on('message', (m) => {
      const cb = w._cb;
      w._cb = null;
      if (cb) cb(m);
    });
    w.on('error', (err) => {
      const cb = w._cb;
      w._cb = null;
      if (cb) cb({ ok: false, error: String(err?.message || err) });
    });
    return w;
  };

  for (let i = 0; i < Math.max(1, size); i += 1) {
    const w = make();
    workers.push(w);
    idle.push(w);
  }

  function pump() {
    while (!closed && idle.length && queue.length) {
      const w = idle.pop();
      const task = queue.shift();
      w._cb = (m) => {
        idle.push(w);
        if (m && m.ok) task.resolve(m.out);
        else task.reject(new Error(m?.error || 'الاستخراج فشل'));
        pump();
      };
      w.postMessage(task.payload);
    }
  }

  return {
    size: workers.length,
    run(payload) {
      return new Promise((resolve, reject) => {
        queue.push({ payload, resolve, reject });
        pump();
      });
    },
    close() {
      closed = true;
      for (const w of workers) w.terminate().catch(() => {});
    },
  };
}

// نسخة واحدة مشتركة بتتفتح أول مرة بس (عشان ما ندفعش تكلفة الفتح مع كل ملف)
let shared = null;
export function extractInWorker(payload, size) {
  if (!shared) shared = createExtractPool(size || 4);
  return shared.run(payload);
}
