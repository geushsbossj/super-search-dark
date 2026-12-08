// التوكن ما يوصلش لسطر لوج بالبناء، مش بالنسيان.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redactToken } from '../src/adapters/tg-download.mjs';

const FAKE = '9085710763:AAFBiGWFt3uqV37kFop44OFxyz123456789';

test('التوكن بيتشال من مسار السيرفر المحلي', () => {
  const s = redactToken(`/var/lib/telegram-bot-api/${FAKE}/documents/a.zip`);
  assert.ok(!s.includes('AAFBiGWF'), s);
  assert.ok(s.includes('documents/a.zip'), s);
});

test('التوكن بيتشال من رابط فيه bot<token>', () => {
  const s = redactToken(`https://api.telegram.org/file/bot${FAKE}/documents/a.zip`);
  assert.ok(!s.includes('AAFBiGWF'), s);
});

test('دالة اللوج نفسها بتنضّف (حماية من الرجوع)', () => {
  const runtime = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  const lines = runtime.split('\n');
  const at = lines.findIndex((l) => l.includes('const log = (...a)'));
  assert.ok(at >= 0, 'مفيش دالة لوج');
  const block = lines.slice(at, at + 5).join('\n');
  assert.match(block, /redactToken/, 'اللوج مش بينضّف: ' + block);
});

test('حفظ اللوج على فرع الحالة بينضّف كمان', () => {
  const gha = readFileSync(new URL('../runner/gha.mjs', import.meta.url), 'utf8');
  const fn = gha.slice(gha.indexOf('export function saveLogTail'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.match(body, /redactToken/, 'حفظ اللوج مش بينضّف');
});

test('سطر التقدّم مربوط بنبضة الحياة', () => {
  const gha = readFileSync(new URL('../runner/gha.mjs', import.meta.url), 'utf8');
  assert.match(gha, /const progressTick = async/, 'مفيش دالة تقدّم');
  const beat = gha.slice(gha.indexOf('const beat = async'));
  assert.match(beat.slice(0, 400), /progressTick\(\)/, 'مش متنادى من النبضة');
  assert.match(gha, /queued > 50 \? 2 \* 3600 : 12 \* 3600/, 'الفترة مش 2 ساعة/12 ساعة');
});

test('صبر الأجزاء أطول من الملف الكبير (12 دقيقة مش 90 ثانية)', () => {
  const src = readFileSync(new URL('../runner/runtime.mjs', import.meta.url), 'utf8');
  const at = src.indexOf('الجزء الواحد ممكن يكون 4 جيجا');
  assert.ok(at > 0, 'التعليق مش موجود');
  const block = src.slice(at, at + 1200);
  assert.match(block, /PART_RETRY_ATTEMPTS \|\| 48/, block.slice(0, 300));
  assert.match(block, /fixedDelay: true/);
});
