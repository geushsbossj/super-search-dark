// الأرقام المحفوظة (كتب/سطور/حروف + حروف كل ملف) لازم تطابق عدّ كامل من
// الأول بالحرف، وإلا البوت بيقول رقم غلط أو بيفتكّر ملف مفهرس وهو مش مفهرس.
// وكل طريق بيغيّر القطع لازم يبطّل الأرقام المحفوظة: إضافة، إعادة بناء،
// حذف، أو قطعة تنزيلها فشل.
import { mkdtempSync, rmSync, unlinkSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-counts-'));
const dir = join(work, 'c');
const manifest = [];
const onManifest = async (m) => { manifest.length = 0; manifest.push(...m); };

const body = (tag, n) => Array.from({ length: n }, (_, i) => `${tag} سطر رقم ${i} فيه كلام كتير شوية`).join('\n');

async function fresh() {
  const c = createCorpus({ dir, manifest: manifest.slice() });
  await c.load();
  const tot = await c.totals();
  const chars = Object.fromEntries([...(await c.uidChars())].sort());
  const known = [...(await c.knownUids())].sort();
  await c.close();
  return { tot, chars, known };
}

async function hydrated(saved) {
  const c = createCorpus({ dir, manifest: manifest.slice() });
  await c.load();
  const took = c.hydrateCounts(saved);
  const out = took
    ? { tot: await c.totals(), chars: Object.fromEntries([...(await c.uidChars())].sort()), known: [...(await c.knownUids())].sort() }
    : null;
  await c.close();
  return { took, out };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

try {
  const corpus = createCorpus({ dir, segMaxBytes: 4096, onManifest, manifest: [] });
  await corpus.add('file-a', body('الف', 300));
  await corpus.add('file-b', body('ب', 500));
  await corpus.add('file-c', body('ج', 200));

  const t1 = await corpus.totals();
  await corpus.uidChars();
  const saved1 = corpus.counts();
  ok('الأرقام المحفوظة فيها عدد القطع', saved1 && saved1.pieces === corpus._segments.length, JSON.stringify(saved1 && saved1.pieces));
  const h1 = await hydrated(saved1);
  const f1 = await fresh();
  ok('المحفوظ اشتغل بدل العدّ', h1.took === true, String(h1.took));
  ok('المحفوظ = عدّ من الأول (الإجماليات)', h1.out && same(h1.out.tot, f1.tot), `${JSON.stringify(h1.out && h1.out.tot)} vs ${JSON.stringify(f1.tot)}`);
  ok('المحفوظ = عدّ من الأول (حروف كل ملف)', h1.out && same(h1.out.chars, f1.chars));
  ok('المحفوظ = عدّ من الأول (الكتب الموجودة)', h1.out && same(h1.out.known, f1.known));

  await corpus.add('file-d', body('د', 400));
  const saved2 = corpus.counts();
  ok('الإضافة غيّرت بصمة القطع', saved2.fingerprint !== saved1.fingerprint, `${saved2.fingerprint} vs ${saved1.fingerprint}`);
  const f2 = await fresh();
  ok('بعد الإضافة: الإجماليات = عدّ من الأول', same(saved2.totals, f2.tot), `${JSON.stringify(saved2.totals)} vs ${JSON.stringify(f2.tot)}`);
  ok('بعد الإضافة: حروف كل ملف = عدّ من الأول', same(Object.fromEntries(Object.entries(saved2.uidChars).sort()), f2.chars));
  ok('بعد الإضافة: عدد الكتب زاد واحد', saved2.totals.books === saved1.totals.books + 1, `${saved2.totals.books} vs ${saved1.totals.books}`);

  await corpus.add('file-a', body('الف', 350));
  const saved3 = corpus.counts();
  const f3 = await fresh();
  ok('بعد إعادة البناء: الإجماليات = عدّ من الأول', same(saved3.totals, f3.tot), `${JSON.stringify(saved3.totals)} vs ${JSON.stringify(f3.tot)}`);
  ok('بعد إعادة البناء: حروف كل ملف = عدّ من الأول', same(Object.fromEntries(Object.entries(saved3.uidChars).sort()), f3.chars));

  const files = readdirSync(dir).filter((f) => f.endsWith('.db')).sort();
  ok('فيه قطع على الديسك', files.length > 1, String(files.length));
  unlinkSync(join(dir, files[files.length - 1]));
  const h4 = await hydrated(saved3);
  ok('قطعة ناقصة: المحفوظ اترفض', h4.took === false, String(h4.took));

  const savedBad = { ...saved3, fingerprint: 'x' };
  const h5 = await hydrated(savedBad);
  ok('بصمة مختلفة: المحفوظ اترفض', h5.took === false, String(h5.took));

  const h6 = await hydrated({ ...saved3, trusted: false });
  ok('محفوظ مش موثوق: اترفض', h6.took === false, String(h6.took));

  const h7 = await hydrated(null);
  ok('مفيش محفوظ: عدّ من الأول', h7.took === false, String(h7.took));

  // ⚠️ العدّ الناقص ما يستبدلش الرقم السليم: قطعة في المانيڤست ما اتقريتش
  // (تنزيل فشل) معناها المجموع أقل من الحقيقة. الرقم اللي بيتقال للمالك لازم
  // يفضل آخر رقم كامل، والعدّ الناقص ما يتحفظش مكانه.
  const c2 = createCorpus({ dir, manifest: manifest.slice() });
  await c2.load();
  const tookPartial = c2.hydrateCounts(saved3);
  const tot2 = await c2.totals();
  ok('قطعة ناقصة: المحفوظ اترفض (بصمة/عدد قطع)', tookPartial === false, String(tookPartial));
  ok('قطعة ناقصة: الرقم رجع آخر رقم سليم', Number(tot2.lines) === Number(saved3.totals.lines), `${tot2.lines} vs ${saved3.totals.lines}`);
  ok('قطعة ناقصة: معلّم إنه ناقص', tot2.partial === true && Number(tot2.missingPieces) >= 1, JSON.stringify(tot2));
  ok('قطعة ناقصة: العدّ الناقص ما بيتحفظش', c2.counts() === null, String(c2.counts()));
  const tot3 = await c2.totals();
  ok('قطعة ناقصة: الرقم ثابت على الاستدعاء التاني', Number(tot3.lines) === Number(tot2.lines), `${tot3.lines} vs ${tot2.lines}`);
  await c2.close();
} catch (err) {
  fail += 1;
  console.log(`  FAIL  استثناء: ${String((err && err.stack) || err).split('\n').slice(0, 4).join(' | ')}`);
} finally {
  try { rmSync(work, { recursive: true, force: true }); } catch { /* مش مهم */ }
}

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
