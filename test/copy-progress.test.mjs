// نسخ الملفات الكبيرة لازم ما يجمّدش البوت: حلقة الأحداث تفضل شغالة
// (النبضة والحارس) والبايتات بتتحرك في اللوج.
import { copyFileWithProgress } from '../src/adapters/tg-download.mjs';
import { writeFileSync, mkdtempSync, statSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const dir = mkdtempSync(join(tmpdir(), 'copytest-'));
const src = join(dir, 'src.bin');
const dest = join(dir, 'dest.bin');
const MB = 1024 * 1024;
writeFileSync(src, Buffer.alloc(24 * MB, 7));

// الحلقة لازم تفضل بتلف أثناء النسخ
let ticks = 0;
const timer = setInterval(() => { ticks += 1; }, 5);
const seen = [];
const n = await copyFileWithProgress(src, dest, { onByte: (d) => seen.push(d), everyMs: 0 });
clearInterval(timer);

ok('الحجم المنسوخ زي الأصل', n === statSync(src).size, `${n} != ${statSync(src).size}`);
ok('الملف الوجهة بنفس الحجم', statSync(dest).size === statSync(src).size);
ok('المحتوى سليم', readFileSync(dest).equals(readFileSync(src)));
ok('البايتات اتبلّغت أثناء النسخ', seen.length > 0, String(seen.length));
ok('الحلقة فضلت شغالة (مفيش تجميد)', ticks > 0, `ticks=${ticks}`);

// ملف مش موجود = خطأ واضح، مش تعليق
let threw = false;
try { await copyFileWithProgress(join(dir, 'nope.bin'), join(dir, 'x.bin')); } catch { threw = true; }
ok('ملف مش موجود بيرمي خطأ', threw);

rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
