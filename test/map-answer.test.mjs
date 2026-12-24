// الإجابة من خريطة الكلمات: البحث كان بينزّل ٥٠٠ ميجا قبل ما يقول أي حاجة،
// وبسقف البايتات ده بيفتح ~١٦ قطعة من ١٥٧ مرشح — فالملف الصح غالبًا مش
// بينهم والرد بيطلع «مفيش نتيجة» والكلمة موجودة جوه عشرات الكتب.
//
// الصح: الخريطة عارفة الكلمة → الملف، فالإجابة بتيجي منها ببلاش، والتنزيل
// يبقى للسطور بس ولما المرشحين قليلين.
//
// اللي بيتقاس هنا:
//   ١) جملة كلمتين الاتنين في الخريطة → بترجع الكتاب اللي فيهم الاتنين،
//      ومن غير أي تنزيل.
//   ٢) كلمة موجودة جوه كتاب بس (مش في أي اسم) → بترجع الكتاب برضه.
//   ٣) مرشحين كتير (٥٠٠ مجموعة) → بترد بكتب، مش «مفيش نتيجة»، ومن غير تنزيل.
//   ٤) كلمة مش في الخريطة → ما بتلغيش الكلمة المعروفة (استرجاع قبل دقة).
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const dir = mkdtempSync(join(tmpdir(), 'reven-map-answer-'));

// مانيفست قطع وهمي: ٥٠٠ قطعة للاختبار الكبير + القطع الصغيرة.
const manifest = [];
for (let n = 1; n <= 600; n += 1) manifest.push({ n, asset: `a${n}`, bytes: 1000, items: 1 });

// تنزيل بيرفض: أي تنزيل في الاختبار ده فشل مقصود.
let downloads = 0;
const download = async () => { downloads += 1; throw new Error('ممنوع التنزيل في الاختبار'); };

const uids = new Map([
  [1, ['bookA']], [2, ['bookB']], [3, ['bookC']], [4, ['bookD']],
]);
// القطع الشائعة: الخريطة عارفة أسماء ملفاتها زي الإنتاج (خريطة على مستوى الملف)
for (let i = 100; i < 600; i += 1) uids.set(i, [`book${i}`]);
const wiStore = {
  unitsFor: (w) => {
    const word = String(w);
    if (word === 'الفصل') return [{ g: 10, pieces: [1] }, { g: 11, pieces: [2] }];
    if (word === 'الأول') return [{ g: 10, pieces: [1] }, { g: 12, pieces: [3] }];
    // كلمة جوه كتاب واحد بس: مالهاش أي علاقة باسم الملف
    if (word === 'مونتاج') return [{ g: 20, pieces: [4] }];
    // كلمة شائعة: ٥٠٠ مجموعة (مرشحين كتير)
    if (word === 'شائع') {
      const out = [];
      for (let i = 0; i < 500; i += 1) out.push({ g: 1000 + i, pieces: [100 + i] });
      return out;
    }
    return [];
  },
  uidsFor: (p) => uids.get(Number(p)) || [],
};

process.env.CORPUS_SELECTIVE = '1';
const { createCorpus } = await import('../runner/corpus.mjs?mapanswer=1');
const corpus = createCorpus({ dir: join(dir, 'corpus'), manifest, download, wiStore, log: () => {} });

// ١) جملة كلمتين، الاتنين في الخريطة: الكتاب اللي فيهم الاتنين بس
const both = await corpus.mapMatches(['الفصل', 'الأول']);
console.log('   ', JSON.stringify({ groups: both.groups, pieces: both.pieces, uids: both.uids, complete: both.complete }));
ok('جملة كلمتين: تقاطع المجموعات', both.groups === 1, JSON.stringify(both));
ok('وبترجع الكتاب اللي فيهم الاتنين', JSON.stringify(both.uids) === JSON.stringify(['bookA']), JSON.stringify(both.uids));
ok('ومكمّلة مش جزئية', both.complete === true, JSON.stringify(both));
ok('ومن غير أي تنزيل', downloads === 0, `downloads=${downloads}`);

// ٢) كلمة جوه كتاب بس، مش في أي اسم
const inside = await corpus.mapMatches(['مونتاج']);
ok('كلمة جوه كتاب: بترجع الكتاب', JSON.stringify(inside.uids) === JSON.stringify(['bookD']), JSON.stringify(inside.uids));
ok('وكمان من غير تنزيل', downloads === 0, `downloads=${downloads}`);

// ٣) مرشحين كتير: بترد بكتب مش «مفيش نتيجة»
const huge = await corpus.mapMatches(['شائع']);
console.log('   ', JSON.stringify({ groups: huge.groups, pieces: huge.pieces.length, uids: huge.uids.length }));
ok('مرشحين كتير: بترد بكتب', huge.uids.length > 0, JSON.stringify(huge));
ok('ومحدودة بسقف المجموعات', huge.groups <= 500, `${huge.groups}`);
ok('وبتقول إن القطع كتير (يعني التنزيل يتخطى)', huge.big === true, JSON.stringify(huge));
ok('ولسه من غير تنزيل', downloads === 0, `downloads=${downloads}`);
ok('وبأسماء ملفاتها', huge.uids.length > 0 && huge.noUids === false, JSON.stringify({ u: huge.uids.length, noUids: huge.noUids }));

// ٤) كلمة مش في الخريطة: ما بتلغيش الكلمة المعروفة
const mixed = await corpus.mapMatches(['مونتاج', 'كلمةمشموجودة']);
ok('كلمة ناقصة: بترجع اللي معروف', mixed.uids.includes('bookD'), JSON.stringify(mixed.uids));
ok('وبتقول إنها مش مكمّلة', mixed.complete === false && mixed.known === 1, JSON.stringify(mixed));

// ٤ب) قطع اتلقيت بس الخريطة مش عارفة أسماءها: لازم تقول كده، والنداء اللي
//     فوق بينزّل ساعتها بدل ما يرد «مفيش نتيجة»
const noNames = createCorpus({ dir: join(dir, 'corpus3'), manifest, download, log: () => {},
  wiStore: { unitsFor: (w) => (String(w) === 'بلااسماء' ? [{ g: 900, pieces: [7] }, { g: 901, pieces: [8] }] : []) } });
const anon = await noNames.mapMatches(['بلااسماء']);
ok('قطع بلا أسماء: بتقول noUids', anon.noUids === true && anon.pieces.length === 2, JSON.stringify(anon));

// ٤ج) الفهرس مش حامل أسماء، بس الحالة عارفة «قطعة ← ملفات»: النداء بيجيب
//     الأسماء من هناك، فالإجابة بتيجي بلا تنزيل زي ما هي.
const viaState = createCorpus({ dir: join(dir, 'corpus4'), manifest, download, log: () => {},
  wiStore: { unitsFor: (w) => (String(w) === 'مصطلح' ? [{ g: 700, pieces: [11] }, { g: 701, pieces: [12] }] : []) } });
const resolved = await viaState.mapMatches(['مصطلح'], {
  resolveUids: async (pieces) => pieces.map((n) => `book-${n}`),
});
ok('أسماء من الحالة: بترجع الملفات', resolved.uids.length === 2, JSON.stringify(resolved.uids));
ok('وبتقلّل noUids', resolved.noUids === false, JSON.stringify(resolved));
ok('ولسه من غير تنزيل', downloads === 0, `downloads=${downloads}`);

// ٥) ولا كلمة معروفة: ماينفعش نخترع نتيجة
const none = await corpus.mapMatches(['كلمةمشموجودة']);
ok('ولا كلمة معروفة: مفيش نتيجة وهمية', none.uids.length === 0 && none.groups === 0, JSON.stringify(none));

// ٦) مفيش خريطة أصلاً (المسار القديم): بترجع فاضي بدل ما تنفجر
const bare = createCorpus({ dir: join(dir, 'corpus2'), manifest, download, log: () => {} });
const noWi = await bare.mapMatches(['الفصل']);
ok('من غير خريطة: فاضي', noWi.uids.length === 0 && noWi.groups === 0, JSON.stringify(noWi));
ok('والعدد النهائي لسه صفر تنزيل', downloads === 0, `downloads=${downloads}`);

// ٧) قطعة قديمة جدول files بتاعها فاضي: أسماؤها بتتجاب من السطور،
//    وبتتسجّل في الحالة أول ما القطعة تتفتح (تنزيل بيحصل أصلاً).
function pieceGzNoFiles(n, uid, word) {
  const p2 = join(dir, `old-${n}.db`);
  const db = new DatabaseSync(p2);
  db.exec('PRAGMA journal_mode=OFF;');
  db.exec('CREATE TABLE lines(id INTEGER PRIMARY KEY, uid TEXT NOT NULL, lineno INTEGER NOT NULL, text TEXT NOT NULL);');
  db.exec("CREATE TABLE files(uid TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', ext TEXT NOT NULL DEFAULT '', lines INTEGER NOT NULL DEFAULT 0, added_at INTEGER NOT NULL DEFAULT 0);");
  db.prepare('INSERT INTO lines(id,uid,lineno,text) VALUES(1,?,1,?)').run(uid, `سطر فيه ${word}`);
  db.close();
  return gzipSync(readFileSync(p2));
}
const oldPiece = pieceGzNoFiles(31, 'bookOld', 'قديم');
const opened = [];
const oldCorpus = createCorpus({
  dir: join(dir, 'corpus5'),
  manifest: [{ n: 31, asset: 'a31', bytes: 1000, items: 1 }],
  download: async () => oldPiece,
  wiStore: { unitsFor: () => [{ g: 31, pieces: [31] }], has: () => false, addPiece: () => 0, save: async () => 0 },
  onPieceOpen: async ({ n, uids }) => { opened.push({ n, uids }); },
  log: () => {},
});
await oldCorpus.ensurePiecesFor(['قديم'], { maxBytes: 50 * 1024 * 1024, maxPieces: 5 });
ok('القطعة القديمة اتفتحت', opened.length === 1, JSON.stringify(opened));
ok('والملف اتجاب من السطور مش من files', JSON.stringify(opened[0]?.uids) === JSON.stringify(['bookOld']), JSON.stringify(opened));

// ٨) تعبئة خريطة الأسماء: بتفتح القطع اللي بلا اسم بس، الأكبر الأول،
//    وبسقف بايتات — ومش بتعيد فتح اللي عنده اسم.
const fillManifest = [
  { n: 41, asset: 'a41', bytes: 5000, items: 1 },
  { n: 42, asset: 'a42', bytes: 3000, items: 1 },
  { n: 43, asset: 'a43', bytes: 1000, items: 1 },
];
const fillSeen = [];
const fillCorpus = createCorpus({
  dir: join(dir, 'corpus6'),
  manifest: fillManifest,
  download: async (asset) => pieceGzNoFiles(Number(String(asset).replace(/\D/g, '')) || 41, `book-${asset}`, 'كلمة'),
  wiStore: { unitsFor: () => [], has: () => false, addPiece: () => 0, save: async () => 0 },
  onPieceOpen: async ({ n, uids }) => { fillSeen.push({ n, uids }); },
  log: () => {},
});
const fillRes = await fillCorpus.fillPieceNames({ hasName: (n) => Number(n) === 43, maxPieces: 10, maxBytes: 50 * 1024 * 1024 });
ok('التعبئة فتحت اللي بلا اسم بس', fillSeen.length === 2 && !fillSeen.some((x) => x.n === 43), JSON.stringify(fillSeen));
// الأصغر الأول: أكبر عدد أسماء في نفس الميزانية (القياس في ٢٣ ديسمبر)
ok('والأصغر الأول', fillSeen[0]?.n === 42, JSON.stringify(fillSeen.map((x) => x.n)));
ok('وبتسجّل الملفات', fillSeen.every((x) => x.uids.length === 1), JSON.stringify(fillSeen));
ok('وبترجّع اللي اتعمل', fillRes.filled === 2, JSON.stringify(fillRes));
const capped = await fillCorpus.fillPieceNames({ hasName: () => false, maxPieces: 10, maxBytes: 4000 });
ok('سقف البايتات بيوقف التعبئة', capped.bytes <= 5000, JSON.stringify(capped));

// ٩) الأولوية: القطع اللي البحث وصّلها بتتعبّى الأول، وبعدها الأصغر
const prioSeen = [];
const prioCorpus = createCorpus({
  dir: join(dir, 'corpus7'),
  manifest: [
    { n: 51, asset: 'a51', bytes: 1000, items: 1 },
    { n: 52, asset: 'a52', bytes: 9000, items: 1 },
  ],
  download: async (asset) => pieceGzNoFiles(Number(String(asset).replace(/\D/g, '')) || 51, `book-${asset}`, 'كلمة'),
  wiStore: { unitsFor: () => [], has: () => false, addPiece: () => 0, save: async () => 0 },
  onPieceOpen: async ({ n }) => { prioSeen.push(n); },
  log: () => {},
});
prioCorpus.notePieces([52]);
prioCorpus.notePieces([52]);
const hitsMap = prioCorpus.pieceHits();
ok('العدّاد بيسجّل القطع', hitsMap.get(52) === 2, JSON.stringify([...hitsMap]));
await prioCorpus.fillPieceNames({ hasName: () => false, priority: [52], maxPieces: 1, maxBytes: 50 * 1024 * 1024 });
ok('اللي البحث وصّله بيتعبّى الأول (رغم إنه أكبر)', prioSeen[0] === 52, JSON.stringify(prioSeen));

rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
