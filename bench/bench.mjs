// قياس سرعة البحث على كوربس صناعي كبير.
// بيستخدم نفس الـ store ونفس الـ SQL اللي بيشتغل في البوت، على SQLite حقيقي.
//
//   node bench/bench.mjs            ← 100 ألف سجل (الافتراضي)
//   node bench/bench.mjs 200000

import { readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { smartSearch } from '../src/core/search.js';
import { normalizeForSearch } from '../src/core/normalize.js';
import { splitChunks, extractEntities } from '../src/core/entities.js';

const N = Number(process.argv[2] || 100_000);
const DB = '/tmp/bench-reven.db';
const MEASURE_ONLY = process.argv.includes('--measure');
if (!MEASURE_ONLY) {
  rmSync(DB, { force: true });
  rmSync(`${DB}-wal`, { force: true });
}

const store = createSqliteStore(DB);
ensureSchema(store._db, readFileSync(join(import.meta.dirname, '..', 'schema.sql'), 'utf8'));
const db = store._db.raw;

const AR = ['بايثون', 'شبكات', 'تصميم', 'مونتاج', 'تسويق', 'استثمار', 'برمجة', 'رياضيات', 'فيزياء', 'إنجليزي'];
const EN = ['python', 'networking', 'design', 'editing', 'marketing', 'investing', 'algorithms', 'math'];
const KINDS = ['book', 'course', 'video', 'pdf', 'audio'];
const CATS = ['book', 'course', 'video', 'document'];
const WORDS = 'المصفوفات القوائم الدوال الشبكات الراوترات البروتوكول التصميم المونتاج التسويق الاستثمار الخوارزميات'.split(' ');
const DOMAINS = ['example.com', 'github.com', 'coursera.org', 'udemy.com'];

function pick(a, i) { return a[i % a.length]; }

// الكاش: النصوص بتتكرر كتير في الكوربس الصناعي، والتطبيع أغلى حاجة.
const normCache = new Map();
const chunkCache = new Map();
const entCache = new Map();
const norm = (t) => {
  if (!normCache.has(t)) normCache.set(t, normalizeForSearch(t));
  return normCache.get(t);
};

if (!MEASURE_ONLY) console.log(`ببني ${N.toLocaleString('en')} سجل…`);
const t0 = Date.now();

const insItem = db.prepare(`INSERT INTO items
  (uid, file_id, file_unique_id, kind, chat_id, message_id, added_by, added_at,
   title, clean_title, mime_type, ext, size, category, tags, search_text, confidence,
   needs_review, classified_at, text_status, text_excerpt, text_chars, extracted_at,
   status, ticks, attempts, updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

const insChunk = db.prepare(
  'INSERT INTO chunks (item_id, ord, char_start, text, search_text) VALUES (?,?,?,?,?)',
);
const insEnt = db.prepare(
  'INSERT INTO entities (item_id, kind, value, norm, char_start, context) VALUES (?,?,?,?,?,?)',
);

// بنفصل الـ FTS وقت التحميل وبنعيد بناءه بعده — نفس الفهرس بالظبط،
// بس التحميل بيبقى أسرع بكتير (مش جزء من قياس البحث).
if (!MEASURE_ONLY) db.exec(`
  DROP TRIGGER IF EXISTS items_fts_ai;
  DROP TRIGGER IF EXISTS items_fts_au;
  DROP TRIGGER IF EXISTS chunks_fts_ai;
`);
if (!MEASURE_ONLY) db.exec('BEGIN');
for (let i = 1; i <= N && !MEASURE_ONLY; i += 1) {
  const ar = pick(AR, i);
  const en = pick(EN, i * 7);
  const kind = pick(KINDS, i);
  const cat = pick(CATS, i * 3);
  const title = `${ar} ${en} ${pick(WORDS, i * 5)} ${2000 + (i % 25)} — الجزء ${(i % 9) + 1}`;
  const now = 1_700_000_000 + i;
  const excerpt = `${pick(WORDS, i)} ${pick(WORDS, i + 3)} ${pick(WORDS, i + 5)} `
    + `للتواصل user${i}@example.com أو 0101234${String(i).padStart(4, '0')} `
    + `واللينك https://${pick(DOMAINS, i)}/c/${i} وفيه شرح ${pick(WORDS, i + 7)}`;
  const ins = insItem.run(
    `uid${i}`, `file${i}`, `uniq${i}`, kind, -1001234567890, i, 111, now,
    `${title}.pdf`, title, 'application/pdf', 'pdf', 2_000_000 + i, cat, en,
    norm(`${title} ${en} ${cat} pdf`), 70,
    0, now, 'done', excerpt, excerpt.length, now,
    'done', 1, 0, now,
  );
  const id = Number(ins.lastInsertRowid);
  if (!chunkCache.has(excerpt)) chunkCache.set(excerpt, splitChunks(excerpt));
  chunkCache.get(excerpt).forEach((c, ord) => insChunk.run(id, ord, c.char_start, c.text, c.search_text));
  if (!entCache.has(excerpt)) entCache.set(excerpt, extractEntities(excerpt));
  for (const e of entCache.get(excerpt)) insEnt.run(id, e.kind, e.value, e.norm, e.char_start, e.context);
}
if (!MEASURE_ONLY) {
  db.exec('COMMIT');
  const tIndex = Date.now();
  db.exec("INSERT INTO items_fts(items_fts) VALUES('rebuild')");
  db.exec("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')");
  db.exec('ANALYZE');
  console.log(`بناء فهرس البحث: ${((Date.now() - tIndex) / 1000).toFixed(1)} ثانية`);
}

const sizeMb = (statSync(DB).size / 1048576).toFixed(1);
if (!MEASURE_ONLY) console.log(`خلصت في ${((Date.now() - t0) / 1000).toFixed(1)} ثانية · حجم الداتابيز ${sizeMb} ميجا`);
const counts = db.prepare('SELECT (SELECT COUNT(*) FROM items) AS items, (SELECT COUNT(*) FROM chunks) AS chunks, (SELECT COUNT(*) FROM entities) AS entities').get();
console.log(`العدادات: ${counts.items.toLocaleString('en')} ملف · ${counts.chunks.toLocaleString('en')} مقطع · ${counts.entities.toLocaleString('en')} كيان\n`);

const QUERIES = [
  ['اسم عربي مطابق', 'شبكات'],
  ['اسم إنجليزي', 'python networking'],
  ['بادئة/جزء', 'شبك'],
  ['غلطة حرف', 'شبكاتت'],
  ['غلطة أكبر', 'استسمار'],
  ['إيميل (كيان)', 'user777@example.com'],
  ['لينك (كيان)', 'github.com/c/1234'],
  ['رقم تليفون (كيان)', '01012340042'],
  ['كلمة جوه المحتوى', 'الخوارزميات'],
  ['فلتر تصنيف', 'cat:كورس'],
  ['فلتر + كلمة', 'cat:كتاب تصميم'],
  ['مفيش تطابق خالص (أسوأ حالة)', 'qwxzv'],
];

const ROUNDS = Number(process.env.BENCH_ROUNDS || 15);
console.log('الاستعلام'.padEnd(30), 'الوسيط'.padStart(8), 'أقصى'.padStart(8), 'نتايج'.padStart(7), 'الطبقة');
console.log('─'.repeat(72));
const all = [];
for (const [label, q] of QUERIES) {
  const times = [];
  let res;
  for (let k = 0; k < ROUNDS; k += 1) {
    const s = process.hrtime.bigint();
    res = await smartSearch(store, q, { limit: 10 });
    times.push(Number(process.hrtime.bigint() - s) / 1e6);
  }
  times.sort((a, b) => a - b);
  const med = times[Math.floor(times.length / 2)];
  const max = times[times.length - 1];
  all.push(med);
  console.log(
    label.padEnd(30),
    `${med.toFixed(1)}ms`.padStart(8),
    `${max.toFixed(1)}ms`.padStart(8),
    `${(res.items.length + res.groups.length)}`.padStart(7),
    res.kind,
  );
}
all.sort((a, b) => a - b);
console.log(`\nالوسيط العام: ${all[Math.floor(all.length / 2)].toFixed(1)}ms · أبطأ استعلام: ${all[all.length - 1].toFixed(1)}ms`);
