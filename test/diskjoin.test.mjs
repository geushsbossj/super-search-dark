import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { concatToFile } from '../src/adapters/disk-join.mjs';
import { planDiskJoin, DISK_JOIN_MAX } from '../src/core/join.js';
import { extractArchiveAtPath, pickEntries } from '../extractor/archive.mjs';
import { extractTextFromPath } from '../extractor/extract-text.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const has = (b) => { try { execFileSync('sh', ['-c', `command -v ${b}`], { stdio: 'ignore' }); return true; } catch { return false; } };

const dir = mkdtempSync(join(tmpdir(), 'reven-test-join-'));

// ── 1) قرار الضم على الديسك ──
const GB = 1024 ** 3;
check('مجموعة 8 جيجا وفاضي 80 جيجا = مسموح', planDiskJoin(8 * GB, 80 * GB).ok === true, JSON.stringify(planDiskJoin(8 * GB, 80 * GB)));
check('مجموعة 40 جيجا وفاضي 87 جيجا = مسموح', planDiskJoin(40 * GB, 87 * GB).ok === true, JSON.stringify(planDiskJoin(40 * GB, 87 * GB)));
check('مجموعة 40 جيجا وفاضي 50 جيجا = مرفوض', planDiskJoin(40 * GB, 50 * GB).ok === false, JSON.stringify(planDiskJoin(40 * GB, 50 * GB)));
const noSpace = planDiskJoin(40 * GB, 20 * GB);
check('مفيش مساحة = مرفوض برسالة فيها الرقمين', noSpace.ok === false && /42\.9 جيجا/.test(noSpace.reason) && /21\.5 جيجا/.test(noSpace.reason), noSpace.reason);
const tooBig = planDiskJoin(DISK_JOIN_MAX + 1, 500 * GB);
check('أكبر من السقف = مرفوض بسبب السقف', tooBig.ok === false && /سقف/.test(tooBig.reason), tooBig.reason);
check('حجم مش معروف = مرفوض', planDiskJoin(NaN, 80 * GB).ok === false, 'x');
check('حجم صفر = مرفوض', planDiskJoin(0, 80 * GB).ok === false, 'x');
check('مساحة غير معروفة = مسموح (ما نمنعش شغل)', planDiskJoin(8 * GB, Number.POSITIVE_INFINITY).ok === true, 'x');
check('needBytes = الحجم × 1.6 + هامش', planDiskJoin(10 * GB, 500 * GB).needBytes === Math.ceil(10 * GB * 1.6) + GB, String(planDiskJoin(10 * GB, 500 * GB).needBytes));

// ── 2) اللزق على الديسك ──
const a = join(dir, 'p1'), b = join(dir, 'p2'), c = join(dir, 'p3');
writeFileSync(a, 'PART-ONE-');
writeFileSync(b, 'PART-TWO-');
writeFileSync(c, 'PART-THREE');
const dest = join(dir, 'joined.bin');
const n = await concatToFile([a, b, c], dest);
check('اللزق بالترتيب', readFileSync(dest, 'utf8') === 'PART-ONE-PART-TWO-PART-THREE', readFileSync(dest, 'utf8'));
check('بيرجّع عدد البايتات', n === 9 + 9 + 10, String(n));
check('الأجزاء اتشالت بعد اللزق', !existsSync(a) && !existsSync(b) && !existsSync(c), 'x');

const d1 = join(dir, 'q1'), d2 = join(dir, 'q2');
writeFileSync(d1, 'AAA'); writeFileSync(d2, 'BBB');
const dest2 = join(dir, 'joined2.bin');
await concatToFile([d1, d2], dest2, { removeSource: false });
check('removeSource:false بيسيب الأجزاء', existsSync(d1) && existsSync(d2), 'x');
check('removeSource:false بيلزق صح', readFileSync(dest2, 'utf8') === 'AAABBB', readFileSync(dest2, 'utf8'));

// ── 2b) اختيار الملفات النصية الصغيرة من قايمة الأرشيف ──
const list = [
  { name: 'movie.mkv', size: 30e9, folder: false },
  { name: 'creds.txt', size: 200, folder: false },
  { name: 'big.pdf', size: 50 * 1024 * 1024, folder: false },
  { name: 'sub/', size: 0, folder: true },
  { name: 'notes.md', size: 4000, folder: false },
];
const pick = pickEntries(list);
check('بيختار النصي الصغير بس', pick.names.join(',') === 'creds.txt,notes.md', pick.names.join(','));
check('بيسيب الفيديو والـ PDF الكبير', !pick.names.includes('movie.mkv') && !pick.names.includes('big.pdf'), pick.names.join(','));
check('بيسيب المجلدات', !pick.names.some((n) => n.endsWith('/')), pick.names.join(','));
check('بيقول كام ملف من كام', pick.count === 2 && pick.of === 4, `${pick.count}/${pick.of}`);
check('قايمة فاضية = صفر', pickEntries([]).count === 0, 'x');

// ── 3) من ملف على الديسك: نص عادي ──
const txt = join(dir, 'note.txt');
writeFileSync(txt, 'سطر أول\nالباسورد: Mu1987ha\nسطر تالت\n');
const fromPath = extractTextFromPath({ path: txt, ext: 'txt' });
check('نص من مسار على الديسك', fromPath.text.includes('Mu1987ha'), JSON.stringify(fromPath).slice(0, 120));

// ── 4) من ملف على الديسك: أرشيف حقيقي مقسوم وملزوق ──
if (!has('zip') || !has('7z') || !has('split')) {
  console.log('  SKIP  اختبار الأرشيف: مفيش zip/7z/split على الجهاز');
} else {
  const src = join(dir, 'src');
  execFileSync('mkdir', ['-p', src]);
  writeFileSync(join(src, 'creds.txt'), 'user: tariq\npassword: Mu1987ha\nhost: 3alamecom.com\n');
  writeFileSync(join(src, 'notes.md'), '# ملاحظات\nسطر عربي\n');
  const zipPath = join(dir, 'bundle.zip');
  execFileSync('zip', ['-q', '-r', zipPath, 'creds.txt', 'notes.md'], { cwd: src });
  const orig = readFileSync(zipPath);
  // نقسمه لثلاث أجزاء زي ما تيليجرام بيقسّم
  execFileSync('split', ['-b', String(Math.ceil(orig.length / 3)), '-d', '--additional-suffix=.001', zipPath, join(dir, 'part-')]);
  const { readdirSync } = await import('node:fs');
  const parts = readdirSync(dir).filter((f) => f.startsWith('part-')).sort().map((f) => join(dir, f));
  check('الأرشيف اتقسم لـ 3 أجزاء', parts.length === 3, String(parts.length));
  const setPath = join(dir, 'set.zip');
  const bytes = await concatToFile(parts, setPath);
  check('الملف الملزوق = الأرشيف الأصلي بايت ببايت', readFileSync(setPath).equals(orig), `${bytes} vs ${orig.length}`);
  const arc = extractArchiveAtPath({ path: setPath, ext: 'zip', passwords: [] });
  check('الأرشيف الملزوق اتفك من المسار', arc.text.includes('Mu1987ha'), JSON.stringify(arc).slice(0, 200));
  check('الملف اللي جاي من برّه ما بيتشالش', existsSync(setPath), 'x');
  // قراية انتقائية: نفس الأرشيف، بس بنفكّ النصي الصغير بس (المسار بتاع المجموعات الضخمة)
  const sel = extractTextFromPath({ path: setPath, ext: 'zip', selective: true });
  check('القراية الانتقائية بتطلع نفس النص', sel.text.includes('Mu1987ha'), JSON.stringify(sel).slice(0, 200));
  check('القراية الانتقائية بتقول قرت كام من كام', /\d+\/\d+ ملف/.test(sel.method), sel.method);
  const viaExtract = extractTextFromPath({ path: setPath, ext: 'zip' });
  check('extractTextFromPath بيفتح الأرشيف من المسار', viaExtract.text.includes('3alamecom.com'), JSON.stringify(viaExtract).slice(0, 160));
  // الملف الملزوق مش أرشيف: بيقول السبب مش بيرمي استثناء غامض
  const badPath = join(dir, 'bad.zip');
  writeFileSync(badPath, 'not a zip at all');
  let threw = '';
  try { extractTextFromPath({ path: badPath, ext: 'zip' }); } catch (e) { threw = String(e.message); }
  check('ملف تالف بيرمي رسالة مفهومة', threw.length > 0 && !/undefined/.test(threw), threw);
}

rmSync(dir, { recursive: true, force: true });
console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);

