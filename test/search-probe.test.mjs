// مسبار البحث: الرقم اللي بيتكتب في اللوج لازم يوصف البحث، مش اللي اتحمّل صدفة.
// الاختبار ده بيحرس حاجتين: (١) إن القطع بتتفتح قبل القياس، و(٢) إن السطر
// المطبوع فيه العدد وكام قطعة اتفتحت من كام — من غير أي اسم ملف.
import { probeSearch } from '../runner/search-probe.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

// كوربس مزيّف بيسجّل ترتيب النداءات.
const fakeCorpus = ({ hits = [], opened = 0, candidates = 0, ensureThrows = false } = {}) => {
  const calls = [];
  return {
    calls,
    async ensurePiecesFor(tokens) {
      calls.push(['ensure', tokens.join(' ')]);
      if (ensureThrows) throw new Error('الديسك مليان');
      return { opened, candidates };
    },
    search(tokens, opts) {
      calls.push(['search', tokens.join(' '), opts && opts.limit]);
      return hits;
    },
  };
};

// ١) القطع بتتفتح قبل البحث، وبالترتيب
{
  const c = fakeCorpus({ hits: [{ uid: 'abc12345', ext: 'txt' }], opened: 3, candidates: 9 });
  const lines = [];
  await probeSearch(c, ['طماطمايه'], { log: (m) => lines.push(m) });
  check('القطع بتتفتح قبل البحث', c.calls.length === 2 && c.calls[0][0] === 'ensure' && c.calls[1][0] === 'search', JSON.stringify(c.calls));
  check('الكلمة بتوصل للفتح زي ما هي', c.calls[0][1] === 'طماطمايه', c.calls[0][1]);
  check('البحث بياخد حد النتايج', c.calls[1][2] === 10, String(c.calls[1][2]));
  check('السطر فيه العدد الصحيح', lines[0].includes('1 نتيجة'), lines[0]);
  check('السطر بيقول كام قطعة اتفتحت من كام', lines[0].includes('قطع 3/9'), lines[0]);
  check('السطر فيه الكود والامتداد', lines[0].includes('abc12345/txt'), lines[0]);
}

// ٢) صفر نتيجة بيتكتب "مفيش" مش نتيجة وهمية
{
  const c = fakeCorpus({ hits: [], opened: 0, candidates: 0 });
  const lines = [];
  await probeSearch(c, ['زبرجدقمر'], { log: (m) => lines.push(m) });
  check('صفر نتيجة بيبان صفر', lines[0].includes('0 نتيجة'), lines[0]);
  check('صفر نتيجة مكتوب مفيش', lines[0].includes('مفيش'), lines[0]);
}

// ٣) كذا كلمة مفصولة بـ | كل واحدة بتفتح قطعها لوحدها
{
  const c = fakeCorpus({ hits: [{ uid: 'u1', ext: 'zip' }], opened: 1, candidates: 2 });
  const lines = [];
  const res = await probeSearch(c, 'طماطم|طماطمايه', { log: (m) => lines.push(m) });
  const ensures = c.calls.filter((x) => x[0] === 'ensure').map((x) => x[1]);
  // الترتيب بيلف بالساعة، فالمهم إن الكلمتين اتفتحوا، مش مين الأول
  check('كل كلمة ليها فتح لوحدها', ensures.length === 2 && ensures.includes('طماطم') && ensures.includes('طماطمايه'), JSON.stringify(ensures));
  check('سطر لكل كلمة', lines.length === 2, String(lines.length));
  check('النتايج بترجع للنداء', res.length === 2 && res[0].hits === 1 && res[0].opened === 1, JSON.stringify(res));
}

// ٤) فشل فتح القطع ما يمنعش القياس، بس لازم يبان
{
  const c = fakeCorpus({ hits: [{ uid: 'u2', ext: 'txt' }], ensureThrows: true });
  const lines = [];
  await probeSearch(c, ['طماطم'], { log: (m) => lines.push(m) });
  check('فشل الفتح مش بيوقف البحث', c.calls.some((x) => x[0] === 'search'), JSON.stringify(c.calls));
  check('فشل الفتح مكتوب في السطر', lines[0].includes('فتح القطع فشل'), lines[0]);
}

// ٥) من غير كوربس خالص: صفر وبدون استثناء
{
  const lines = [];
  await probeSearch(null, ['طماطم'], { log: (m) => lines.push(m) });
  check('من غير كوربس: صفر نتيجة', lines[0].includes('0 نتيجة'), lines[0]);
}

// ٦) ممنوع اسم ملف في السطر (اللوج عام)
{
  const c = fakeCorpus({ hits: [{ uid: 'uid12345', ext: 'pdf', title: 'كورس طماطمايه.pdf' }], opened: 1, candidates: 1 });
  const lines = [];
  await probeSearch(c, ['طماطمايه'], { log: (m) => lines.push(m) });
  check('اسم الملف مش بيطلع في اللوج', !lines[0].includes('كورس طماطمايه'), lines[0]);
}

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }

// ── المسبار يستنى الفهارس قبل ما يقيس ──
{
  const { awaitIndexes } = await import('../runner/search-probe.mjs');
  let done = false;
  const slow = new Promise((r) => setTimeout(() => { done = true; r('ok'); }, 60));
  const res = await awaitIndexes([slow], { timeoutMs: 5000 });
  check('القياس بيستنى الفهارس تخلص', done === true && res.ready === true, JSON.stringify(res));
  const logs = [];
  const t0 = Date.now();
  const res2 = await awaitIndexes([new Promise(() => {})], { timeoutMs: 120, log: (m) => logs.push(m) });
  check('فهرس ما خلصش: بيقول كده وما يعلّقش', res2.timedOut === true && Date.now() - t0 < 2000, JSON.stringify(res2));
  check('التحذير مكتوب في اللوج', logs.length === 1 && logs[0].includes('ما خلصتش'), JSON.stringify(logs));
  const res3 = await awaitIndexes([], { timeoutMs: 100 });
  check('من غير فهارس: جاهز على طول', res3.ready === true, JSON.stringify(res3));
  const res4 = await awaitIndexes([Promise.reject(new Error('x'))], { timeoutMs: 500 });
  check('فهرس فشل ما يوقفش القياس', res4.ready === true, JSON.stringify(res4));
}
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed (with indexes)`);
if (fail) process.exit(1);

// التناوب: الكلمة التانية لازم تاخد دورها الأول في نص التشغيلات.
{
  const { probeSearch: ps } = await import('../runner/search-probe.mjs');
  const order = [];
  const c = { async ensurePiecesFor(t) { order.push(t.join(' ')); return { opened: 0, candidates: 0 }; }, search() { return []; } };
  await ps(c, 'أ|ب', { log: () => {} });
  const hour = Math.floor(Date.now() / 3600000);
  const expectFirst = hour % 2 === 0 ? 'أ' : 'ب';
  check('الترتيب بيلف بالساعة', order[0] === expectFirst, `${order[0]} (الساعة ${hour})`);
  check('الكلمتين بيتقاسوا', order.length === 2, String(order.length));
}
console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed (alternation)`);
if (fail) process.exit(1);
