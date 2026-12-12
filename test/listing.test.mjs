// مرحلة الأسماء (pass one): الملف بيتسجل اسمه وقايمة اللي جوّه، ومحتواه لسه
// ما اتقراش. القاعدة اللي الاختبار ده بيحرسها: أي حاجة بتسأل "اتقرا؟" ما
// تشوفش الملف ده كإنه مقروء، والمرور الكامل يرجع له مهما كان فيه نص في الفهرس.
import { readFileSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { createSqliteStore, ensureSchema } from '../src/adapters/node/store-sqlite.mjs';
import { listArchiveNames, ARCHIVE_EXT } from '../extractor/archive.mjs';
import { extractEntryList, entryListDoc } from '../extractor/extract-text.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const DB = '/tmp/reven-listing.db';
rmSync(DB, { force: true });
const store = createSqliteStore(DB);
ensureSchema(store._db.raw, readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));

const CHAT = -100123;
const now = Math.floor(Date.now() / 1000);
const add = async (title, size, ext) => {
  await store.addItem({ file_id: `f${Math.random()}`, file_unique_id: `u${Math.random()}`, kind: 'document', title, clean_title: title,
    mime_type: 'application/octet-stream', size, chat_id: CHAT, message_id: 1, added_by: 1, added_at: now - 3600 });
  const row = (await store.recent(20, {})).find((r) => r.title === title);
  await store.queueExtraction([row.uid]);
  store._db.raw.exec(`UPDATE items SET ext = '${ext}' WHERE uid = '${row.uid}'`);
  return row.uid;
};

const zipA = await add('كورس أحمد خلاف.zip', 900 * 1024 * 1024, 'zip');
const zipB = await add('كورس تاني.rar', 700 * 1024 * 1024, 'rar');
const pdfA = await add('كتاب.pdf', 12 * 1024 * 1024, 'pdf');
const pdfB = await add('ملاحظات.pdf', 3 * 1024 * 1024, 'pdf');

// ملف خلص خلاص قبل المرحلة دي
await store.ingestText(pdfB, { status: 'done', text_chars: 5000, lines: 100, extracted_at: now });

// ── بوابة المرحلة: الأرشيف بس هو اللي لسه محتاج تسجيل ──
check('الأرشيف لسه ما اتسجلش', (await store.archivePending(ARCHIVE_EXT, CHAT)).n === 2, JSON.stringify(await store.archivePending(ARCHIVE_EXT, CHAT)));

// ── الرخيص من غير تنزيل: الملف اللي مش أرشيف بيتعلم 'listed' ──
const marked = await store.markListedNonArchives(ARCHIVE_EXT, CHAT);
check('ملف واحد مش أرشيف اتسجل', marked === 1, String(marked));
const st = (uid) => store.getItem(uid);
check('الـ PDF بقى listed مش done', (await st(pdfA)).text_status === 'listed', JSON.stringify(await st(pdfA)));
check('الـ PDF التاني (المقروء) ما اتلمسش', (await st(pdfB)).text_status === 'done');
check('الأرشيف لسه queued', (await st(zipA)).text_status === 'queued' && (await st(zipB)).text_status === 'queued');

// ── شغل المرحلة: الأرشيف بس ──
const jobs = await store.takeListingJobs(10, CHAT, ARCHIVE_EXT);
check('المرحلة بتاخد الأرشيف بس', jobs.length === 2 && jobs.every((j) => ['zip', 'rar'].includes(j.ext)), JSON.stringify(jobs.map((j) => j.ext)));

// ── تسجيل أرشيف بقايمة اللي جوّه: listed وبس ──
await store.ingestText(zipA, { status: 'listed', text_chars: 4200, lines: 37, extracted_at: now });
check('الأرشيف بقى listed', (await st(zipA)).text_status === 'listed');
check('الأرشيف ما بقاش done', (await st(zipA)).text_status !== 'done');
check('بوابة المرحلة لسه مفتوحة لواحد', (await store.archivePending(ARCHIVE_EXT, CHAT)).n === 1);

// ── الاسترجاع (recover) ما يرجّعش المتسجل بالأسماء للطابور ──
// ده اللي كان بيخلّي نفس الملفات تتنزّل من الأول كل تشغيل.
const backToQueue = await store.requeueExtract(zipA, CHAT);
check('الاسترجاع ما بيرجّعش المتسجل بالأسماء', backToQueue === false && (await st(zipA)).text_status === 'listed', String(backToQueue));
await store.ingestText(zipB, { status: 'failed', text_chars: 0, extracted_at: now });
const retried = await store.requeueExtract(zipB, CHAT);
check('الاسترجاع لسه بيرجّع اللي فشل', retried === true && (await st(zipB)).text_status === 'queued', String(retried));

// ── المرور الكامل بيرجع للمتسجل بالأسماء (حتى لو نصه في الكوربس) ──
await store.markCorpus(zipA);
const full = await store.takeJobs(10, CHAT);
const fullUids = full.map((j) => j.uid);
check('المرور الكامل بياخد الأرشيف المتسجل', fullUids.includes(zipA), JSON.stringify(fullUids));
check('المرور الكامل ما بياخدش المقروء خلاص', !fullUids.includes(pdfB), JSON.stringify(fullUids));

// ── العدّادات: المتسجل بالأسماء مش مقروء ──
const rq = await store.realQueue(CHAT);
check('عدّاد المتسجلين بالأسماء = 2', rq.listed.n === 2, JSON.stringify(rq.listed));
check('عدّاد المقروء بالكامل = 1', rq.readFull.n === 1, JSON.stringify(rq.readFull));
check('اللي لسه ما اتلمسش = الأرشيف الباقي بس', rq.pending.n === 1, JSON.stringify(rq.pending));
const stats = await store.stats();
check('stats ما بتحسبش المتسجل كمقروء', stats.text.done === 1 && stats.text.listed === 2, JSON.stringify(stats.text));

// ── القايمة نفسها: من غير فكّ، وبتحمل مسارات المجلدات ──
const BASE = '/tmp/reven-listing-zip';
rmSync(BASE, { recursive: true, force: true });
mkdirSync(join(BASE, 'Ahmed Khalaf'), { recursive: true });
writeFileSync(join(BASE, 'Ahmed Khalaf', '01 intro.txt'), 'x');
writeFileSync(join(BASE, 'Ahmed Khalaf', '02 lesson.txt'), 'y');
writeFileSync(join(BASE, 'readme.txt'), 'z');
const zipPath = '/tmp/reven-listing-real.zip';
rmSync(zipPath, { force: true });
execFileSync('zip', ['-q', '-r', zipPath, '.'], { cwd: BASE });
const listed = listArchiveNames({ path: zipPath, ext: 'zip' });
check('القايمة فيها كل المداخل', listed.count === 4, JSON.stringify(listed.names));
check('اسم الأرشيف نفسه مش مدخل جوّاه', !listed.names.some((n) => n.includes('reven-listing-real.zip')), JSON.stringify(listed.names));
check('القايمة فيها مسار المجلد', listed.names.some((n) => n.includes('Ahmed Khalaf/01 intro.txt')), JSON.stringify(listed.names));
const out = extractEntryList({ path: zipPath, ext: 'zip', title: 'كورس أحمد خلاف', size: 1234 });
check('المستند فيه اسم الملف', out.text.includes('كورس أحمد خلاف'));
check('المستند فيه مسار جوه الأرشيف', out.text.includes('Ahmed Khalaf/02 lesson.txt'));
check('المستند سطر لكل مدخل + سطرين عنوان', out.text.split('\n').length === listed.count + 2, out.text);
check('الحالة listed', out.files[0].status === 'listed', JSON.stringify(out.files));
check('المستند مش فاضي', entryListDoc({ title: 't', ext: 'zip', size: 1, names: [] }).includes('t'));

rmSync(DB, { force: true });
rmSync(BASE, { recursive: true, force: true });
rmSync(zipPath, { force: true });
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
