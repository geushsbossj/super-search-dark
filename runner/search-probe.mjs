// مسبار البحث: بيقيس اللي المستخدم بيشوفه بالظبط، مش اللي اتحمّل صدفة.
//
// ليه ملف لوحده؟ لأن أول مرة قِسنا فيها كان الرقم غلط: المسبار كان بينده
// البحث على طول من غير ما يفتح القطع اللي فيها الكلمة، فقعد يبحث في القطعتين
// اللي اتحمّلوا في أول دقيقتين من التشغيل وطلع صفر — والصفر ده كان بيوصف
// المسبار مش البحث. القاعدة اللي الملف ده بيحرسها: **قبل أي قياس، افتح
// القطع اللي الكلمة موجودة فيها**، واطبع كام قطعة اتفتحت من كام مرشح عشان
// الرقم يبقى مفهوم.
//
// ممنوع هنا أي نص من الملفات: اللوج اللي بيتكتب فيه ده لوج Actions عام،
// فأي حد يقدر يقراه. بنطبع الكود والامتداد والعدد بس.
export async function probeSearch(corpus, queries = [], { log = () => {}, limit = 10 } = {}) {
  const out = [];
  const list = (Array.isArray(queries) ? queries : String(queries || '').split('|'))
    .map((x) => String(x).trim())
    .filter(Boolean);
  for (const one of list) {
    const toks = one.split(/\s+/).filter(Boolean);
    let opened = null;
    let openErr = '';
    // ١) افتح اللي البحث محتاجه. لو فشل، بنكمل — بس بنقول إنه فشل.
    try {
      if (corpus && typeof corpus.ensurePiecesFor === 'function') opened = await corpus.ensurePiecesFor(toks);
    } catch (err) {
      openErr = String(err?.message || err).slice(0, 80);
    }
    // ٢) اقيس.
    const hits = corpus && typeof corpus.search === 'function' ? corpus.search(toks, { limit }) : [];
    const top = hits.slice(0, 5).map((h, i) => `${i + 1}.${h.uid || '?'}/${h.ext || '?'}`).join(' ');
    const cand = opened && Number.isFinite(Number(opened.candidates)) ? Number(opened.candidates) : null;
    const open = opened && Number.isFinite(Number(opened.opened)) ? Number(opened.opened) : null;
    const pieces = cand === null ? '' : ` · قطع ${open || 0}/${cand}`;
    const warn = openErr ? ` · فتح القطع فشل: ${openErr}` : '';
    log(`بحث اختبار: "${one}" · ${hits.length} نتيجة${pieces}${warn} · الترتيب ${top || 'مفيش'}`);
    out.push({ query: one, hits: hits.length, opened: open, candidates: cand, top: hits.slice(0, 5).map((h) => ({ uid: h.uid, ext: h.ext })) });
  }
  return out;
}
