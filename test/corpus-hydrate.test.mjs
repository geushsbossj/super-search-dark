// التشغيل الجديد لازم يبدأ بالمانيفست والأرقام اللي التشغيل اللي قبله سابهم،
// مش من صفر.
//
// الحكاية: في الوضع الانتقائي القطع بتتنزّل وقت الحاجة، فمفيش قطعة محمّلة عند
// البداية. `hydrateCounts` كان بيقارن عدد القطع المحفوظ بعدد اللي محمّل
// (صفر)، فالمقارنة تفشل، والأرقام المحفوظة تترمى، و`uidCharsCache` يفضل
// فاضي. بعدها خطوة المقارنة في runner/gha.mjs بتشوف كل ملف متعلّم «مفهرس»
// ومش موجود في الكاش، فتشيل علامته: "🔎 132 ملف كان متعلّم إنه محفوظ ونصه
// مش في القطع". يعني الفهرس بيتبني من الأول كل تشغيل، والملفات بتتنزّل تاني.
//
// الاختبار ده بيثبت: (١) الأرقام المحفوظة بتتحمّل في الوضع الانتقائي،
// (٢) علامات الملفات بتفضل موجودة، (٣) لو قطعة من البصمة المحفوظة ضاعت من
// المانيڤست فعلاً، الأرقام ما بتتحمّلش (مش بنثق في أرقام بتشاور على حاجة
// مش موجودة)، (٤) الوضع العادي لسه صارم زي ما كان.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const dir = mkdtempSync(join(tmpdir(), 'reven-hydrate-'));
const manifest = [{ n: 1, asset: 'a1', items: 2 }, { n: 2, asset: 'a2', items: 3 }, { n: 3, asset: 'a3', items: 1 }];

// الأرقام اللي التشغيل اللي فات حفظها: ٣ قطع، وملفين مفهرسين.
const saved = {
  pieces: 3,
  fingerprint: '1,2,3',
  trusted: true,
  totals: { books: 2, lines: 900, chars: 45000 },
  uidChars: { 'uid-one': 20000, 'uid-two': 25000 },
};

async function corpusWith(env) {
  const old = process.env.CORPUS_SELECTIVE;
  if (env === undefined) delete process.env.CORPUS_SELECTIVE;
  else process.env.CORPUS_SELECTIVE = env;
  const mod = await import(`../runner/corpus.mjs?x=${Math.random()}`);
  const c = mod.createCorpus({ dir, manifest, log: () => {} });
  if (old === undefined) delete process.env.CORPUS_SELECTIVE;
  else process.env.CORPUS_SELECTIVE = old;
  return c;
}

// ١) انتقائي: الأرقام المحفوظة بتتحمّل والعلامات بتفضل
{
  const c = await corpusWith('1');
  const ok = c.hydrateCounts(saved);
  check('انتقائي: الأرقام المحفوظة بتتحمّل', ok === true, String(ok));
  const known = await c.knownUids();
  check('انتقائي: علامة الملف الأول لسه موجودة', known.has('uid-one'), JSON.stringify([...known]));
  check('انتقائي: علامة الملف التاني لسه موجودة', known.has('uid-two'), JSON.stringify([...known]));
  check('انتقائي: الملف بيتحسب مفهرس', c.has('uid-one') === true, String(c.has('uid-one')));
  const chars = await c.uidChars();
  check('انتقائي: حروف كل ملف زي ما هي', chars.get('uid-one') === 20000 && chars.get('uid-two') === 25000, JSON.stringify([...chars]));
  const t = c.totals ? await c.totals() : null;
  check('انتقائي: الإجمالي من الأرقام المحفوظة مش صفر', t && t.books === 2 && t.lines === 900, JSON.stringify(t));
}

// ٢) انتقائي + قطعة من البصمة ضاعت من المانيڤست = مش بنثق
{
  const c = await corpusWith('1');
  const missingPiece = { ...saved, fingerprint: '1,2,9' };
  const ok = c.hydrateCounts(missingPiece);
  check('قطعة ضايعة: الأرقام ما بتتحمّلش', ok === false, String(ok));
}

// ٣) متعلّمة إنها ناقصة = مش بنثق (زي ما كان)
{
  const c = await corpusWith('1');
  const ok = c.hydrateCounts({ ...saved, trusted: false });
  check('أرقام متعلّمة ناقصة ما بتتحمّلش', ok === false, String(ok));
}

// ٤) الوضع العادي لسه صارم: عدد القطع لازم يطابق المحمّل
{
  const c = await corpusWith(undefined);
  const ok = c.hydrateCounts(saved);
  check('عادي: عدد القطع مش مطابق = ما بتتحمّلش', ok === false, String(ok));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
