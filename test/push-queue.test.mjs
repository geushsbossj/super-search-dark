// دفع الحالة: السبب الحقيقي لازم يبان في اللوج، والدفع لازم يبقى واحد في المرة.
// الاتنين دول كانوا سبب فشل حفظ واحد من كل سبعة: اللوج كان بيطبع "To https://…"
// (أول سطر في stderr) والسبب الحقيقي كان في السطر اللي بعده، والنبضة والحفظ
// كانوا بيدفعوا مع بعض على نفس المستودع.
import { pushErrorText, makePushQueue } from '../runner/push.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

// ١) نص الخطأ: بيتخطى العنوان ويجيب السبب
const stderr = [
  'To https://github.com/geushsbossj/super-search-dark.git',
  ' ! [rejected]        HEAD -> state (fetch first)',
  'error: failed to push some refs to \'https://github.com/x/y.git\'',
  '',
].join('\n');
const why = pushErrorText(stderr);
check('العنوان مش هو السبب', !why.startsWith('To '), why);
check('السبب الحقيقي ظاهر', why.includes('rejected') || why.includes('failed to push'), why);
check('مفيش سطور فاضية', !why.includes('\n\n'), JSON.stringify(why));

// ٢) قفل محلي: رسالة مختلفة وبرضه بتوصل
const lock = 'To https://github.com/x/y.git\nremote: error: cannot lock ref \'refs/heads/state\': Unable to create lock file';
check('قفل الريف بيبان', pushErrorText(lock).includes('cannot lock ref'), pushErrorText(lock));
check('remote: بتتشال', !pushErrorText(lock).startsWith('remote:'), pushErrorText(lock));

// ٣) من غير أي سبب: بيقول كده بدل ما يسيب اللوج فاضي
check('من غير سبب مكتوب', pushErrorText('') === 'من غير سبب مكتوب', pushErrorText(''));
check('سطر العنوان لوحده مش سبب', pushErrorText('To https://github.com/x/y.git\n').includes('من غير سبب'), pushErrorText('To https://github.com/x/y.git\n'));

// ٤) الطابور: نداءين في نفس الوقت = دفع واحد
let started = 0; let release;
const gate = new Promise((r) => { release = r; });
const q = makePushQueue(async () => { started += 1; await gate; return true; });
const p1 = q.run('state');
const p2 = q.run('state');
await Promise.resolve(); // الطابور بيبدأ في ميكروتاسك
check('دفع واحد بس بدأ', started === 1, String(started));
check('النداء التاني اتخطى', q.skipped() === 1, String(q.skipped()));
check('الطابور مشغول', q.busy() === true, String(q.busy()));
release();
await Promise.all([p1, p2]);
check('الطابور فضى بعد الخلاص', q.busy() === false, String(q.busy()));
const p3 = q.run('state');
await p3;
check('دفع جديد بعد ما فضى', started === 2, String(started));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
