// سياسة النسخ المحفوظة: تتحفظ مع مساحة مريحة، وتتشال أول ما المساحة تقل.
import { shouldKeepServerCopy, KEEP_CACHE_MIN_BYTES } from '../src/core/cache-policy.mjs';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };
const GB = 1024 ** 3;

ok('أرشيف مع 116 جيجا فاضي: يتحفظ', shouldKeepServerCopy({ isArchive: true, freeBytes: 116 * GB }));
ok('أرشيف مع 90 جيجا: يتحفظ', shouldKeepServerCopy({ isArchive: true, freeBytes: 90 * GB }));
ok('أرشيف مع 61 جيجا: يتشال (الحد بقى 85)', !shouldKeepServerCopy({ isArchive: true, freeBytes: 61 * GB }));
ok('أرشيف مع 7 جيجا: يتشال', !shouldKeepServerCopy({ isArchive: true, freeBytes: 7 * GB }));
ok('مش أرشيف: يتشال', !shouldKeepServerCopy({ isArchive: false, freeBytes: 116 * GB }));
ok('مساحة مش معروفة: يتحفظ', shouldKeepServerCopy({ isArchive: true, freeBytes: Number.POSITIVE_INFINITY }));
ok('الحد الافتراضي 85 جيجا', KEEP_CACHE_MIN_BYTES === 85 * GB, String(KEEP_CACHE_MIN_BYTES));

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
