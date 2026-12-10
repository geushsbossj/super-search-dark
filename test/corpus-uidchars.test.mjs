// الكاش بتاع حروف كل ملف لازم يطابق عدّ كامل من الأول — بالحرف.
// لو الكاش بيغلط، البوت ممكن يفتكر ملف مفهرس وهو مش مفهرس (أو العكس)،
// وده أسوأ من إنه يبقى بطيء.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-uidchars-'));
const dir = join(work, 'c');
const manifest = [];
const onManifest = async (m) => { manifest.length = 0; manifest.push(...m); };

// عدّ كامل من الأول: نسخة كوربس تانية بتفتح نفس القطع من نفس المانيڤست.
async function freshCounts() {
  const c = createCorpus({ dir, manifest: manifest.slice() });
  await c.load();
  const chars = await c.uidChars();
  const tot = await c.totals();
  const known = await c.knownUids();
  await c.close();
  return { chars: Object.fromEntries([...chars].sort()), tot, known: [...known].sort() };
}

const body = (tag, n) => Array.from({ length: n }, (_, i) => `${tag} سطر رقم ${i} فيه كلام`).join('\n');

try {
  const corpus = createCorpus({ dir, segMaxBytes: 4096, onManifest, manifest: [] });
  await corpus.add('file-a', body('الف', 300));
  await corpus.add('file-b', body('ب', 500));
  await corpus.add('file-c', body('ج', 200));

  // 1) أول عدّ كامل، وبعده إضافات على الكاش
  const first = Object.fromEntries([...(await corpus.uidChars())].sort());
  const fresh1 = await freshCounts();
  ok('أول عدّ = عدّ من الأول', JSON.stringify(first) === JSON.stringify(fresh1.chars), `${JSON.stringify(first)} vs ${JSON.stringify(fresh1.chars)}`);

  await corpus.add('file-d', body('د', 400));
  await corpus.add('file-a', body('الف', 350)); // إعادة بناء نفس الملف

  const cached = Object.fromEntries([...(await corpus.uidChars())].sort());
  const fresh2 = await freshCounts();
  ok('بعد الإضافة الكاش = عدّ من الأول', JSON.stringify(cached) === JSON.stringify(fresh2.chars), `${JSON.stringify(cached)} vs ${JSON.stringify(fresh2.chars)}`);
  ok('الملف اللي اتعاد بناؤه عدده اتزوّد مش اتصفّر', cached['file-a'] > first['file-a'], `${cached['file-a']} vs ${first['file-a']}`);

  // 2) totals و knownUids برضه
  const tot = await corpus.totals();
  ok('totals = العدّ من الأول', JSON.stringify(tot) === JSON.stringify(fresh2.tot), `${JSON.stringify(tot)} vs ${JSON.stringify(fresh2.tot)}`);
  const known = (await corpus.knownUids()).size;
  ok('knownUids = العدّ من الأول', known === fresh2.known.length, `${known} vs ${fresh2.known.length}`);

  // 3) الكاش ما بيكبرش بزيادة غلط: الملف اللي ما اتلمسش عدده زي ما هو
  ok('ملف ما اتلمسش عدده ثابت', cached['file-b'] === first['file-b'], `${cached['file-b']} vs ${first['file-b']}`);
  ok('ملف جديد دخل الكاش', cached['file-d'] > 0, String(cached['file-d']));

  // 4) العدّ بيسيب فرصة للعملية تتنفّس: أي شغل مستني في الطابور لازم يلحق
  // يشتغل قبل ما العدّ يخلص، مش بعده. بنشوف الترتيب مش الوقت.
  for (let k = 0; k < 10; k += 1) await corpus.add(`seg-${k}`, body(`س${k}`, 120));
  // العدّ اللي بيمشي فعلاً على القطع هو اللي لازم يتنفّس: بنعمل نسخة جديدة
  // من غير أرقام محفوظة، لأن النسخة اللي معاها كاش بترجّع على طول.
  const scanner = createCorpus({ dir, manifest: manifest.slice() });
  await scanner.load();
  const order = [];
  const pending = new Promise((r) => setImmediate(() => { order.push('immediate'); r(); }));
  order.push('scan-start');
  await scanner.totals();
  order.push('scan-end');
  await pending;
  ok('العدّ بيسيب الطابور يتنفّس', order.indexOf('immediate') > -1 && order.indexOf('immediate') < order.indexOf('scan-end'), order.join(','));
  await scanner.close();

  await corpus.close();
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
