// اختبار استخراج النص على ملفات حقيقية (fixtures) + قواعد الـ extract.
//   node test/extract.test.mjs

import { countLines } from '../src/core/extract.js';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractText, cleanSubtitles, unzipEntries, xmlToText } from '../extractor/extract-text.mjs';
import { planExtraction, applyExtractedText, MAX_DOWNLOAD_BYTES } from '../src/core/extract.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const fx = (name) => readFileSync(join(HERE, 'fixtures', name));

let pass = 0;
const failures = [];
function check(name, ok, extra = '') {
  if (ok) {
    pass += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL  ${name}${extra ? `  →  ${String(extra).slice(0, 200)}` : ''}`);
  }
}

console.log('\n▸ استخراج النص');

const txt = extractText({ buffer: fx('sample.txt'), ext: 'txt', mime: 'text/plain' });
check('txt: النص العربي موجود', txt.text.includes('الشبكات'), txt.text);
check('txt: النص الإنجليزي موجود', txt.text.includes('TCP/IP'), txt.text);

const srt = extractText({ buffer: fx('sample.srt'), ext: 'srt', mime: 'application/x-subrip' });
check('srt: الكلام موجود', srt.text.includes('المتغيرات'), srt.text);
check('srt: التوقيتات اتشالت', !srt.text.includes('-->') && !srt.text.includes('00:00'), srt.text);

const pdf = extractText({ buffer: fx('sample.pdf'), ext: 'pdf', mime: 'application/pdf' });
check('pdf: النص اتقرا', pdf.text.includes('Python course lesson one'), pdf.text);

const docx = extractText({ buffer: fx('sample.docx'), ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
check('docx: العربي اتقرا', docx.text.includes('مقدمة في البرمجة'), docx.text);
check('docx: الإنجليزي اتقرا', docx.text.includes('loops and conditions'), docx.text);
check('docx: مفيش XML خام', !docx.text.includes('<w:'), docx.text);

const mp4 = extractText({ buffer: fx('sample.mp4'), ext: 'mp4', mime: 'video/mp4' });
check('mp4: الترجمة المدمجة اتقرأت', mp4.text.includes('embedded subtitle'), mp4.text);

let threw = false;
try {
  extractText({ buffer: Buffer.from('x'), ext: 'bin', mime: 'application/octet-stream' });
} catch {
  threw = true;
}
check('نوع مش مدعوم بيرمي خطأ واضح', threw);

console.log('\n▸ أدوات مساعدة');
check('unzip بيلاقي ملفات الـ docx', unzipEntries(fx('sample.docx')).has('word/document.xml'));
check('xmlToText بيشيل الوسوم', !xmlToText('<w:p><w:r><w:t>مرحبا</w:t></w:r></w:p>').includes('<'));
check('تنضيف الترجمة بيمنع التكرار', cleanSubtitles('1\n00:00:00,000 --> 00:00:01,000\nأهلاً\n\n2\n00:00:02,000 --> 00:00:03,000\nأهلاً') === 'أهلاً');

console.log('\n▸ قرارات الاستخراج');
check('PDF صغير → في الطابور', planExtraction({ ext: 'pdf', mime_type: 'application/pdf', size: 1000 }).status === 'queued');
check('صورة → مش قابلة للاستخراج', planExtraction({ ext: 'jpg', mime_type: 'image/jpeg', size: 1000 }).status === 'skipped');
const huge = planExtraction({ ext: 'pdf', mime_type: 'application/pdf', size: 6 * 1024 * 1024 * 1024 });
check('6 جيجا بيدخل الطابور — مفيش سقف حجم', huge.status === 'queued', huge.reason);
const capped = planExtraction({ ext: 'pdf', mime_type: 'application/pdf', size: 60 * 1024 * 1024 }, 20 * 1024 * 1024);
check('لو حددت سقف بنفسك، بيتخطى بسبب السقف', capped.status === 'skipped', capped.reason);
check('حجم مش معروف → مش قابلة', planExtraction({ ext: 'pdf', size: 0 }).status === 'skipped');

console.log('\n▸ تحويل النص لحقول البحث');
const item = { title: 'محاضرة الشبكات.pdf', clean_title: 'محاضرة الشبكات', tags: '', category: 'course', ext: 'pdf' };
const applied = applyExtractedText(item, '  الشبكات   والبروتوكولات TCP IP وشرح   مفصل  ', 1200);
check('النص اتخزن', applied.status === 'done' && applied.text_excerpt.includes('البروتوكولات'), applied);
check('المقاطع فيها كلمة من جوه الملف', applied.chunks.some((c) => c.text.includes('البروتوكولات')), JSON.stringify(applied.chunks?.[0]));
check('نص البحث فيه الاسم كمان', applied.search_text.includes('شبكات'), applied.search_text);

const trimmed = applyExtractedText(item, 'ا'.repeat(5000), 100);
check('النص بيتقصّر عند السقف', trimmed.text_excerpt.length === 100, trimmed.text_excerpt.length);

const empty = applyExtractedText(item, '   ', 1200);
check('نص فاضي → skipped', empty.status === 'skipped', empty);


// ── عدّ السطور: بالظبط، من غير تقدير ──
check('ملف فاضي = 0 سطر', countLines('') === 0, String(countLines('')));
check('نص من غير سطر جديد = سطر واحد', countLines('abc') === 1, String(countLines('abc')));
check('3 سطور', countLines('a\nb\nc') === 3, String(countLines('a\nb\nc')));
check('CRLF بيتحسب سطر واحد', countLines('a\r\nb\r\nc') === 3, String(countLines('a\r\nb\r\nc')));
check('الاستخراج بيسجّل سطور النص الأصلي', applyExtractedText({ title: 'x.txt', ext: 'txt' }, 'سطر أول\nسطر تاني\nسطر تالت كمان').lines === 3, 'x');

console.log(`\n${'─'.repeat(50)}`);

// ── مرحلة الأسماء ما تبقاش نص ──
// الكوربس اتبنى على قوايم أسماء الأرشيف (٠.١٪ عربي في الفهرس كله)، فالقايمة
// بقيت تتسجل كـ listed من غير نص ولا مقاطع.
{
  const listing = 'دورة المونتاج\nzip · 0.0 ميجا · 3 مدخل\nS01E01.720p.mkv\nLesson_02_Notes.pdf';
  const r = applyExtractedText({ title: 'دورة المونتاج', ext: 'zip' }, listing, 1200, { namesOnly: true });
  console.log(r.status === 'listed' && r.text_excerpt === '' && (r.chunks || []).length === 0
    ? '  PASS  قايمة الأسماء مش نص' : `  FAIL  قايمة الأسماء لسه نص: ${JSON.stringify({ s: r.status, e: r.text_excerpt.length, c: (r.chunks || []).length })}`);
  console.log(r.names_only === true ? '  PASS  معلّمة names_only' : '  FAIL  مش معلّمة');
  // ونفس النص لو محتوى حقيقي بيتخزن عادي
  const real = applyExtractedText({ title: 'درس', ext: 'txt' }, 'هذا نص عربي حقيقي عن المونتاج والتصوير في المشاريع الصغيرة', 1200);
  console.log(real.status === 'done' && real.text_excerpt.length > 20 ? '  PASS  المحتوى الحقيقي بيتخزن' : '  FAIL  المحتوى الحقيقي اتأثر');
}

console.log(`النتيجة: ${pass} نجح، ${failures.length} فشل`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
}
process.exit(failures.length ? 1 : 0);
