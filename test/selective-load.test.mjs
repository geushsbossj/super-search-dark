// التحميل الانتقائي: التشغيل الجديد ما ينزّلش كل القطع، ينزّل بس اللي البحث
// محتاجها — والبحث لازم يلاقي نفس النتيجة اللي كان بيلاقيها وهو نزّل الكل.
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createCorpus } from '../runner/corpus.mjs';
import { createFingerprintStore } from '../runner/fingerprints.mjs';
import { createWordIndexStore } from '../runner/wordindex.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const assets = new Map();
const upload = async (name, buf) => { assets.set(name, gzipSync(Buffer.from(buf))); return { asset: name, bytes: buf.length }; };
const download = async (id, name) => {
  if (!assets.has(name)) { const e = new Error('not found'); e.notFound = true; throw e; }
  return gunzipSync(assets.get(name));
};
const work = mkdtempSync(join(tmpdir(), 'reven-sel-'));

try {
  const fpAssets = new Map();
  const fpUpload = async (name, buf) => { fpAssets.set(name, buf); return { asset: name, bytes: buf.length }; };
  const fpDownload = async (id, name) => { if (!fpAssets.has(name)) { const e = new Error('nf'); e.notFound = true; throw e; } return fpAssets.get(name); };

  const fpA = createFingerprintStore({ upload: fpUpload, download: fpDownload });
  let manifest = [];
  const a = createCorpus({
    dir: join(work, 'a'),
    upload,
    download,
    fpStore: fpA,
    manifest: [],
    onManifest: async (m) => { manifest = m; },
    log: () => {},
  });
  // ٣ قطع: كل واحدة فيها كلمة مختلفة
  await a.add('uid-one', 'الفصل الأول\nكلمة السر هي كروم\nنهاية', { title: 'كتاب أول' });
  await a.close();
  await a.add('uid-two', 'باب تاني\nسطر فيه بايثون كتير\nآخر', { title: 'كتاب تاني' });
  await a.close();
  await a.add('uid-three', 'ثلاثة\nحاجة تالتة خالص\nخلاص', { title: 'كتاب تالت' });
  await a.close();
  ok('٣ قطع اتعملوا', manifest.length === 3, String(manifest.length));
  ok('٣ بصمات', fpA.size() === 3, String(fpA.size()));

  // تشغيل جديد: ديسك فاضي، بصمات محمّلة، وضع انتقائي
  process.env.CORPUS_SELECTIVE = '1';
  const fpB = createFingerprintStore({ upload: fpUpload, download: fpDownload });
  const loadedFp = await fpB.loadAll();
  ok('البصمات رجعت من التخزين', loadedFp.pieces === 3, JSON.stringify(loadedFp));

  const b = createCorpus({ dir: join(work, 'b'), upload, download, fpStore: fpB, manifest: manifest.slice(), log: () => {} });
  const lr = await b.load();
  ok('التشغيل الجديد ما نزّلش ولا قطعة', lr.loaded === 0, JSON.stringify(lr));
  ok('الديسك فاضي', readdirSync(join(work, 'b')).length === 0, readdirSync(join(work, 'b')).join(','));

  const sel = await b.ensurePiecesFor(['بايثون']);
  ok('نزّل قطعة واحدة بس', sel.opened === 1, JSON.stringify(sel));
  const hits = b.search(['بايثون'], { limit: 8 });
  ok('البحث لاقى السطر', hits.length > 0 && hits[0].uid === 'uid-two', JSON.stringify(hits.map((h) => h.uid)));

  // كلمة مش موجودة: مفيش تنزيل
  const before = readdirSync(join(work, 'b')).length;
  const sel2 = await b.ensurePiecesFor(['zzzznotthere']);
  ok('كلمة مش موجودة = مفيش تنزيل', sel2.opened === 0 && readdirSync(join(work, 'b')).length === before, JSON.stringify(sel2));
  ok('والبحث رجع فاضي', b.search(['zzzznotthere']).length === 0);

  // القطعة التانية لسه على الريلز ومش على الديسك
  const sel3 = await b.ensurePiecesFor(['كروم']);
  ok('كلمة في قطعة تانية بتنزّلها', sel3.opened === 1, JSON.stringify(sel3));
  ok('والنتيجة صح', b.search(['كروم'])[0]?.uid === 'uid-one');

  // ── فهرس الكلمات: الكلمة المتكررة بتحدد القطع بالظبط من غير بصمة ──
  const wiAssets = new Map();
  const wiUpload = async (name, buf) => { wiAssets.set(name, buf); return { asset: name }; };
  const wiDownload = async (id, name) => { if (!wiAssets.has(name)) { const e = new Error('nf'); e.notFound = true; throw e; } return wiAssets.get(name); };
  const wiList = async () => [...wiAssets.keys()].map((name) => ({ name, asset: name }));
  const wiA = createWordIndexStore({ upload: wiUpload, download: wiDownload, list: wiList });
  let wiManifest = [];
  const d2 = createCorpus({ dir: join(work, 'd2'), upload, download, wiStore: wiA, manifest: [], onManifest: async (m) => { wiManifest = m; }, log: () => {} });
  await d2.add('u-a', 'كتاب فيه شبكات كتير\nشبكات تاني', { title: 'شبكات' });
  await d2.close();
  await d2.add('u-b', 'كتاب عن الطبخ\nالطبخ سهل', { title: 'طبخ' });
  await d2.close();
  ok('فهرس الكلمات اتبنى', wiA.size() === 2, String(wiA.size()));

  const wiB = createWordIndexStore({ upload: wiUpload, download: wiDownload, list: wiList });
  await wiB.loadAll();
  const d3 = createCorpus({ dir: join(work, 'd3'), upload, download, wiStore: wiB, manifest: wiManifest.slice(), log: () => {} });
  await d3.load();
  const ex = await d3.ensurePiecesFor(['شبكات']);
  ok('كلمة متكررة: القطع بالظبط', ex.exact === true && ex.opened === 1, JSON.stringify(ex));
  ok('ولقى السطر', d3.search(['شبكات'])[0]?.uid === 'u-a');

  delete process.env.CORPUS_SELECTIVE;
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
