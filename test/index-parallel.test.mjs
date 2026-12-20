// تحميل فهارس الاختيار (فهرس الكلمات + البصمات) قبل أول بحث.
//
// المشكلة المقاسة: فهرس الكلمات كان بيوصل بعد ٩-١٢ دقيقة من بداية التشغيل،
// وأي بحث قبل كده بيتاخد على خريطة فاضية فما بيفتحش ولا قطعة. السببين:
// التحميل كان واحد ورا التاني، وكان بينزّل كل نسخ كل بلوك مع إن كل ملف نسخة
// كاملة. الاتنين بيتقاسوا هنا.
import { gzipSync } from 'node:zlib';
import { createWordIndexStore } from '../runner/wordindex.mjs';
import { createFingerprintStore } from '../runner/fingerprints.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// بلوكات: ٦ بلوكات، ولكل بلوك نسختين (v0 و v1). النسخة الكاملة بتتكتب كل مرة،
// فالنسخة الجديدة بتحتوي كل اللي في القديمة + كلمة جديدة.
const blocks = 6;
const VERSIONS = 2;
const assets = new Map();
const calls = [];
for (let b = 0; b < blocks; b += 1) {
  for (let v = 0; v < VERSIONS; v += 1) {
    const obj = {};
    for (let k = 0; k <= v; k += 1) obj[`كلمة${b}_${k}`] = [b * 20 + k];
    assets.set(`wiw1-${String(b).padStart(4, '0')}-${v}.json.gz`, gzipSync(Buffer.from(JSON.stringify(obj), 'utf8')));
  }
}
const list = async () => [...assets.keys()].map((name) => ({ name, asset: name }));
const slowDownload = async (id, name) => { calls.push(name); await sleep(120); return assets.get(name); };

try {
  const wi = createWordIndexStore({ list, download: slowDownload, upload: async () => ({}) });
  const t0 = Date.now();
  const r = await wi.loadAll();
  const ms = Date.now() - t0;
  ok('كل البلوكات اتقرت', r.blocks === blocks, JSON.stringify(r));
  ok('أحدث نسخة بس اتطلبت', calls.length === blocks, `${calls.length} طلب · ${calls.join(',')}`);
  ok('التحميل متوازي (أسرع من ٦ × ١٢٠)', ms < 500, `${ms} مللي`);
  // ⚠️ _byWord كان accessor للاختبار بس، والفهرس الجديد مش بيوفره — استخدامه
  // هنا كان بيرمي استثناء في الاختبار مش في الشغل. بنسأل الواجهة الحقيقية.
  ok('الكلمة من أحدث نسخة موجودة', Boolean(wi.piecesFor('كلمة0_1')), String(wi.piecesFor('كلمة0_1')));

  // البصمات بنفس القاعدة
  const fpAssets = new Map();
  for (let b = 0; b < blocks; b += 1) {
    for (let v = 0; v < VERSIONS; v += 1) {
      const obj = {};
      for (let k = 0; k <= v; k += 1) obj[b * 20 + k] = Buffer.from(`p${b}_${k}`).toString('base64');
      fpAssets.set(`fpv5-${String(b).padStart(4, '0')}-${v}.json.gz`, gzipSync(Buffer.from(JSON.stringify(obj), 'utf8')));
    }
  }
  const fpCalls = [];
  const fp = createFingerprintStore({
    list: async () => [...fpAssets.keys()].map((name) => ({ name, asset: name })),
    download: async (id, name) => { fpCalls.push(name); await sleep(120); return fpAssets.get(name); },
    upload: async () => ({}),
  });
  const t1 = Date.now();
  const fr = await fp.loadAll();
  const fms = Date.now() - t1;
  ok('البصمات: كل البلوكات', fr.blocks === blocks, JSON.stringify(fr));
  ok('البصمات: أحدث نسخة بس', fpCalls.length === blocks, `${fpCalls.length} طلب`);
  ok('البصمات: متوازي', fms < 500, `${fms} مللي`);
} catch (err) {
  fail += 1;
  console.log(`  FAIL  استثناء -> ${err && err.message}`);
}

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
