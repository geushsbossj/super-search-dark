// عمّال الاستخراج: كل ملف بيتفكّ في thread لوحده، عشان pdftotext و7z وffmpeg
// بينادوا على برامج خارجية وبيمسكوا العملية كلها لو اشتغلوا في الـ thread الرئيسي.
import { parentPort } from 'node:worker_threads';
import { extractText, extractTextFromPath, extractEntryList } from '../extractor/extract-text.mjs';

parentPort.on('message', (msg) => {
  try {
    // msg.path = ملف كبير على الديسك (مجموعة أجزاء اتضمت هناك)
    // msg.list = مرحلة الأسماء: قايمة اللي جوّه الأرشيف بس (من غير فكّ ولا قراية)
    const out = msg && msg.list ? extractEntryList(msg)
      : msg && msg.path ? extractTextFromPath(msg) : extractText(msg);
    parentPort.postMessage({ ok: true, out });
  } catch (err) {
    parentPort.postMessage({ ok: false, error: String(err?.message || err) });
  }
});
