// اللوج بيمشي على stdout بتاع GitHub Actions، والريبو عام — يعني أي حد بيقرا
// الـ Actions بيشوفه. أسامي ملفات صاحب البوت ونص رسايله ما ينفعش تطلع هناك.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { errorTag, shortChat } from '../runner/runtime.mjs';

test('نوع المشكلة بيطلع من غير أي اسم ملف', () => {
  const tag = errorTag("فشل الفتح: 7-Zip 26.00 · @logstester.txt: Can not open the file as archive");
  assert.ok(!tag.includes('logstester'), tag);
  assert.ok(tag.length < 40, tag);
});

test('أنواع المشاكل المعروفة ليها تاج واضح', () => {
  assert.equal(errorTag('Bad Request: wrong file_id or the file is temporarily unavailable'), 'تيليجرام: الملف مش متاح');
  assert.equal(errorTag('Too Many Requests: retry after 30'), '429');
  assert.equal(errorTag('ENOSPC: no space left on device'), 'مساحة');
});

test('آيدي الشات بيتقصر', () => {
  assert.equal(shortChat(-1005623236913), '…6913');
  assert.equal(shortChat('123'), '123');
});

test('اللوج ما بيطبعش عنوان الملف ولا نص الرسالة', () => {
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  assert.ok(!/const label = `\$\{job\.uid\} · \$\{job\.clean_title/.test(src), 'العنوان رجع في اللابل');
  assert.ok(!/log\(`رد → \$\{chatId\}.*slice\(0, 80\)/.test(src), 'نص الرد رجع في اللوج');
  assert.ok(!/من \$\{who\}:/.test(src), 'نص الرسالة الجاية رجع في اللوج');
  assert.ok(src.includes('${errorTag(reason)}'), 'رسالة الخطأ الخام رجعت في اللوج');
});

test('من غير STATE_KEY ما بيتحفظش نص صريح على ريبو عام', () => {
  const src = readFileSync(new URL('../runner/gha.mjs', import.meta.url), 'utf8');
  assert.ok(!src.includes('copyFileSync(dbPath, join(STATE_DIR, STATE_FILE))'), 'مسار النص الصريح رجع');
  assert.ok(src.includes('ممنوع نص صريح'), 'التحذير مش موجود');
  assert.ok(/else git\(\['add', '-f', 'heartbeat\.txt'\]/.test(src), 'ما بيرفعش غير النبضة');
});

test('عطل الشبكة بيتقال صريح، والملف المش متاح كمان', () => {
  assert.equal(errorTag('fetch failed'), 'الشبكة قطعت');
  assert.equal(errorTag('الجزء 1 (4194 ميجا) مش متاح: Bad Request: wrong file_id or the file is temporarily unavailable'), 'تيليجرام: الملف مش متاح');
});

test('أعطال الشبكة ما بتتحولش لـ failed نهائي', () => {
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  assert.match(src, /wrong file_id\|temporarily unavailable\|fetch failed/, 'الشبكة مش ضمن الأعطال المؤقتة');
});
