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
  // ⚠️ الكلمة الأولى بتاخد وقت التنزيل كله، والتانية بتضيع لأن التشغيل بيخلص.
  // بنلفّ الترتيب كل تشغيل (بالساعة) عشان الكلمتين يتقاسوا بالتناوب بدل ما
  // واحدة منهم تفضل من غير قياس للأبد.
  if (list.length > 1) {
    const shift = Math.floor(Date.now() / (60 * 60 * 1000)) % list.length;
    if (shift) list.push(...list.splice(0, shift));
  }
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
    // "قطع X/Y" لازم يقول الحقيقة: Y كل القطع اللي فيها الكلمة، X اللي اتقرت
    // فعلاً. لو X < Y الاختيار سأل عن الكل وقرا جزء — وده لازم يبان مش يتخبى.
    // Y من فين؟ من فهرس الكلمات (دقيق) ولا من البصمة (تقريبي، فيها إيجابيات
    // كاذبة)؟ الرقم مش زي الرقم، فلازم يبان.
    const src = opened && opened.exact ? 'دقيق' : (opened && cand !== null ? 'بصمة' : '');
    const pieces = cand === null ? '' : ` · قطع ${open || 0}/${cand}${src ? ` ${src}` : ''}${cand > (open || 0) ? ' (سقف القراية)' : ''}`;
    const warn = openErr ? ` · فتح القطع فشل: ${openErr}` : '';
    log(`بحث اختبار: "${one}" · ${hits.length} نتيجة${pieces}${warn} · الترتيب ${top || 'مفيش'}`);
    out.push({ query: one, hits: hits.length, opened: open, candidates: cand, top: hits.slice(0, 5).map((h) => ({ uid: h.uid, ext: h.ext })) });
  }
  return out;
}

// الفهارس بتتحمّل في الخلفية، والمسبار كان بيقيس قبل ما تخلص: تشغيل حقيقي
// طبع صفر والكلمة موجودة، وكان السبب إن فهرس الكلمات لسه بيتحمّل (بيوصل
// بعد ٩ دقايق من البداية). القاعدة: القياس يستنى الفهارس، أو يقول إنه استنى
// وما خلصتش — بس ما يقيسش وهو فاضي ويسكت.
export async function awaitIndexes(promises = [], { timeoutMs = 12 * 60 * 1000, log = () => {} } = {}) {
  const list = (promises || []).filter(Boolean);
  if (!list.length) return { ready: true, timedOut: false };
  let timer = null;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('__timeout__'), Math.max(1000, Number(timeoutMs) || 0)); });
  try {
    const r = await Promise.race([
      Promise.all(list.map((p) => Promise.resolve(p).catch(() => null))),
      timeout,
    ]);
    const timedOut = r === '__timeout__';
    if (timedOut) log('⚠️ المسبار: الفهارس ما خلصتش تحميل في الوقت — الرقم ممكن يكون ناقص');
    return { ready: !timedOut, timedOut };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
