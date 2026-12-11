// عامل بناء الفهرس: بياخد مسار قطعة، بيرجّع بصمتها وكلماتها.
// ⚠️ ليه worker مش نفس الـ thread: البناء في نفس الـ thread كان بيتجوّع ورا
// التحميل (كل yield بيستنى شغل التحميل)، فالقطعة كانت بتاخد ٢٠ ثانية بدل
// ثانية ونص. الـ worker بياخد كور لوحده، والبحث والتحميل ما بيتأثرش.
import { parentPort } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { createFilter, addText, toBase64, saturated, indexable } from '../src/core/fingerprint.mjs';
import { WI_MIN_COUNT } from './wordindex.mjs';

const RE = /[^\p{L}\p{N}_]+/u;

parentPort.on('message', (m) => {
  let db = null;
  try {
    db = new DatabaseSync(String(m.path), { readOnly: true });
    const fp = createFilter();
    const counts = new Map();
    for (const r of db.prepare('SELECT text FROM lines').iterate()) {
      const t = String(r.text || '');
      addText(fp, t);
      for (const tok of t.split(RE)) {
        if (!tok || !indexable(tok)) continue;
        counts.set(tok, (counts.get(tok) || 0) + 1);
      }
    }
    const words = [];
    for (const [w, c] of counts) if (c >= WI_MIN_COUNT) words.push(w);
    parentPort.postMessage({
      ok: true,
      n: m.n,
      fp: saturated(fp) ? null : toBase64(fp),
      words,
    });
  } catch (err) {
    parentPort.postMessage({ ok: false, n: m.n, error: String(err?.message || err) });
  } finally {
    try { db?.close(); } catch { /* مقفولة */ }
  }
});
