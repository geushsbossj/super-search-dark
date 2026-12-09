// تخزين قطع الكوربس على GitHub Releases.
//
// ليه Releases مش فرع في الريبو؟ لأن فرع في ريبو عام معناه حد أقصى للريبو
// كله (1 جيجا نصيحة، والملف الواحد 100 ميجا)، والكوربس هيكبر أضعاف كده.
// الـ Releases بتاخد ملفات لحد 2 جيجا للقطعة، ومش بتتحسب على حجم الريبو.
//
// القطع مشفّرة قبل الرفع بنفس مفتاح الحالة (STATE_KEY)، فاللي بيتحمل من
// الريبو العام بايتات مش مقروءة.
export function githubReleaseStore({ repo, token, tag = 'corpus', api = 'https://api.github.com', uploadApi = 'https://uploads.github.com', log = () => {} } = {}) {
  if (!repo || !token) {
    return { upload: null, download: null, available: false };
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'reven-archive-bot',
  };
  let releaseId = null;

  async function ensureRelease() {
    if (releaseId) return releaseId;
    const got = await fetch(`${api}/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`, { headers });
    if (got.ok) {
      const body = await got.json();
      releaseId = body.id;
      return releaseId;
    }
    const made = await fetch(`${api}/repos/${repo}/releases`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag_name: tag, name: 'corpus segments', body: 'قطع فهرس النص الكامل (مشفّرة)', draft: false, prerelease: false }),
    });
    if (!made.ok) throw new Error(`إنشاء الـ release فشل: ${made.status}`);
    const body = await made.json();
    releaseId = body.id;
    return releaseId;
  }

  // سقف زمني صريح للرفع: الجسم لما يقف عن الإرسال بيفضل ماسك الاتصال،
  // والتشغيل كله بيقف معاه. دلوقتي الرفع بيتقطع ويرجع خطأ، واللي فوقه
  // بيعيد المحاولة.
  const UPLOAD_TIMEOUT_MS = Number(process.env.REVEN_UPLOAD_TIMEOUT_MS || 8 * 60 * 1000);
  async function upload(name, buffer) {
    const id = await ensureRelease();
    const url = `${uploadApi}/repos/${repo}/releases/${id}/assets?name=${encodeURIComponent(name)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/octet-stream' },
      body: buffer,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`رفع ${name} فشل: ${res.status} ${t.slice(0, 120)}`);
    }
    const body = await res.json();
    log(`☁️ قطعة ${name} اترفعت (${(Number(body.size || buffer.length) / 1048576).toFixed(1)} ميجا)`);
    return { asset: String(body.id), bytes: Number(body.size || buffer.length) };
  }

  // قايمة اللي مرفوع فعلاً. المانيڤست اللي في الداتابيز بيفقد قطع لما التشغيل
  // بيتقفل في نص الحفظ، والقطع بتفضل على الريلز — فبنقرا الريلز ونكمّل الناقص.
  async function list() {
    const id = await ensureRelease();
    const out = [];
    for (let page = 1; page <= 20; page += 1) {
      const res = await fetch(`${api}/repos/${repo}/releases/${id}/assets?per_page=100&page=${page}`, { headers });
      if (!res.ok) throw new Error(`قايمة القطع فشلت: ${res.status}`);
      const body = await res.json();
      if (!Array.isArray(body) || !body.length) break;
      for (const a of body) out.push({ name: String(a.name), asset: String(a.id), bytes: Number(a.size || 0) });
      if (body.length < 100) break;
    }
    return out;
  }

  async function download(assetId) {
    const res = await fetch(`${api}/repos/${repo}/releases/assets/${assetId}`, {
      headers: { ...headers, Accept: 'application/octet-stream' },
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`تنزيل القطعة ${assetId} فشل: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  return { upload, download, list, available: true, _reset: () => { releaseId = null; } };
}
