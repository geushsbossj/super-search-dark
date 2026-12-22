// زمن البحث: التنزيل ورا بعضه هو اللي بيأكل الوقت، مش البحث.
//
// المقاس الحقيقي (تشغيل 49653596347): ٢١ قطعة · ٤٧٢ ميجا · ١٩١ ثانية تنزيل،
// والمسح ٥٩ مللي. فالتنزيل بقى متوازي، والرد عنده مهلة: بيطلع باللي اتفتح،
// والباقي بيكمّل في الخلفية.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
// ⚠️ SELECTIVE بيتقرا وقت تحميل الموديول. الاستيراد الثابت كان بيحصل قبل ما
// التست يظبط CORPUS_SELECTIVE، فالموديول كان بيتحمّل بالوضع الانتقائي مقفول
// وكل نداء بيرجع صفر — والتست كان بيقول «مفيش قطع اتفتحت» وهو مش بيسأل.
process.env.CORPUS_SELECTIVE = '1';
const { createCorpus } = await import('../runner/corpus.mjs');
import { createFingerprintStore } from '../runner/fingerprints.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const assets = new Map();
const upload = async (name, buf) => { assets.set(name, gzipSync(Buffer.from(buf))); return { asset: name, bytes: buf.length }; };
const fast = async (id, name) => {
  if (!assets.has(name)) { const e = new Error('not found'); e.notFound = true; throw e; }
  return gunzipSync(assets.get(name));
};
// كل تنزيل بياخد ١٥٠ مللي — عشان الفرق بين المتوازي والمتسلسل يبان بالزمن.
const slow = async (id, name) => { await sleep(150); return fast(id, name); };

const work = mkdtempSync(join(tmpdir(), 'reven-deadline-'));

try {
  process.env.CORPUS_SELECTIVE = '1';
  const fpAssets = new Map();
  const fpUpload = async (name, buf) => { fpAssets.set(name, buf); return { asset: name, bytes: buf.length }; };
  const fpDownload = async (id, name) => { if (!fpAssets.has(name)) { const e = new Error('nf'); e.notFound = true; throw e; } return fpAssets.get(name); };
  // قايمة ملفات البصمات على الريل — من غيرها المتجر بيفضل فاضي (شوف loadAll).
  const fpList = async () => [...fpAssets.keys()].map((n) => ({ name: n, asset: n }));
  const fpA = createFingerprintStore({ upload: fpUpload, download: fpDownload, list: fpList });
  // الحفظ مقفول لحد ما المتجر يحمّل من الريل (حارس ضد الكتابة فوق بصمات
  // مش موجودة). تحميل فاضي هنا بيفتح الحفظ، فيطلع لنا ملفات بصمات حقيقية.
  await fpA.loadAll();
  let manifest = [];
  const builder = createCorpus({
    dir: join(work, 'build'), upload, download: fast, fpStore: fpA, manifest: [],
    onManifest: async (m) => { manifest = m; }, log: () => {},
  });
  // ٦ ملفات فيهم نفس الكلمة = ٦ قطع مرشحة لنفس البحث.
  for (let k = 0; k < 6; k += 1) {
    await builder.add(`uid-${k}`, `سطر ${k}\nبايثون شرح ${k}\nبايثون تاني ${k}\nآخر ${k}`, { title: `كتاب ${k}` });
    await builder.close();
  }
  ok('٦ قطع اتعملوا', manifest.length === 6, String(manifest.length));
  const fpReady = await fpA.loadAll();
  ok('البصمات عارفة القطع', fpReady.pieces === 6, JSON.stringify(fpReady));

  // ١) من غير مهلة: كل القطع بتتفتح، والزمن أقل من مجموع التنزيل المتسلسل
  //    (٦ × ١٥٠ = ٩٠٠ مللي) — ده اللي بيثبت إن التنزيل بقى متوازي.
  const fpB = createFingerprintStore({ upload: fpUpload, download: fpDownload, list: fpList });
  await fpB.loadAll();
  const parallel = createCorpus({ dir: join(work, 'p'), upload, download: slow, fpStore: fpB, manifest: manifest.slice(), log: () => {} });
  await parallel.load();
  const t1 = Date.now();
  const all = await parallel.ensurePiecesFor(['بايثون']);
  const ms1 = Date.now() - t1;
  ok('كل القطع اتفتحت', all.opened === 6, JSON.stringify(all));
  ok(`الفتح متوازي ${ms1} مللي (متسلسل = ٩٠٠)`, ms1 < 900, `${ms1} مللي · ${JSON.stringify(all)}`);

  // ٢) بمهلة قصيرة: الرد بيرجع بسرعة باللي اتفتح، والباقي «متأخر»
  const fpC = createFingerprintStore({ upload: fpUpload, download: fpDownload, list: fpList });
  await fpC.loadAll();
  const capped = createCorpus({ dir: join(work, 'c'), upload, download: slow, fpStore: fpC, manifest: manifest.slice(), log: () => {} });
  await capped.load();
  const t2 = Date.now();
  const part = await capped.ensurePiecesFor(['بايثون'], { deadlineMs: 60 });
  const ms2 = Date.now() - t2;
  ok(`المهلة بتوقف الاستنى ${ms2} مللي`, ms2 < 700, `${ms2} مللي · ${JSON.stringify(part)}`);
  ok('فيه قطع اتأخرت (بتكمّل في الخلفية)', Number(part.late) > 0, JSON.stringify(part));
  ok('الرد مش بيستنى كل التنزيل', Number(part.opened) < 6, JSON.stringify(part));

  // ٣) الرد ما بينزّلش خالص (noWait): صفر تنزيل، وبيرجّع اللي مفتوح بس
  const fpD = createFingerprintStore({ upload: fpUpload, download: fpDownload, list: fpList });
  await fpD.loadAll();
  const nowait = createCorpus({ dir: join(work, 'd'), upload, download: slow, fpStore: fpD, manifest: manifest.slice(), log: () => {} });
  await nowait.load();
  const t3 = Date.now();
  const nw = await nowait.ensurePiecesFor(['بايثون'], { noWait: true });
  const ms3 = Date.now() - t3;
  ok('الرد ما بينزّلش ولا قطعة', ms3 < 80 && nw.opened === 0, `${ms3} مللي · ${JSON.stringify(nw)}`);
  ok('وبيقول إن فيه قطع لسه (تتنزّل في الخلفية)', Number(nw.late) > 0, JSON.stringify(nw));
  const after = await nowait.ensurePiecesFor(['بايثون']);
  ok('الطلب اللي بعده بيفتحها', after.opened + after.reused >= 6, JSON.stringify(after));

  // ٤) النداء اللي بعده (من غير مهلة) بيكمّل ويكمّل التنزيل من غير ما يبدأ من الأول
  const rest = await capped.ensurePiecesFor(['بايثون']);
  ok('الطلب اللي بعده بيكمّل لآخر قطعة', rest.opened + rest.reused >= 6, JSON.stringify(rest));
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
