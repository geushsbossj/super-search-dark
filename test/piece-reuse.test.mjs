// نفس الاستعلام مرتين: القطع اللي اتفتحت أول مرة بتتستخدم تاني، مش تتنزّل تاني.
//
// الحكاية: الترشيح كان بيشيل القطع المفتوحة قبل اختيار الـ٥٠٠ ميجا، فكل
// استعلام ياخد ٥٠٠ ميجا جديدة. قياس حي: الجولة الأولى ٢٢٠ ثانية (٤٦٧ ميجا)،
// والتانية على نفس الكلمة ١٨٣ ثانية و٤٨٨ ميجا جديدة. القطع كانت موجودة
// ومفتوحة — بس الاختيار ما كانش بيشوفها.
//
// الاختبار ده بيشتغل على كوربس حقيقي (قطعة SQLite حقيقية) عشان يثبت السلوك
// مش النص: أول نداء بينزّل، وتاني نداء بنفس الكلمات بينزّل صفر.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const dir = mkdtempSync(join(tmpdir(), 'reven-reuse-'));
// بنبني قطعة حقيقية بنفس مخطط openSegment (lines + files + lines_fts)
function makePiece(n, word) {
  const p = join(dir, `src-${n}.db`);
  const db = new DatabaseSync(p);
  db.exec('PRAGMA journal_mode=OFF;');
  db.exec('CREATE TABLE lines(id INTEGER PRIMARY KEY, uid TEXT NOT NULL, lineno INTEGER NOT NULL, text TEXT NOT NULL);');
  db.exec("CREATE TABLE files(uid TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', ext TEXT NOT NULL DEFAULT '', lines INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0);");
  db.exec("CREATE VIRTUAL TABLE lines_fts USING fts5(text, content='lines', content_rowid='id', tokenize='unicode61 remove_diacritics 2');");
  db.prepare('INSERT INTO files(uid,title,ext,lines,added_at) VALUES(?,?,?,?,?)').run(`u${n}`, `كورس ${word}`, 'zip', 1, 0);
  db.prepare('INSERT INTO lines(id,uid,lineno,text) VALUES(1,?,1,?)').run(`u${n}`, `سطر فيه ${word}`);
  db.prepare("INSERT INTO lines_fts(rowid, text) VALUES(1, ?)").run(`سطر فيه ${word}`);
  db.close();
  return gzipSync(require('node:fs').readFileSync(p));
}
import { readFileSync } from 'node:fs';
function pieceGz(n, word) {
  const p = join(dir, `src-${n}.db`);
  const db = new DatabaseSync(p);
  db.exec('PRAGMA journal_mode=OFF;');
  db.exec('CREATE TABLE lines(id INTEGER PRIMARY KEY, uid TEXT NOT NULL, lineno INTEGER NOT NULL, text TEXT NOT NULL);');
  db.exec("CREATE TABLE files(uid TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', ext TEXT NOT NULL DEFAULT '', lines INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0);");
  db.exec("CREATE VIRTUAL TABLE lines_fts USING fts5(text, content='lines', content_rowid='id', tokenize='unicode61 remove_diacritics 2');");
  db.prepare('INSERT INTO files(uid,title,ext,lines,added_at) VALUES(?,?,?,?,?)').run(`u${n}`, `كورس ${word}`, 'zip', 1, 0);
  db.prepare('INSERT INTO lines(id,uid,lineno,text) VALUES(1,?,1,?)').run(`u${n}`, `سطر فيه ${word}`);
  db.prepare('INSERT INTO lines_fts(rowid, text) VALUES(1, ?)').run(`سطر فيه ${word}`);
  db.close();
  return gzipSync(readFileSync(p));
}

const MB = 1024 * 1024;
const words = ['مونتاج', 'جرافيك', 'تسويق', 'تصميم', 'برمجة', 'محاسبة'];
const manifest = words.map((w, i) => ({ n: i + 1, asset: `a${i + 1}`, bytes: (i + 1) * 40 * MB, items: 1 }));
const blobs = new Map(words.map((w, i) => [`a${i + 1}`, pieceGz(i + 1, w)]));
let downloads = 0;
const download = async (asset) => { downloads += 1; return blobs.get(asset); };
// كل الكلمات بتشاور على كل القطع (أسوأ حالة: كلمة عامة).
// الاختيار بقى بالوحدة مش بالقطعة (unitsFor)، والوحدة = مجموعة قطع: هنا كل
// كلمة في وحدة لوحدها، فالسقف بيتطبّق على القطع واحدة واحدة زي الأول.
const wiStore = {
  unitsFor: (w) => {
    const i = words.indexOf(String(w).replace(/^ال/, ''));
    return i >= 0 ? [{ g: i + 1, pieces: [i + 1] }] : [];
  },
};

const old = process.env.CORPUS_SELECTIVE;
process.env.CORPUS_SELECTIVE = '1';
const { createCorpus } = await import('../runner/corpus.mjs?reuse=1');
const corpus = createCorpus({ dir: join(dir, 'corpus'), manifest, download, wiStore, log: () => {} });

const first = await corpus.ensurePiecesFor(['مونتاج'], { maxBytes: 200 * MB, maxPieces: 99 });
check('أول نداء بينزّل قطع', first.opened > 0 && downloads === first.opened, JSON.stringify({ first, downloads }));
check('أول نداء مفيش إعادة استخدام', first.reused === 0, JSON.stringify(first));
check('الاختيار ما بينزّلش أكتر من السقف', first.bytes <= 200 * MB, String(first.bytes));

const dl1 = downloads;
const second = await corpus.ensurePiecesFor(['مونتاج'], { maxBytes: 200 * MB, maxPieces: 99 });
check('تاني نداء مفيش تنزيل جديد', downloads === dl1, `${downloads} vs ${dl1}`);
check('تاني نداء كل القطع من الديسك', second.opened === 0 && second.reused === first.opened, JSON.stringify(second));
check('نفس مجموعة القطع في النداءين', JSON.stringify(second) && second.reused + second.opened === first.opened + first.reused, JSON.stringify({ first: first.opened, second: second.reused }));

// سقف أصغر: مجموعة فرعية من المفتوح = مفيش تنزيل برضه
const third = await corpus.ensurePiecesFor(['مونتاج'], { maxBytes: 50 * MB, maxPieces: 99 });
check('سقف أصغر: مفيش تنزيل جديد', downloads === dl1, String(downloads));
check('سقف أصغر: قطع أقل', third.bytes <= 50 * MB && third.bytes <= first.bytes, JSON.stringify({ third: third.bytes, first: first.bytes }));

if (old === undefined) delete process.env.CORPUS_SELECTIVE; else process.env.CORPUS_SELECTIVE = old;
rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
