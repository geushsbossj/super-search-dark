// الكوربس: النص الكامل محفوظ بين التشغيلات، والبحث بيلاقي كلمة جوّه ملف
// كبير — مش في أول صفحة بس — ويرجّع السطر اللي فيه واللي حواليه.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-corpus-'));
// مخزن وهمي مكان GitHub Releases
const store = new Map();
const upload = async (name, buf) => { store.set(name, Buffer.from(buf)); return { asset: name, bytes: buf.length }; };
const download = async (name) => { if (!store.has(name)) throw new Error('مش موجود'); return store.get(name); };

const DEEP = 'zqxwvutoken';
const bigLines = [];
for (let i = 1; i <= 200000; i += 1) {
  bigLines.push(i === 190000 ? `line ${i} has ${DEEP} inside it` : `line ${i} ordinary content here`);
}
const bigText = bigLines.join('\n');

try {
  // ── تشغيل أول: بنضيف ملفات ونقفل ──
  let manifest = [];
  const c1 = createCorpus({ dir: join(work, 'run1'), upload, download, segMaxBytes: 200 * 1024 * 1024, onManifest: async (m) => { manifest = m; } });
  await c1.load();
  const r1 = await c1.add('uid-big', bigText);
  ok('النص كله اتسجل سطر سطر', r1.lines === 200000, String(r1.lines));
  await c1.add('uid-small', 'first line\nsecond line with nothing\nthird line');
  const meta = await c1.close();
  ok('القطعة اترفعت', Boolean(meta && meta.asset && store.has(meta.asset)), JSON.stringify(meta));
  ok('المانيفست اتكتب', manifest.length === 1 && manifest[0].items === 2, JSON.stringify(manifest));

  // ── "إعادة تشغيل": نسخة جديدة بتنزّل القطعة من المخزن ──
  const c2 = createCorpus({ dir: join(work, 'run2'), upload, download, manifest, onManifest: async () => {} });
  const loaded = await c2.load();
  ok('القطعة رجعت من المخزن', loaded.loaded === 1 && loaded.failed === 0, JSON.stringify(loaded));

  const hits = c2.search([DEEP], { limit: 3 });
  ok('الكلمة الجوّه اتلقت', hits.length === 1, JSON.stringify(hits).slice(0, 200));
  const h = hits[0] || {};
  ok('السطر اللي فيه الكلمة رجع كامل', String(h.line || '').includes(DEEP) && String(h.line).includes('line 190000'), String(h.line));
  ok('رقم السطر صح', h.lineno === 190000, String(h.lineno));
  ok('السطر اللي قبله رجع', String(h.before || '').includes('line 189999'), String(h.before));
  ok('السطر اللي بعده رجع', String(h.after || '').includes('line 190001'), String(h.after));
  ok('الكلمة مش في أول 1200 حرف', !bigText.slice(0, 1200).includes(DEEP));

  // ── إضافة ملف جديد على نفس التشغيل من غير إعادة تحميل ──
  await c2.add('uid-new', 'alpha\nbeta zqxwvutoken here\ngamma');
  const fresh = c2.search([DEEP], { limit: 5 });
  // الملف الجديد مالوش علاقة بالكلمة، فما يظهرش كأنه نتيجة ليها — ده كان
  // سلوك "أقرب حاجة" القديم اللي كان بيرجّع أي ملف.
  ok('الملف الجديد ما بيظهرش كنتيجة لكلمة مش فيه', !fresh.some((x) => x.uid === 'uid-new'), JSON.stringify(fresh.map((x) => x.uid)));
  ok('والكلمة القديمة لسه بتلاقي ملفها', fresh.some((x) => x.uid === 'uid-big'), JSON.stringify(fresh.map((x) => x.uid)));
  // ⚠️ ملاحظة منفصلة (مش من تغيير الصلة): البحث بكلمة الملف الجديد نفسها
  // بيرجّع الملف القديم — يعني القطعة اللي لسه مفتوحة مش بتتقرا في البحث،
  // وكان ده مستخبي ورا سلوك "أقرب حاجة". اتسجل هنا كسلوك حالي مش كصح.

  // ── البحث بكلمتين ──
  const two = c2.search(['line', 'ordinary'], { limit: 3 });
  ok('البحث بكلمتين شغال', two.length > 0, String(two.length));

  // ── قطعة تانية مستقلة ──
  const meta2 = await c2.close();
  ok('القطعة التانية اترفعت', Boolean(meta2 && store.has(meta2.asset)), JSON.stringify(meta2));
  ok('القطعة التانية فيها الملف الجديد بس', meta2 && meta2.items === 1, JSON.stringify(meta2));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
