// سطر تقدّم القراية الكاملة: الرقم كان بيطبع مرة واحدة عند بداية التشغيل،
// فالمتابعة كانت بتستنتج التقدّم من سطور "خلصت ملف" بدل رقم. السطر ده بيطبع
// كل شوية، ومعاه الفرق عن آخر طبع — عشان الرقم يبقى مقروء وهو شغال.
export function fullTextLine({ now = 0, prev = null, listed = 0, pending = 0 } = {}) {
  const delta = prev === null ? null : Number(now) - Number(prev);
  const deltaText = delta === null ? 'أول قراية' : `${delta >= 0 ? '+' : ''}${delta} من آخر طبع`;
  return `📊 قراية كاملة: ${Number(now)} ملف · ${deltaText} · متسجل بالأسماء: ${Number(listed)} · لسه ما اتلمسش: ${Number(pending)}`;
}

// حالات الملفات كلها على سطر واحد. الحاجة اللي السطر ده بيمنعها: إن حد يسأل
// «فين باقي الملفات؟» وما يلاقيش إجابة، فيفتكر إن فيه ملفات ضاعت. كل ملف في
// حالة واحدة من دول، ومجموعهم هو الإجمالي (ولا حاجة بتتشال في صمت).
// أرقام بس — مفيش أسماء ولا أكواد: اللوج ده عام.
export function queueStatesLine(st = {}, chars = null) {
  const t = st.text || {};
  const n = (v) => Number(v || 0);
  // «مستني قراية» = اللي في الطابور + اللي عدّى مرحلة الأسماء بس. الرقم ده
  // هو اللي بيفسّر «خلص 759 مقابل مقروء 157»: «خلص» حالة طابور الاستخراج
  // (ومرحلة الأسماء بتخلّص)، ومش معناها إن النص اتقرا. من غير الرقم ده
  // السطر كان بيخلي ٦٠٠ ملف يبانوا مضروب عليهم خلص وهما مستنيين قراية.
  const waitingRead = n(t.queued) + n(t.listed);
  return `حالات: إجمالي ${n(st.total)} · استخراج: مستني ${n(st.pending)} · خلص ${n(st.done)} · فشل ${n(st.failed)}`
    + ` · نص: مفيش ${n(t.none)} · في الطابور ${n(t.queued)} · متسجل ${n(t.listed)} · مقروء ${n(t.done)} · متخطى ${n(t.skipped)}`
    + ` · مستني قراية ${waitingRead}`
    // الحروف هي وحدة القياس الصح: ملف واحد ممكن يكون ٦٥٠ مليون حرف، وملف
    // تاني ألف حرف. «ملف في الساعة» بيخبّي الفرق ده تمامًا.
    + (chars === null || chars === undefined ? '' : ` · حروف ${n(chars)}`);
}

// تقاطع الحالتين: حالة الاستخراج × حالة النص.
// «خلص» لوحدها كانت بتتقري غلط: خلص = شغل الاستخراج خلص (ومرحلة الأسماء
// بتخلّص)، مش إن النص اتقرا. السطر ده بيقول كل تركيبة بكام ملف.
export function crossTabLine(rows = [], limit = 6) {
  const parts = (rows || []).slice(0, limit).map((r) => `${r.status}+${r.text_status} ${Number(r.n)}`);
  return `تفصيل: ${parts.join(' · ') || 'مفيش'}`;
}

// أسباب الفشل مجمّعة: العدد لكل سبب، من غير أسماء ولا نص رسائل.
export function failuresLine(rows = [], tag = (x) => String(x || '؟')) {
  const by = new Map();
  for (const r of rows || []) {
    const k = String(tag(r.extract_error) || '؟');
    const cur = by.get(k) || { n: 0, bytes: 0 };
    cur.n += 1;
    cur.bytes += Number(r.size) || 0;
    by.set(k, cur);
  }
  const parts = [...by.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .map(([k, v]) => `${k} ${v.n} (${Math.round(v.bytes / 1048576)} ميجا)`);
  return `فشل ${(rows || []).length} ملف: ${parts.join(' · ') || 'مفيش'}`;
}

// عيّنة من نصوص الأخطاء الحقيقية: التجميع بيقول «سبب تاني» ومش بيقول السبب.
// ⚠️ اللوج ده عام، فأي اسم ملف أو مسار أو امتداد بيتشال قبل الطبع، وأي
// توكن بيتشال قبله في اللي بينادي. النص بيتقص عند ١٢٠ حرف.
export function failureSamples(errors = [], max = 6) {
  const clean = [];
  for (const raw of errors || []) {
    let t = String(raw || '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    t = t.replace(/[\w\u0600-\u06FF._\-/\\]+\.(zip|rar|7z|001|002|003|004|mp4|mkv|pdf|txt|docx?|pptx?|xlsx?|srt|vtt|iso|cbz|cbr)\b/gi, '<ملف>');
    t = t.replace(/[A-Za-z]:\\[^\s]+|\/(?:[\w.\-]+\/){1,}[\w.\-]+/g, '<مسار>');
    t = t.slice(0, 120);
    if (!clean.includes(t)) clean.push(t);
    if (clean.length >= max) break;
  }
  return `أخطاء (عيّنة ${clean.length}): ${clean.join(' || ') || 'مفيش'}`;
}

// فرق الحروف لكل ملف: العدّاد الكلي ممكن يفضل واقف والقراية ماشية، ومفيش
// حاجة تقول ليه. السطر ده بيفرّق بين الحالتين: حروف الملف نفسه، والفرق
// اللي دخل الفهرس بسببه، وهل الملف كان في الفهرس أصلاً. أرقام بس — مفيش
// أسماء ولا مسارات، زي باقي سطور اللوج.
export function charsDeltaLine({ before = null, after = null, fileChars = 0, added = false } = {}) {
  const n = (v) => Number(v || 0);
  const b = before === null || before === undefined ? null : n(before);
  const a = after === null || after === undefined ? null : n(after);
  const delta = b === null || a === null ? null : a - b;
  const deltaText = delta === null ? 'مش معروف' : `${delta >= 0 ? '+' : ''}${delta}`;
  return `📐 حروف الملف: ${n(fileChars)} · دخل الفهرس ${deltaText} · ${added ? 'اتضاف' : 'كان موجود'}`
    + (b === null || a === null ? '' : ` · الإجمالي ${b} → ${a}`);
}
