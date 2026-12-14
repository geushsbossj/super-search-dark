// خريطة «قطعة ← ملفات»: بتتسجل وقت الرفع، عشان لو أصل ضاع بعد كده نعرف
// مين كان جواه من غير تحقيق.
//
// الحكاية: ٢٢ قطعة (٤.٢ جيجا) حالتهم `starter` — الاسم والحجم مسجلين
// والبایتات مش موجودة. المانيڤست يقول القطعة وحجمها، ومفيش أي حاجة تقول
// الكتب اللي جواها، فمعرفة المحتوى بقت مستحيلة. الخريطة دي بتقفل الباب ده.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-piece-uids-'));
const store = new Map();
const download = async (name) => { if (!store.has(name)) throw new Error('مش موجود'); return store.get(name); };
const upload = async (name, buf) => { store.set(name, Buffer.from(buf)); return { asset: String(store.size), bytes: buf.length }; };

try {
  const seen = [];
  const c = createCorpus({
    dir: join(work, 'run'),
    upload,
    download,
    onManifest: async () => {},
    onPiece: async (p) => seen.push(p),
  });
  await c.load();
  await c.add('aaaa1111', 'سطر أول\nسطر تاني\nسطر تالت');
  await c.add('bbbb2222', 'سطر رابع\nسطر خامس');
  const meta = await c.close();

  ok('الخريطة اتكتبت عند الرفع', seen.length >= 1, JSON.stringify(seen.length));
  const last = seen[seen.length - 1] || {};
  ok('فيها رقم القطعة', Number(last.n) > 0, JSON.stringify(last.n));
  ok('وفيها الملفين اللي جواها', Array.isArray(last.uids) && last.uids.includes('aaaa1111') && last.uids.includes('bbbb2222'), JSON.stringify(last.uids));
  ok('وفيها الحجم الخام', Number(last.raw_bytes) > 0, JSON.stringify(last.raw_bytes));
  ok('القطعة نفسها اترفعت', Boolean(meta && meta.asset), JSON.stringify(meta));

  // قطعة تانية: ملف واحد بس — الخريطة لازم تفصل بينهم
  const seen2 = [];
  const c2 = createCorpus({ dir: join(work, 'run2'), upload, download, onManifest: async () => {}, onPiece: async (p) => seen2.push(p) });
  await c2.load();
  await c2.add('cccc3333', 'سطر واحد بس');
  await c2.close();
  const only = seen2[seen2.length - 1] || { uids: [] };
  ok('قطعة ملف واحد: الخريطة فيها ملف واحد', only && only.uids.length === 1 && only.uids[0] === 'cccc3333', JSON.stringify(only && only.uids));
  ok('ما اتسجلش فيها ملف من القطعة التانية', only && !only.uids.includes('aaaa1111'), JSON.stringify(only && only.uids));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
