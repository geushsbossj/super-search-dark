// تخزين قطع الكوربس على GitHub Releases.
//
// ليه Releases مش فرع في الريبو؟ لأن فرع في ريبو عام معناه حد أقصى للريبو
// كله (1 جيجا نصيحة، والملف الواحد 100 ميجا)، والكوربس هيكبر أضعاف كده.
// الـ Releases بتاخد ملفات لحد 2 جيجا للقطعة، ومش بتتحسب على حجم الريبو.
//
// ⚠️ الريلز الواحد ليه سقف 1000 ملف، والفهرس بيعدّيه. فبنكتب على أكتر من
// ريلز: الأول باسم `corpus-<chat>`، ولما يقرب يمتلي بنفتح `corpus-<chat>-2`
// وبعده -3 وهكذا. المانيڤست بيفضل يقول رقم القطعة، والقطعة بتتدوّر بالاسم
// في كل الريلز لو الـ id اللي في المانيڤست مش لاقيها.
//
// القطع مشفّرة قبل الرفع بنفس مفتاح الحالة (STATE_KEY)، فاللي بيتحمل من
// الريبو العام بايتات مش مقروءة.
export function githubReleaseStore({
  repo,
  token,
  tag = 'corpus',
  api = 'https://api.github.com',
  uploadApi = 'https://uploads.github.com',
  log = () => {},
  fetchImpl = fetch,
  maxAssetsPerRelease = Number(process.env.REVEN_RELEASE_MAX_ASSETS || 900),
} = {}) {
  if (!repo || !token) {
    return { upload: null, download: null, list: null, available: false };
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-Api-Version': '2022-11-28',
    'User-Agent': 'reven-archive-bot',
  };
  // ⚠️ القراءة من غير توكن: المستودع عام، وحدّ التوكن اللي جيت هَب بيديه
  // للوركفلو ألف طلب في الساعة. تحميل فهرس الكلمات لوحده بيطلب مئات
  // الملفات، فالتوكن كان بيخلص في نص التحميل ويرجع 403 — وساعتها الفهرس
  // بيفضل صفر والبحث بيقع على الداتابيز بس (٣١ ديسمبر: تشغيلات كاملة
  // بفهرس صفر). التوكن بقى للكتابة بس (رفع/حذف/فتح ريلز).
  const anonHeaders = {
    Accept: 'application/vnd.github+json',
    'X-Api-Version': '2022-11-28',
    'User-Agent': 'reven-archive-bot',
  };
  async function readFetch(url, init = {}) {
    const merged = { ...(init || {}), headers: { ...anonHeaders, ...((init && init.headers) || {}) } };
    const anon = await fetchImpl(url, merged);
    if (anon.status !== 401 && anon.status !== 403) return anon;
    // المجهول ٦٠ طلب في الساعة: لو خلص، بنجرب التوكن كخط تاني بدل ما نقع.
    try {
      return await fetchImpl(url, { ...(init || {}), headers: { ...headers, ...((init && init.headers) || {}) } });
    } catch { return anon; }
  }
  const baseTag = tag;
  const cap = Math.max(1, Number(maxAssetsPerRelease) || 900);
  const tagFor = (i) => (i === 1 ? baseTag : `${baseTag}-${i}`);
  let current = null; // { index, id, tag, assets }

  // كاش الريلز: قايمة واحدة لكل ريلز في التشغيل كله. من غير الكاش كان كل
  // قطعة بتسأل الـ API من الأول، وحدّ الطلبات بيخلص في دقايق لما يبقى فيه
  // أكتر من تشغيل.
  const releaseCache = new Map();
  const assetsCache = new Map();
  const urlByName = new Map();
  const urlById = new Map();
  let urlIndexPromise = null;

  async function findReleaseCached(t) {
    if (releaseCache.has(t)) return releaseCache.get(t);
    const rel = await findRelease(t);
    releaseCache.set(t, rel);
    return rel;
  }

  async function assetsOfCached(id) {
    if (assetsCache.has(id)) return assetsCache.get(id);
    const out = await assetsOf(id);
    assetsCache.set(id, out);
    return out;
  }

  // فهرس (اسم ← رابط) و(رقم ← رابط) مرة واحدة في التشغيل. التنزيل من الرابط
  // المباشر مش بيتحسب من حدّ طلبات الـ API.
  // فهرس الروابط محفوظ في فرع الحالة (relurls.json) — قرايته من
  // raw.githubusercontent مش طلب API أصلاً. من غيره كل تشغيل بيعيد بناء
  // الفهرس بمئات الطلبات، وده اللي كان بيخلص الحد ويرجّع 403.
  const urlCacheUrl = () => `https://raw.githubusercontent.com/${repo}/state/relurls.json`;
  let urlCacheLoaded = false;
  let urlCacheOk = false;
  async function loadUrlCache() {
    if (urlCacheLoaded) return urlCacheOk;
    urlCacheLoaded = true;
    try {
      const r = await fetchImpl(`${urlCacheUrl()}?t=${Date.now()}`, { headers: { 'User-Agent': 'reven-archive-bot' } });
      if (!r.ok) return false;
      const j = await r.json();
      for (const [n, u] of Object.entries(j.names || {})) if (n && u) urlByName.set(String(n), String(u));
      // الأسماء اللي حالتها مش uploaded (اسم من غير بايتات): بنعرفها من الحالة
      // عشان ما ندورش عليها في الـ API كل مرة — الدوران عليها كان بياكل حدّ
      // التوكن ويوقّع سلسلة التشغيل بـ403.
      for (const n of (j.bad || [])) if (n) badNames.add(String(n));
      // ملف منفصل لأن البوت بيعيد كتابة relurls.json كل حفظ، فأي تعديل
      // عليه بيتمسح. bad-assets.json مش البوت اللي بيكتبه.
      try {
        const rb = await fetchImpl(`https://raw.githubusercontent.com/${repo}/state/bad-assets.json?t=${Date.now()}`, { headers: { 'User-Agent': 'reven-archive-bot' } });
        if (rb.ok) {
          const jb = await rb.json();
          for (const n of (jb.bad || [])) if (n) badNames.add(String(n));
        }
      } catch { /* مش قاتل */ }
      for (const [i, u] of Object.entries(j.ids || {})) if (i && u) urlById.set(String(i), String(u));
      urlCacheOk = urlByName.size > 0;
      if (urlCacheOk) log(`🔗 فهرس روابط الريلز من الحالة: ${urlByName.size} ملف (من غير أي طلب API)`);
      return urlCacheOk;
    } catch { return false; }
  }
  function urlSnapshot() {
    if (!urlByName.size) return null;
    return { at: new Date().toISOString(), names: Object.fromEntries(urlByName), ids: Object.fromEntries(urlById), bad: [...badNames] };
  }

  async function ensureUrlIndex() {
    if (urlIndexPromise) return urlIndexPromise;
    urlIndexPromise = (async () => {
      if (await loadUrlCache()) return;
      for (const rel of await ourReleases()) {
        for (const a of await assetsOfCached(rel.id)) {
          if (!a.url) continue;
          urlByName.set(a.name, a.url);
          urlById.set(a.asset, a.url);
        }
      }
    })().catch((err) => {
      urlIndexPromise = null;
      throw err;
    });
    return urlIndexPromise;
  }

  async function findRelease(t) {
    const res = await readFetch(`${api}/repos/${repo}/releases/tags/${encodeURIComponent(t)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`سؤال الريلز ${t} فشل: ${res.status}`);
    return res.json();
  }

  async function createRelease(t) {
    const made = await fetchImpl(`${api}/repos/${repo}/releases`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: t, name: `corpus segments ${t}`, body: 'قطع فهرس النص الكامل (مشفّرة)', draft: false, prerelease: false }),
    });
    if (!made.ok) throw new Error(`إنشاء الـ release فشل: ${made.status}`);
    return made.json();
  }

  async function assetsOf(id) {
    const out = [];
    for (let page = 1; page <= 30; page += 1) {
      const res = await readFetch(`${api}/repos/${repo}/releases/${id}/assets?per_page=100&page=${page}`);
      if (!res.ok) throw new Error(`قايمة القطع فشلت: ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body) || !body.length) break;
      for (const a of body) out.push({ name: String(a.name), asset: String(a.id), bytes: Number(a.size || 0), state: String(a.state || 'uploaded'), url: String(a.browser_download_url || '') });
      if (body.length < 100) break;
    }
    return out;
  }

  async function countAssets(id) {
    return (await assetsOf(id)).length;
  }

  // أول ريلز لسه فيه مكان. لو الحالي امتلى، بنفتح اللي بعده — ومش بنلمس
  // ولا نمسح أي ريلز قديم.
  async function writableRelease() {
    if (current && current.assets < cap) return current;
    const start = current ? current.index + 1 : 1;
    for (let i = start; i <= start + 50; i += 1) {
      const t = tagFor(i);
      const rel = (await findReleaseCached(t)) || (await createRelease(t));
      if (rel) releaseCache.set(t, rel);
      const n = (await assetsOfCached(rel.id)).length;
      current = { index: i, id: rel.id, tag: t, assets: n };
      if (n < cap) {
        if (i > 1) log(`🧺 ريلز جديد للقطع: ${t} (${n} قطعة فيه)`);
        return current;
      }
      log(`🧺 ${t} مليان (${n} قطعة) — بنفتح اللي بعده`);
    }
    throw new Error('مفيش ريلز فيه مكان للقطع');
  }

  async function findAsset(releaseId, name) {
    for (let page = 1; page <= 30; page += 1) {
      const res = await readFetch(`${api}/repos/${repo}/releases/${releaseId}/assets?per_page=100&page=${page}`);
      if (!res.ok) throw new Error(`دوران على ${name} فشل: ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body) || !body.length) break;
      const hit = body.find((a) => String(a.name) === String(name));
      if (hit) return hit;
      if (body.length < 100) break;
    }
    return null;
  }

  // كل الريلز بتاعتنا، بالترتيب. الوقوف عند أول رقم مش موجود: الريلز
  // بتتعمل بالترتيب فمفيش فراغات.
  async function ourReleases() {
    const out = [];
    const last = Math.max(1, current ? current.index : 1);
    for (let i = 1; i <= Math.min(200, last + 100); i += 1) {
      const rel = await findReleaseCached(tagFor(i));
      if (!rel) {
        if (i === 1) { out.push({ index: 1, id: (await createRelease(tagFor(1))).id, tag: tagFor(1) }); continue; }
        break;
      }
      out.push({ index: i, id: rel.id, tag: tagFor(i) });
    }
    return out;
  }

  // سقف زمني صريح للرفع: الجسم لما يقف عن الإرسال بيفضل ماسك الاتصال،
  // والتشغيل كله بيقف معاه. دلوقتي الرفع بيتقطع ويرجع خطأ، واللي فوقه
  // بيعيد المحاولة.
  // فهرس الأسماء اللي مرفوعة فعلاً (بيتبني مرة واحدة في التشغيل). بيخلّي
  // إعادة رفع قطعة موجودة — بعد مهلة شبكة أو بعد ما نفتح ريلز جديد —
  // ترجّع نفس القطعة بدل ما تعمل نسخة تانية في ريلز تاني.
  let nameIndex = null;
  async function knownAsset(name) {
    if (!nameIndex) {
      try {
        nameIndex = new Map();
        for (const a of await list()) nameIndex.set(a.name, a);
      } catch { nameIndex = null; return null; }
    }
    return nameIndex.get(String(name)) || null;
  }

  const UPLOAD_TIMEOUT_MS = Number(process.env.REVEN_UPLOAD_TIMEOUT_MS || 8 * 60 * 1000);

  // حالة الأصل زي ما الـ API بيقولها دلوقتي. `starter` معناها الاسم اتحجز
  // والحجم اتسجل والبایتات لسه ما وصلتش (أو ضاعت) — والـ GET بيرجّع 404.
  async function assetState(id) {
    try {
      const res = await readFetch(`${api}/repos/${repo}/releases/assets/${id}`);
      if (!res.ok) return { ok: false, state: `HTTP ${res.status}`, bytes: 0 };
      const j = await res.json();
      return { ok: String(j.state || '') === 'uploaded', state: String(j.state || '?'), bytes: Number(j.size || 0) };
    } catch (err) {
      return { ok: false, state: `خطأ ${String(err?.message || err).slice(0, 60)}`, bytes: 0 };
    }
  }

  async function deleteAsset(id) {
    try {
      await fetchImpl(`${api}/repos/${repo}/releases/assets/${id}`, { method: 'DELETE', headers });
      return true;
    } catch { return false; }
  }
  async function upload(name, buffer) {
    const already = await knownAsset(name);
    if (already) {
      log(`↩️ ${name} مرفوعة قبل كده على ${already.release || 'الريلز'} — مش هنرفعها تاني`);
      return { asset: String(already.asset), bytes: Number(already.bytes || buffer.length), release: already.release };
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const rel = await writableRelease();
      const url = `${uploadApi}/repos/${repo}/releases/${rel.id}/assets?name=${encodeURIComponent(name)}`;
      const tUp = Date.now();
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' },
        body: buffer,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (res.ok) {
        const body = await res.json();
        const id = String(body.id);
        const claimed = Number(body.size || buffer.length);
        // ⚠️ الرد 201 مش دليل إن البايتات اتخزنت: جيت هَب بيسجّل الحجم
        // والأصل بيفضل `starter` لو الجسم اتقطع. ٢٣ قطعة (٤.١ جيجا) اتسجلوا
        // كده وبقوا مش موجودين. فبنسأل عن الأصل نفسه قبل ما نعلنه محفوظ.
        // جيت هَب بيرجّع حالة الأصل في نفس الرد. لو قال `starter` يبقى الاسم
        // اتحجز والبایتات مش متخزنة. لو الحالة مش في الرد (أو مش معروفة)
        // بنسأل عن الأصل، وسؤال فاشل مش دليل على فشل الرفع — بنكمّل وبنقول.
        const claimedState = body.state === undefined ? '' : String(body.state);
        let bad = Boolean(claimedState) && claimedState !== 'uploaded';
        let why = claimedState;
        if (!claimedState) {
          const check = await assetState(id);
          if (check.ok === false && /starter|pending|HTTP 4/.test(String(check.state))) { bad = true; why = check.state; }
          else if (check.bytes && check.bytes !== claimed) { bad = true; why = `حجمه ${check.bytes} مش ${claimed}`; }
          else if (!check.ok) log(`ℹ️ ${name}: مش قادر أتأكد من الأصل (${check.state}) — الرد ${res.status} وبنسجّله`);
        }
        if (bad) {
          log(`⚠️ ${name}: الرفع رد ${res.status} بس الأصل «${why}» — بنشيله ونعيد`);
          await deleteAsset(id);
          rel.assets = Math.max(0, rel.assets - 1);
          if (nameIndex) nameIndex.delete(String(name));
          await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
          continue;
        }
        rel.assets += 1;
        log(`☁️ قطعة ${name} اترفعت واتأكدت (${(claimed / 1048576).toFixed(1)} ميجا · ${((Date.now() - tUp) / 1000).toFixed(0)} ث)`);
        if (nameIndex) nameIndex.set(String(name), { name: String(name), asset: id, bytes: claimed, release: rel.tag });
        // الرابط المباشر معروف من الاسم والريلز: بنسجّله فورًا عشان الفهرس
        // يفضل كامل في التشغيل ده قبل ما يتكتب في الحالة.
        try {
          const direct = `https://github.com/${repo}/releases/download/${rel.tag}/${encodeURIComponent(String(name))}`;
          urlByName.set(String(name), direct);
          urlById.set(id, direct);
        } catch { /* مش قاتل */ }
        return { asset: id, bytes: claimed, release: rel.tag };
      }
      const text = await res.text().catch(() => '');
      // الاسم موجود بالفعل (رفعة سابقة عدّت قبل ما الرد يوصل): مش رفع جديد،
      // بنستخدم اللي موجود — وما بنعملش نسخة تانية بنفس الاسم.
      if (res.status === 422 && /already_exists/i.test(text)) {
        const existing = await findAsset(rel.id, name);
        if (existing) {
          const st = await assetState(existing.id);
          if (!st.ok) {
            log(`⚠️ ${name} موجود بالاسم على ${rel.tag} بس حالته ${st.state} — بنشيله ونرفع من جديد`);
            await deleteAsset(existing.id);
            rel.assets = Math.max(0, rel.assets - 1);
            continue;
          }
          log(`↩️ ${name} موجود بالفعل على ${rel.tag} — بنستخدمه بدل ما نرفع تاني`);
          return { asset: String(existing.id), bytes: Number(existing.size || buffer.length), release: rel.tag };
        }
      }
      // الريلز ما بقاش بياخد: بنقفل الحالي ونفتح اللي بعده ونحاول تاني
      if (res.status === 422 || res.status === 403 || res.status === 413) {
        rel.assets = cap;
        log(`🧺 ${rel.tag} وقف عن الاستقبال (${res.status}) — بنحوّل على ريلز جديد`);
        continue;
      }
      throw new Error(`رفع ${name} فشل: ${res.status} ${text.slice(0, 120)}`);
    }
    throw new Error(`رفع ${name} فشل بعد 4 محاولات`);
  }

  // قايمة اللي مرفوع فعلاً في **كل** الريلز. المانيڤست اللي في الداتابيز
  // بيفقد قطع لما التشغيل بيتقفل في نص الحفظ، والقطع بتفضل على الريلز —
  // فبنقرا الريلز ونكمّل الناقص. الاسم المكرر بين ريلزين بيتاخد مرة واحدة
  // (الأقدم)، والقطعة نصها مكتوب ما بتتحسبش.
  async function list() {
    // لو فهرس الروابط محفوظ في الحالة، القايمة بتتبني منه على طول: صفر طلبات
    // API. ده المسار اللي بيمنع 403 في التشغيلات العادية.
    if (await loadUrlCache()) {
      const cached = [];
      for (const [name, url] of urlByName) cached.push({ name, asset: '', bytes: 0, state: 'uploaded', url });
      if (cached.length) return cached;
    }
    const out = [];
    const seen = new Map();
    for (const rel of await ourReleases()) {
      for (const a of await assetsOfCached(rel.id)) {
        // ⚠️ الأصل اللي حالته مش `uploaded` اسمه موجود وحجمه مسجّل بس
        // بايتاته مش متخزنة (رفعة اتقطعت). حسابه كأنه موجود كان بيخلّي
        // الرفع يقول «مرفوعة قبل كده» والقطعة تفضل ضايعة للأبد.
        if (a.state !== 'uploaded') {
          if (!stubNames.has(a.name)) {
            stubNames.add(a.name);
            badNames.add(a.name);
            log(`⚠️ ${a.name} على ${rel.tag} حالته «${a.state}» — اسم من غير بايتات، مش بيتحسب`);
          }
          continue;
        }
        if (seen.has(a.name)) {
          if (seen.get(a.name) !== a.asset) log(`⚠️ قطعة ${a.name} مكررة بين ريلزين — بنستخدم القديمة`);
          continue;
        }
        seen.set(a.name, a.asset);
        out.push({ ...a, release: rel.tag });
      }
    }
    return out;
  }

  // القطعة بتتدوّر بالـ id الأول؛ لو مش موجودة (اتمسحت، أو الـ id في
  // المانيڤست بقى قديم) بندوّر عليها بالاسم في كل الريلز. مش بنسكت على
  // قطعة مش لاقيينها: بنرمي خطأ فيه اسمها.
  // ⚠️ القطعة اللي اتأكدنا إنها مش موجودة في أي ريلز ما بنبحثش عنها تاني في نفس
  // التشغيل: البحث عنها بيلف على كل الريلز وكل الأصول، وكل مرة بيوقف التحميل
  // دقيقة أو أكتر. ١٢ قطعة ناقصة كانت بتوقف التنزيل دقايق كل ما تعدي عليها.
  const missingNames = new Set();
  const stubNames = new Set();
  // أسماء معروفة من الحالة إنها بلا بايتات: مفيش أي طلب API عليها.
  const badNames = new Set();
  let skippedByIndex = 0;

  async function download(assetId, name = null) {
    // الطريق الرخيص الأول: الرابط المباشر من فهرس مرة واحدة. الـ API
    // بيتسأل بس لو الرابط مش موجود أو فشل.
    try {
      await ensureUrlIndex();
      const url = (name && urlByName.get(String(name))) || (assetId && urlById.get(String(assetId))) || '';
      if (url) {
        const r = await fetchImpl(url, { redirect: 'follow', headers: { 'User-Agent': 'reven-archive-bot' } });
        if (r.ok) return Buffer.from(await r.arrayBuffer());
      }
    } catch { /* نكمل بالطريق القديم */ }
    if (assetId) {
      const res = await fetchImpl(`${api}/repos/${repo}/releases/assets/${assetId}`, {
        headers: { ...headers, Accept: 'application/octet-stream' },
        redirect: 'follow',
      });
      if (res.ok) return Buffer.from(await res.arrayBuffer());
      if (!name) throw new Error(`تنزيل القطعة ${assetId} فشل: ${res.status}`);
    }
    if (!name) throw new Error('تنزيل قطعة من غير id ولا اسم');
    // ⚠️ لو فهرس الروابط اتحمّل من الحالة والاسم مش جواه، يبقى الأصل ده
    // مش موجود ببايتات (حالته starter أو اتشال). الدوران على الـ API وراه
    // كان بيكلف ~٢٥ طلب لكل أصل ويخلّص حدّ التوكن ويوقّع التشغيل بـ403.
    if (urlCacheOk && name && !urlByName.has(String(name))) {
      skippedByIndex += 1;
      if (skippedByIndex <= 5) log(`🛑 ${name} مش في فهرس الروابط — اتخطى من غير أي طلب API`);
      const err = new Error(`القطعة ${name} مش في فهرس الروابط`);
      err.notFound = true;
      throw err;
    }
    if (badNames.has(name)) {
      const err = new Error(`القطعة ${name} اسمها محجوز وبايتاتها مش متخزنة`);
      err.notFound = true;
      throw err;
    }
    if (missingNames.has(name)) {
      const err = new Error(`القطعة ${name} مش موجودة في أي ريلز`);
      err.notFound = true;
      throw err;
    }
    // ⚠️ فرق كبير بين "القطعة مش موجودة" و"التنزيل فشل دلوقتي" (429/403/5xx).
    // قبل كده الاتنين كانوا بيرموا نفس الخطأ، واللي فوق كان بيشيل القطعة من
    // المانيڤست — يعني قطعة موجودة على الريلز كانت بتضيع من الفهرس بسبب
    // حدّ طلبات مؤقت. دلوقتي بنقول بصراحة: notFound بس لما مفيش أثر ليها.
    let seenSomewhere = false;
    for (const rel of await ourReleases()) {
      const hit = await findAsset(rel.id, name);
      if (!hit) continue;
      seenSomewhere = true;
      const res = await fetchImpl(`${api}/repos/${repo}/releases/assets/${hit.id}`, {
        headers: { ...headers, Accept: 'application/octet-stream' },
        redirect: 'follow',
      });
      if (res.ok) {
        log(`🔁 ${name} اتلقت على ${rel.tag} (الـ id اللي في المانيڤست كان قديم)`);
        return Buffer.from(await res.arrayBuffer());
      }
      const why = `تنزيل ${name} من ${rel.tag} فشل مؤقتًا: ${res.status}`;
      const err = new Error(why);
      err.transient = true;
      err.status = res.status;
      throw err;
    }
    if (!seenSomewhere) missingNames.add(name);
    const err = new Error(seenSomewhere ? `القطعة ${name} موجودة بس مش قابلة للتنزيل` : `القطعة ${name} مش موجودة في أي ريلز`);
    err.notFound = !seenSomewhere;
    throw err;
  }

  return { upload, download, list, urlSnapshot, available: true, _reset: () => { current = null; nameIndex = null; } };
}
