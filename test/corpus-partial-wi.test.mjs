// كلمة واحدة في البحث معروفة للفهرس، والتانية لأ: الفهرس كان بيرمي الإجابة
// الدقيقة كلها ويرجع للبصمة (تقريبية) عشان كلمة واحدة ناقصة — فالاختيار بيبقى
// ١٪ من مرشحين كاذبين والبحث بيرجع صفر. الصح: القطع الدقيقة للكلمات المعروفة
// تفضل هي الأساس، والبصمة تضيّق على الكلمات المجهولة بس.
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const dir = mkdtempSync(join(tmpdir(), 'reven-partial-wi-'));
function pieceGz(n, word) {
  const p = join(dir, `src-${n}.db`);
  const db = new DatabaseSync(p);
  db.exec('PRAGMA journal_mode=OFF;');
  db.exec('CREATE TABLE lines(id INTEGER PRIMARY KEY, uid TEXT NOT NULL, lineno INTEGER NOT NULL, text TEXT NOT NULL);');
  db.exec("CREATE TABLE files(uid TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', ext TEXT NOT NULL DEFAULT '', lines INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0);");
  db.exec("CREATE VIRTUAL TABLE lines_fts USING fts5(text, content='lines', content_rowid='id', tokenize='unicode61 remove_diacritics 2');");
  db.prepare('INSERT INTO files(uid,title,ext,lines,added_at) VALUES(?,?,?,?,?)').run(`u${n}`, `كتاب ${word}`, 'zip', 1, 0);
  db.prepare('INSERT INTO lines(id,uid,lineno,text) VALUES(1,?,1,?)').run(`u${n}`, `سطر فيه ${word}`);
  db.prepare('INSERT INTO lines_fts(rowid, text) VALUES(1, ?)').run(`سطر فيه ${word}`);
  db.close();
  return gzipSync(readFileSync(p));
}

const manifest = [
  { n: 1, asset: 'a1', bytes: 1000, items: 1 },
  { n: 2, asset: 'a2', bytes: 1000, items: 1 },
];
const blobs = new Map([['a1', pieceGz(1, 'مونتاج')], ['a2', pieceGz(2, 'جرافيك')]]);
const download = async (asset) => blobs.get(asset);
// الفهرس عارف «مونتاج» بالظبط (قطعة ١)، ومايعرفش الكلمة التانية خالص.
const wiStore = { unitsFor: (w) => (String(w) === 'مونتاج' ? [{ g: 1, pieces: [1] }] : []) };

process.env.CORPUS_SELECTIVE = '1';
const { createCorpus } = await import('../runner/corpus.mjs?partialwi=1');
const corpus = createCorpus({ dir: join(dir, 'corpus'), manifest, download, wiStore, log: () => {} });

const res = await corpus.ensurePiecesFor(['مونتاج', 'كلمةمشموجودة'], { maxBytes: 200 * 1024 * 1024, maxPieces: 60 });
console.log('   ', JSON.stringify(res));
ok('بيسحب القطعة اللي الفهرس عارفها', (res.opened || 0) + (res.reused || 0) === 1, JSON.stringify(res));
ok('ومابيرجعش صفر زي الأول', (res.opened || 0) + (res.reused || 0) > 0, JSON.stringify(res));
ok('والمرشحين من الفهرس مش من البصمة', Number(res.candidates) === 1, JSON.stringify(res));
ok('وبيقول إنه مش دقيق', res.exact === false, JSON.stringify(res));

// كل الكلمات معروفة: المسار الدقيق زي ما هو
const all = await corpus.ensurePiecesFor(['مونتاج'], { maxBytes: 200 * 1024 * 1024, maxPieces: 60 });
ok('كل الكلمات معروفة: دقيق', all.exact === true && Number(all.candidates) === 1, JSON.stringify(all));

// ولا كلمة معروفة: ماينفعش نخترع نتيجة
const none = await corpus.ensurePiecesFor(['كلمةمشموجودة'], { maxBytes: 200 * 1024 * 1024, maxPieces: 60 });
ok('ولا كلمة معروفة: مفيش اختيار وهمي', (none.opened || 0) === 0, JSON.stringify(none));

rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
