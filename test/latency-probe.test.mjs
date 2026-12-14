// زمن الرد: الرقم اللي المستخدم بيحسه، مقاس على نفس مسار الرد الحقيقي.
// الاختبار ده بيحرس: (١) إن القياس بيمشي على searchAndReply نفسها مش على
// نسخة منها، (٢) إن الاسم/الكويري ما بيطلعش في اللوج، (٣) إن فشل استعلام
// ما بيضيّعش باقي القياس، (٤) إن الجولة التانية بتعيد نفس الاستعلامات.
import { measureChatLatency, pickLatencyQueries, stubMessenger } from '../runner/latency-probe.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

const row = (title, status = 'done') => ({ uid: `u${title.length}`, title, clean_title: title, text_status: status });

// ١) اختيار الاستعلامات: من أسماء حقيقية مقروءة بس
{
  const rows = [
    row('كورس المونتاج الاحترافي على بريمير كامل', 'done'),
    row('ملف لسه ما اتقراش خالص هنا', 'listed'),
    row('قصير', 'done'),
    row('كورس الجرافيك موشن من الصفر للاحتراف', 'done'),
    row('كورس التسويق الرقمي المتقدم جدا', 'done'),
  ];
  const qs = pickLatencyQueries(rows, 3);
  check('بياخد من الملفات المقروءة بس', qs.every((q) => !q.includes('اتقراش')), JSON.stringify(qs));
  check('بياخد ٣ استعلامات', qs.length === 3, String(qs.length));
  check('الاستعلام ٣ كلمات من اسم الملف', qs[0] === 'كورس المونتاج الاحترافي', qs[0]);
  check('مفيش امتداد في الاستعلام', !qs.some((q) => /\.[A-Za-z]{2,5}$/.test(q)), JSON.stringify(qs));
}

// ٢) القياس بيمشي على searchAndReply الحقيقية ويسجّل الزمن
{
  const seen = [];
  const searchAndReply = async ({ store, messenger }, q) => {
    seen.push(q);
    await messenger.sendText('c', 'بيدوّر…');
    await messenger.sendText('c', '5 نتيجة');
    await messenger.sendDocument('c', { buffer: new Uint8Array(1200), filename: 'results.txt' });
    return { total: 5 };
  };
  const store = { recent: async () => [row('كورس المونتاج الاحترافي على بريمير'), row('كورس الجرافيك موشن كامل جدا')] };
  const lines = [];
  const out = await measureChatLatency({ store, searchAndReply, chatId: 1, n: 2, rounds: 2, log: (m) => lines.push(m) });
  check('القياستين اشتغلوا', out.ok === true && out.results.length === 4, JSON.stringify(out.results?.length));
  check('نفس الاستعلامات في الجولة التانية', seen.length === 4 && seen[0] === seen[2] && seen[1] === seen[3], JSON.stringify(seen));
  check('الزمن متسجل', out.results.every((r) => Number.isFinite(r.ms) && r.ms >= 0), JSON.stringify(out.results));
  check('عدد النتايج متسجل', out.results.every((r) => r.total === 5), JSON.stringify(out.results.map((r) => r.total)));
  check('حجم ملف النتائج متسجل', out.results.every((r) => r.bytes === 1200), JSON.stringify(out.results.map((r) => r.bytes)));
  check('السطر فيه الجولة والزمن', lines.some((l) => l.includes('جولة 2') && l.includes('مللي')), lines[0]);
  // ⚠️ اللوج عام: ممنوع اسم الملف أو الكويري فيه
  check('مفيش اسم ملف في اللوج', !lines.some((l) => l.includes('المونتاج')), lines.join(' | '));
  check('مفيش رقم الملف في اللوج', !lines.some((l) => /u\d/.test(l)), lines.join(' | '));
}

// ٣) استعلام بيرمي ما بيضيّعش باقي القياس
{
  let n = 0;
  const searchAndReply = async ({ messenger }) => {
    n += 1;
    if (n === 1) throw new Error('الديسك مليان');
    await messenger.sendText('c', '1 نتيجة');
    return { total: 1 };
  };
  const store = { recent: async () => [row('كورس المونتاج الاحترافي على بريمير'), row('كورس الجرافيك موشن كامل جدا')] };
  const out = await measureChatLatency({ store, searchAndReply, chatId: 1, n: 2, rounds: 1, log: () => {} });
  check('الفشل متسجل والقياس كمّل', out.ok === true && out.results.length === 2 && out.results[0].err.includes('الديسك'), JSON.stringify(out.results));
  check('اللي بعده اتقاس', out.results[1].total === 1 && !out.results[1].err, JSON.stringify(out.results[1]));
}

// ٤) مفيش ملفات مقروءة = بيقول كده، مش رقم وهمي
{
  const store = { recent: async () => [row('ملف لسه ما اتقراش خالص', 'listed')] };
  const lines = [];
  const out = await measureChatLatency({ store, searchAndReply: async () => ({ total: 0 }), chatId: 1, log: (m) => lines.push(m) });
  check('مفيش قياس من غير ملفات', out.ok === false && out.reason === 'مفيش ملفات مقروءة', JSON.stringify(out));
  check('وبيقولها في اللوج', lines.some((l) => l.includes('مفيش ملف مقروء')), lines.join(' | '));
}

// ٥) الـ messenger الوهمي بيسجّل اللي اتبعت من غير ما يبعت حاجة
{
  const m = stubMessenger({});
  await m.sendText(7, 'أهلاً');
  await m.sendDocument(7, { buffer: new Uint8Array(9) });
  check('الوهمي بيسجّل رسالتين', m.sent.length === 2 && m.sent[0].chars === 5 && m.sent[1].bytes === 9, JSON.stringify(m.sent));
}

// ٦) كل رقم بيتسلّم لحظة ما يتقاس — التشغيل ممكن يخلص في نص القياس
{
  const got = [];
  const searchAndReply = async ({ messenger }) => { await messenger.sendText('c', '1 نتيجة'); return { total: 1 }; };
  const store = { recent: async () => [row('كورس المونتاج الاحترافي على بريمير'), row('كورس الجرافيك موشن كامل جدا')] };
  const out = await measureChatLatency({ store, searchAndReply, chatId: 1, n: 2, rounds: 1, log: () => {}, onResult: async (r) => { got.push(r.i); } });
  check('الرقم بيتسلّم بعد كل استعلام', got.length === 2 && got[0] === 1 && got[1] === 2, JSON.stringify(got));
  check('والتسليم مش بيغيّر النتيجة', out.results.length === 2, String(out.results.length));
}

// ٧) وضع السقوف: نفس الاستعلام بأكتر من سقف، وكل سقف بيتظبط قبل النداء
{
  const seenCaps = [];
  const searchAndReply = async ({ messenger }) => {
    seenCaps.push(process.env.CORPUS_CHAT_BYTES);
    await messenger.sendText('c', '2 نتيجة');
    return { total: 2 };
  };
  const store = { recent: async () => [row('كورس المونتاج الاحترافي على بريمير')] };
  const before = process.env.CORPUS_CHAT_BYTES;
  const out = await measureChatLatency({ store, searchAndReply, chatId: 1, caps: [500, 150, 64], log: () => {} });
  check('بيمشي على السقوف بالترتيب', JSON.stringify(seenCaps) === JSON.stringify([String(500 * 1024 * 1024), String(150 * 1024 * 1024), String(64 * 1024 * 1024)]), JSON.stringify(seenCaps));
  check('بيرجّع سطر لكل سقف', out.results.length === 3 && out.results[1].capMb === 150, JSON.stringify(out.results.map((r) => r.capMb)));
  check('بيرجّع السقف زي ما كان', (before === undefined ? process.env.CORPUS_CHAT_BYTES === undefined : process.env.CORPUS_CHAT_BYTES === before), String(process.env.CORPUS_CHAT_BYTES));
}

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('فشل:', bad.join(' · ')); process.exit(1); }
