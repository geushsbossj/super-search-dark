// git بيتعلّق = البوت كله بيتجمّد (مفيش لوج ولا حفظ ولا حارس).
// السقف لازم يخلّيه يرمي بدل ما يعلّق.
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

// السقوف بتتقري وقت التحميل، فبنقصّرها قبل الاستيراد
process.env.GIT_TIMEOUT_MS = '700';
process.env.GIT_PUSH_TIMEOUT_MS = '900';
const { gitTimeoutFor, gitCall, GIT_TIMEOUT_MS, GIT_PUSH_TIMEOUT_MS } = await import('../runner/git-call.mjs');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

ok('push ليه سقف أوسع', gitTimeoutFor(['push', '-q']) === GIT_PUSH_TIMEOUT_MS);
ok('fetch ليه سقف أوسع', gitTimeoutFor(['fetch', '-q']) === GIT_PUSH_TIMEOUT_MS);
ok('الأوامر المحلية سقفها أقصر', gitTimeoutFor(['status']) === GIT_TIMEOUT_MS);
ok('من غير أوامر = السقف الافتراضي', gitTimeoutFor([]) === GIT_TIMEOUT_MS);
ok('السقف بيتقرا من البيئة', GIT_TIMEOUT_MS === 700 && GIT_PUSH_TIMEOUT_MS === 900, `${GIT_TIMEOUT_MS}/${GIT_PUSH_TIMEOUT_MS}`);

// git مزيّف بيقعد 30 ثانية: النداء لازم يرمي بعد السقف
const dir = mkdtempSync(join(tmpdir(), 'gittimeout-'));
const fake = join(dir, 'git');
writeFileSync(fake, '#!/bin/sh\nsleep 30\n');
chmodSync(fake, 0o755);
const t0 = Date.now();
let threw = null;
try {
  gitCall(['push'], dir, (cmd, args, opts) => execFileSync(fake, args, opts));
} catch (err) { threw = err; }
const took = (Date.now() - t0) / 1000;
ok('النداء المعلّق بيرمي خطأ', threw !== null, 'مفيش خطأ');
ok('بيرمي بعد السقف مش بعد 30 ثانية', took < 10, `${took} ث`);

rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail ? 1 : 0);
