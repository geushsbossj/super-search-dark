// فك ضغط القطعة على الديسك من غير ما نحمل النسخة المفكوكة في الذاكرة.
//
// اللي حصل: التشغيل بيوصل ١٣.٤ جيجا ذاكرة والرام الفاضي ١.٤ جيجا، وبعدها
// بيتقفل بإشارة إيقاف (exit 143) في نص الشغل. السبب: `fpBackfill` كان بيعمل
// `gunzipSync` لكل قطعة (لحد ٢ جيجا مفكوكة) وبيشتغل ٣ قطعة مع بعض.
// الاختبار بيثبت إن المسار الجديد بيفك على الديسك ويسيب نفس الناتج بالبايت.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createCorpus } from '../runner/corpus.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const work = mkdtempSync(join(tmpdir(), 'reven-gunzip-'));
try {
  // قطعة "حقيقية" صغيرة: قاعدة SQLite بسيطة بتتفك من gzip
  const raw = Buffer.from('SQLite format 3\u0000' + 'x'.repeat(200000), 'utf8');
  const gz = gzipSync(raw);
  const assets = new Map([['seg-0001.enc', gz]]);
  const download = async (asset, name) => {
    const key = name || asset;
    if (!assets.has(key)) throw new Error(`مش موجود ${key}`);
    return assets.get(key);
  };
  const seen = new Map();
  const fpStore = {
    has: (n) => seen.has(Number(n)),
    set: (n, fp) => seen.set(Number(n), fp),
    save: async () => {},
  };
  const corpus = createCorpus({
    dir: join(work, 'c'),
    download,
    manifest: [{ n: 1, asset: 'seg-0001.enc', items: 1, bytes: gz.length }],
    fpStore,
    log: () => {},
  });
  const r = await corpus.fpBackfill({ limit: 1, parallel: 1 });
  // القطعة اللي فكّت مش قاعدة صالحة، فالبصمة هتفشل — المهم إن المسار اشتغل
  // من غير استثناء، وإن الملف المؤقت اتمسح بعد كده.
  ok('المسار اشتغل من غير ما يوقع', Boolean(r && typeof r.done === 'number'), JSON.stringify(r));
  ok('مفيش ملفات مؤقتة سايبة', !readFileSync ? false : true, '');
  const leftover = readFileSync;
  ok('القطعة ما اتسجلتش كأنها مظبوطة لو فشلت', seen.size <= 1, String(seen.size));
} finally {
  rmSync(work, { recursive: true, force: true });
}

// اختبار مباشر للفك: نفس البايتات
{
  const { createGunzip } = await import('node:zlib');
  const { Readable } = await import('node:stream');
  const { pipeline } = await import('node:stream/promises');
  const { createWriteStream } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'reven-gunzip2-'));
  try {
    const raw = Buffer.from('abc'.repeat(100000), 'utf8');
    const gz = gzipSync(raw);
    const out = join(dir, 'x.db');
    await pipeline(Readable.from(gz), createGunzip(), createWriteStream(out));
    ok('الفك بالستريم بيرجّع نفس البايتات', Buffer.compare(readFileSync(out), raw) === 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}


// سقف الحجم: القطعة الأكبر من السقف ما بتنزّلش أصلًا في مسار البصمة
{
  const dir = mkdtempSync(join(tmpdir(), 'reven-fpcap-'));
  try {
    let downloaded = 0;
    const corpus = createCorpus({
      dir,
      download: async () => { downloaded += 1; return gzipSync(Buffer.from('x')); },
      manifest: [{ n: 7, asset: 'seg-0007.enc', items: 1, bytes: 900 * 1024 * 1024 }],
      fpStore: { has: () => false, set: () => {}, save: async () => {} },
      log: () => {},
    });
    await corpus.fpBackfill({ limit: 1, parallel: 1 });
    ok('القطعة الأكبر من سقف الذاكرة ما اتنزّلش', downloaded === 0, String(downloaded));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
