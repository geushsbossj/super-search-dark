// تنزيل ملف من تيليجرام — بيشتغل مع السيرفر الرسمي ومع سيرفر محلي (--local).
//
// الفرق المهم: السيرفر المحلي بيرجّع مسار مطلق على الديسك في getFile،
// فمفيش تنزيل تاني ومفيش حد 20 ميجا. الملف بيتقري من الديسك وبعدين بيتشال.
import { readFileSync, unlinkSync, statfsSync, copyFileSync, createReadStream, createWriteStream, statSync, existsSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { once } from 'node:events';

/**
 * السيرفر المحلي شغال في كونتينر، والمسار اللي بيرجّعه في getFile مسار جوّه
 * الكونتينر (زي /data/documents/file_1.zip) — مش موجود على الجهاز اللي بيشغّل
 * البوت، فبيفضل يرجّع 404. الدليل مربوط من برّه، فبنلاقي نفس الملف على الجهاز.
 * @returns {string|null} مسار حقيقي على الديسك، أو null لو مش موجود
 */
export function hostPathFor(filePath, env = process.env) {
  const p = String(filePath || '');
  if (!p) return null;
  if (p.startsWith('/') && existsSync(p)) return p;
  const cdir = String(env.TBA_CONTAINER_DIR || '/data').replace(/\/+$/, '');
  const hdir = String(env.TBA_HOST_DIR || '');
  if (!hdir) return null;
  if (p.startsWith(cdir + '/')) {
    const cand = join(hdir, p.slice(cdir.length + 1));
    if (existsSync(cand)) return cand;
  }
  // احتياطي: آخر جزئين من المسار (documents/file_x) — السيرفر بيحط ملفاته
  // تحت دليل فيه توكن البوت، فالدليل بالظبط مش مضمون.
  const tail = p.split('/').filter(Boolean).slice(-2).join('/');
  if (tail) {
    const cand = join(hdir, tail);
    if (existsSync(cand)) return cand;
  }
  return null;
}

/** آخر جزئين من المسار: documents/file_x — الشكل اللي السيرفر بيخدم بيه. */
export function relTail(p) {
  return String(p || '').split('/').filter(Boolean).slice(-2).join('/');
}

/**
 * آخر حل: ننسخ الملف من الكونتينر نفسه بالمسار اللي السيرفر قاله.
 * السيرفر المحلي بيعمل ملفاته جوّه كونتينر اسمه tba، ومش مضمون إن الدليل
 * مربوط عندنا، فبناخد الملف من جوّه الكونتينر.
 * @returns {number} الحجم بالبايت
 */
export function copyFromContainer(container, containerPath, dest, exec = execFileSync) {
  if (!container || !String(containerPath || '').startsWith('/')) throw new Error('مفيش كونتينر أو مسار');
  exec('docker', ['cp', `${container}:${containerPath}`, dest], { stdio: 'pipe', timeout: 600000 });
  return statSync(dest).size;
}

/** التوكن بيمشي جوّه المسار اللي السيرفر بيرجّعه — مش بنكتبه في أي لوج. */
export function redactToken(s) {
  return String(s || '')
    // الشكل اللي السيرفر المحلي بيرجّعه: telegram-bot-api/<توكن> — بنغطيه
    // كامل حتى لو الرسالة اتقطعت في نص التوكن
    .replace(/telegram-bot-api\/[^/\s)]+/g, 'telegram-bot-api/<التوكن>')
    .replace(/\d{6,}:[A-Za-z0-9_-]{6,}/g, '<التوكن>')
    .replace(/(bot)\d{6,}:[A-Za-z0-9_-]{10,}/g, '$1<التوكن>');
}

/** المساحة الفاضية بالبايت. لو مش عارفين، بنرجّع ما لا نهاية (ما نمنعش شغل). */
export function freeDiskBytes(dir = '/tmp') {
  try {
    const s = statfsSync(dir);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/**
 * بيمسح نسخة السيرفر المحلي بعد ما الملف يخلص خالص. السيرفر بيفضل محتفظ
 * بنسخة من كل ملف نزّله، والمساحة بتقل مع كل ملف كبير. بنمسح بس للملف اللي
 * خلص ومسجّل done ومفيش ملف تاني بيستخدم نفس الـ file_id — عشان ما نكسرش
 * محاولة جاية لمحتاجة. ما بترميش أبدًا: لو المسح فشل، الحاجة ماشية عادي.
 * @returns {boolean} اتمسحت ولا لأ
 */
export function dropCachedCopy(filePath, { exec = execFileSync, env = process.env } = {}) {
  const p = String(filePath || '');
  if (!p.startsWith('/')) return false;
  let gone = false;
  try {
    const box = String(env.TBA_CONTAINER || 'tba');
    exec('docker', ['exec', box, 'rm', '-f', p], { stdio: 'pipe', timeout: 120000 });
    gone = true;
  } catch { /* الكونتينر مش موجود أو المسار مش جواه */ }
  try {
    const host = hostPathFor(p, env);
    if (host) {
      unlinkSync(host);
      gone = true;
    }
  } catch { /* الملف مش موجود خلاص */ }
  return gone;
}

/**
 * حالة النسخة اللي على السيرفر المحلي: موجودة ولا لأ وبأي حجم.
 * بعد أي تنزيل ناقص، السؤال الأول هو ده: لو الكاش موجود بحجم ناقص، المشكلة
 * في الكاش (بنمسحه أو بنغيّر المرجع)، ولو مش موجود، السيرفر نفسه بيموت وهو
 * بينزّل من تيليجرام. من غير الرقم ده الحالتين بيبانوا زي بعض في اللوج.
 * @returns {{size:number}|null} الحجم بالبايت، أو null لو مش موجود
 */
export function probeCachedSize(filePath, { exec = execFileSync, env = process.env } = {}) {
  const p = String(filePath || '');
  if (!p.startsWith('/')) return null;
  const host = hostPathFor(p, env);
  if (host) {
    try { return { size: statSync(host).size }; } catch { /* مش موجود على الجهاز */ }
  }
  try {
    const box = String(env.TBA_CONTAINER || 'tba');
    const out = exec('docker', ['exec', box, 'stat', '-c', '%s', p], { stdio: 'pipe', timeout: 60000 });
    const n = Number(String(out || '').trim());
    if (Number.isFinite(n) && n >= 0) return { size: n };
  } catch { /* الكونتينر مش موجود أو المسار مش جواه */ }
  return null;
}

/**
 * طلب JSON من غير أي سقف وقت.
 * ⚠️ fetch بتاعة Node (undici) بتقطع الطلب لو السيرفر ما بعتش الهيدرز في 5
 * دقايق — والسيرفر المحلي بينزّل ملف 4 جيجا من تيليجرام قبل ما يرد، وده
 * واخد 469 ثانية في القياس. فكل تنزيل كبير كان بيفشل بعد 5 دقايق بالظبط.
 * node:http مش بيحط سقف من نفسه، فبنستخدمه لـ getFile.
 */
export function requestJson(url, { method = 'GET', body = null, timeoutMs = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (err) { reject(err); return; }
    const fn = u.protocol === 'https:' ? httpsRequest : httpRequest;
    const headers = body
      ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
      : {};
    const req = fn(u, { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        try { resolve(JSON.parse(text)); }
        catch { reject(new Error(`رد مش مفهوم (${res.statusCode}): ${text.slice(0, 120)}`)); }
      });
    });
    if (timeoutMs > 0) req.setTimeout(timeoutMs, () => req.destroy(new Error('مهلة الطلب خلصت')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}


/**
 * سطر انتظار دوري طول ما الطلب لسه معلّق.
 * ⚠️ السيرفر المحلي بينزّل الملف من تيليجرام قبل ما يرد على getFile (469
 * ثانية في القياس لملف 4 جيجا). الفترة دي كان البوت ساكت خالص، وحارس التعليق
 * كان بيفتكر إن مفيش شغل ويقفل التشغيل. السطر ده بيقول إنه مستني فعلًا.
 */
export async function withWaitLog(promise, onWait, everyMs = 30000) {
  if (typeof onWait !== 'function') return promise;
  const t = setInterval(() => { try { onWait(); } catch { /* اللوج مش قاتل */ } }, Math.max(1000, Number(everyMs) || 30000));
  if (t.unref) t.unref();
  try { return await promise; } finally { clearInterval(t); }
}

/** getFile بس: بنستخدم fetch لو الاختبار بمرّر نسخة وهمية، وغير كده طلب من غير سقف وقت. */
async function getFileInfo(base, token, fileId, fetchImpl) {
  const url = `${base}/bot${token}/getFile`;
  if (typeof fetchImpl === 'function' && fetchImpl !== fetch) {
    return (await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
    })).json();
  }
  // سقف وقت حتى لـ getFile: الطلب من غير سقف كان ممكن يعلّق الشغلانة كلها
  // (السيرفر المحلي بيقعد دقايق قبل ما يرد) من غير أي سطر في اللوج.
  return requestJson(url, {
    method: 'POST',
    body: JSON.stringify({ file_id: fileId }),
    timeoutMs: Number(process.env.TG_GETFILE_TIMEOUT_MS || 900000),
  });
}

/**
 * @param {{api?:string, token:string, fileId:string, fetchImpl?:Function}} o
 * @returns {Promise<Buffer>}
 */
export async function downloadFile({ api, token, fileId, fetchImpl = fetch, onWait = null }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await withWaitLog(getFileInfo(base, token, fileId, fetchImpl), onWait);
  if (!info?.ok) throw new Error(info?.description || 'getFile فشل');

  const path = String(info.result?.file_path || '');
  // سيرفر محلي: الملف على الديسك أصلاً — بنقريه وبنشيله ورانا
  // ⚠️ مسار السيرفر المحلي جوّه الكونتينر مش موجود على الجهاز اللي بيشغّل
  // البوت، فبنقراه من الديسك بس لو موجود فعلًا، وإلا بننزّله بالـ HTTP من
  // السيرفر المحلي نفسه (نفس البورت). ومش بنمسح كاش السيرفر: لو مسحناه
  // بيفضل يرجّع مسار مش موجود لنفس الـ file_id.
  const host = hostPathFor(path);
  if (host) return readFileSync(host);
  let dl = await fetchImpl(`${base}/file/bot${token}/${path}`, { signal: AbortSignal.timeout(Number(process.env.TG_DL_TIMEOUT_MS || 1200000)) });
  const tail = relTail(path);
  if (!dl.ok && tail) dl = await fetchImpl(`${base}/file/bot${token}/${tail}`, { signal: AbortSignal.timeout(Number(process.env.TG_DL_TIMEOUT_MS || 1200000)) });
  if (!dl.ok) {
    const tmp = join(tmpdir(), `tg-dl-${process.pid}-${Date.now()}.bin`);
    try {
      copyFromContainer(process.env.TBA_CONTAINER || 'tba', path, tmp);
      const buf = readFileSync(tmp);
      unlinkSync(tmp);
      return buf;
    } catch (err) {
      throw new Error(`تحميل الملف فشل ${dl.status} · ${redactToken(String(err?.message || err)).slice(0, 60)}`);
    }
  }
  return Buffer.from(await dl.arrayBuffer());
}

/**
 * فحص سريع قبل أي تنزيل: getFile بس، من غير ما ننزّل بايت.
 * بيرمي لو الملف مش موجود عند تيليجرام — عشان ما نحرقش ربع ساعة على مجموعة
 * أجزاء نصها ميت.
 * @returns {Promise<{path:string, size:number}>}
 */
export async function probeFile({ api, token, fileId, fetchImpl = fetch }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await getFileInfo(base, token, fileId, fetchImpl);
  if (!info?.ok) throw new Error(info?.description || 'getFile فشل');
  return { path: String(info.result?.file_path || ''), size: Number(info.result?.file_size || 0) };
}


/**
 * نسخ ملف كبير من غير ما نجمّد البوت.
 * copyFileSync على ملف 4 جيجا بيقفل حلقة الأحداث دقايق طويلة: النبضة والحفظ
 * وحارس التعليق كلهم بيقفوا، فالبوت بيبان ميّت من برّه والحارس ما يقدرش
 * يتصرّف. بننسخ بستريم وبنقول البايتات اللي بتتحرك.
 * @returns {Promise<number>} عدد البايتات المنسوخة
 */
export async function copyFileWithProgress(src, dest, { onByte = null, everyMs = 2000 } = {}) {
  const total = statSync(src).size;
  let done = 0;
  let last = 0;
  const rs = createReadStream(src, { highWaterMark: 4 * 1024 * 1024 });
  rs.on('data', (chunk) => {
    done += chunk.length;
    const now = Date.now();
    if (onByte && (now - last >= everyMs || done === total)) { last = now; try { onByte(done, total); } catch { /* اللوج مش قاتل */ } }
  });
  await pipeline(rs, createWriteStream(dest));
  if (onByte) { try { onByte(done, total); } catch { /* مش قاتل */ } }
  return done;
}

/**
 * نفس التنزيل، بس على الديسك: مفيش بافر في الذاكرة.
 * مع السيرفر المحلي الملف على الديسك أصلاً، فبننسخه بدل ما نقراه كله.
 * @returns {Promise<number>} حجم الملف الناتج بالبايت
 */
export async function downloadFileToPath({ api, token, fileId, dest, fetchImpl = fetch, exec = execFileSync, onPath = null, onByte = null, onWait = null, expectedSize = null }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await withWaitLog(getFileInfo(base, token, fileId, fetchImpl), onWait);
  if (!info?.ok) throw new Error(info?.description || 'getFile فشل');

  const path = String(info.result?.file_path || '');
  // بنقول للمتصل مسار النسخة على السيرفر عشان يقدر يشيلها بعد ما يخلص
  try { if (onPath && path) onPath(path); } catch { /* مش مشكلة */ }
  const host = hostPathFor(path);
  if (host) {
    // لينك مش نسخة: الملف الكبير (4 جيجا) مش محتاج يتكرر على الديسك.
    // السيرفر بيفضل محتفظ بنسخته، فحذف نسختنا مش بيبوّظ الـ file_id.
    try {
      linkSync(host, dest);
    } catch {
      // لينك مش ممكن (أقراص مختلفة) — نسخ بستريم، مش copyFileSync
      await copyFileWithProgress(host, dest, { onByte });
    }
    // ⚠️ نسخة السيرفر المحلي ممكن تكون فاضية أو ناقصة (تنزيل اتقطع قبل كده
    // واتخزن). قبل كده كنا بنرجّع صفر بايت وبنضم الجزء الفاضي على باقي
    // المجموعة، فيطلع أرشيف ناقص يتفتح ساعات على الفاضي. دلوقتي بنشيل النسخة
    // الناقصة وبنكمّل للتنزيل من تيليجرام في نفس النداء.
    // الحجم اللي بنثق فيه هو اللي في الداتابيز مش اللي getFile بيقوله: السيرفر
    // بيعتبر النسخة الناقصة اللي عنده هي الملف كله، فكان بيقول 15.5 ميجا
    // وبنقبلها كنجاح لملف 4194 ميجا.
    const want = Number(expectedSize || info.result?.file_size || 0);
    const gotHost = statSync(dest).size;
    if (!want || gotHost >= want) return gotHost;
    try { dropCachedCopy(path); } catch { /* مش قاتل */ }
    try { unlinkSync(dest); } catch { /* مش قاتل */ }
    // اتأكد إن المسح اتم فعلاً: لو النسخة المكسورة فضلت، كل المحاولات
    // الجاية هتقرا نفس الملف الناقص وتفشل بنفس الرقم للأبد.
    const left = probeCachedSize(path, { exec });
    if (left && want > 0 && left.size < want) {
      throw new Error(`CACHE_STUCK النسخة المكسورة على السيرفر فضلت ${(left.size / 1e6).toFixed(1)} من ${(want / 1e6).toFixed(0)} ميجا`);
    }
  }
  // سقف وقت على جسم التنزيل نفسه: الاتصال اللي بيسكت بيفضل ماسك الشغلانة
  // للأبد، والملف بيتحسب شغال وهو مش شغال. مع السقف ده القطع بيترمي والـ
  // withRetry بيجرّب من جديد بدل ما الملف يعلّق الطابور.
  // ⚠️ السقف الكلي واسع، واللي بيشتغل فعلاً حارس السكوت (3 دقايق بدون
  // بايتات): التنزيل اللي بيعلّق بيتقطع وبيترجع المحاولة، ومش بيسيب البوت
  // كله يستنى 20 دقيقة لحد ما الحارس الكبير يعيد التشغيل من الأول.
  const overallMs = Number(process.env.TG_DL_TIMEOUT_MS || 3600000);
  const idleMs = Number(process.env.TG_DL_IDLE_MS || 180000);
  const dlSignal = () => AbortSignal.timeout(overallMs);
  let dl = await fetchImpl(`${base}/file/bot${token}/${path}`, { signal: dlSignal() });
  // المسار المطلق مش دايماً مقبول في الرابط؛ الشكل اللي السيرفر بيخدم بيه
  // هو آخر جزئين (documents/file_x). بنجرّبه قبل ما نستسلم.
  const tail = relTail(path);
  if (!dl.ok && tail) dl = await fetchImpl(`${base}/file/bot${token}/${tail}`, { signal: dlSignal() });
  if (!dl.ok) {
    // آخر حل: من جوّه الكونتينر نفسه
    const box = process.env.TBA_CONTAINER || 'tba';
    try {
      return copyFromContainer(box, path, dest, exec);
    } catch (err) {
      throw new Error(`تحميل الملف فشل ${dl.status} · ${redactToken(String(err?.message || err)).slice(0, 60)}`);
    }
  }
  await streamBodyToFile(dl.body, dest, { idleMs, totalMs: overallMs });
  // تنزيل اتقطع في النص من غير ما يرمي خطأ: الملف بيوصل ناقص، و7z بعدها
  // بيقول "Is not archive" والملف كله بيتحسب فاشل بدل ما ينزّل تاني.
  // بنقارن بالحجم اللي تيليجرام قاله، والقارئ بيجرّب من جديد.
  const expected = Number(expectedSize || info.result?.file_size || 0);
  const got = statSync(dest).size;
  if (expected && got < expected) throw new Error(`تنزيل ناقص SHORT ${got}/${expected}`);
  return got;
}

/**
 * تنزيل جسم الرد على الديسك مع حارس سكوت: التنزيل اللي بيقف عن استقبال
 * بايتات بيتقطع بعد دقايق قليلة وبيترجع المحاولة، بدل ما يقعد ماسك الشغلانة
 * 20 دقيقة لحد ما الحارس الكبير يقتل التشغيل كله.
 *
 * السقف الكلي واسع (الملفات الكبيرة legitimately بطيئة)، والسقف اللي بيشتغل
 * فعلاً هو سكوت البايتات.
 * @returns {Promise<number>} عدد البايتات المكتوبة
 */
export async function streamBodyToFile(body, dest, { idleMs = 180000, totalMs = 3600000, onByte = null } = {}) {
  const reader = body.getReader();
  const out = createWriteStream(dest);
  // ⚠️ من غير الهاندلر ده، تدمير الستريم بسبب السكوت بيرمي 'error' غير
  // متعالج ويقتل العملية كلها. الخطأ بيوصل للمتصل من الـ catch تحت.
  out.on('error', () => {});
  let bytes = 0;
  let idleTimer = null;
  let totalTimer = null;
  let abortErr = null;
  const killer = () => {
    if (abortErr) return;
    abortErr = new Error('IDLE التنزيل ساكت — مفيش بايتات');
    try { reader.cancel(abortErr).catch(() => {}); } catch { /* مش مشكلة */ }
    try { out.destroy(); } catch { /* مش مشكلة */ }
  };
  const bump = () => {
    if (idleTimer) clearTimeout(idleTimer);
    // ⚠️ من غير unref: التنزيل الشغال لازم يخلّي العملية صاحية لحد ما
    // يتقطع أو يخلص.
    idleTimer = setTimeout(killer, Math.max(1, Number(idleMs) || 180000));
  };
  if (totalMs > 0) {
    totalTimer = setTimeout(() => {
      if (abortErr) return;
      abortErr = new Error('IDLE مهلة التنزيل الكلية خلصت');
      try { reader.cancel(abortErr).catch(() => {}); } catch { /* مش مشكلة */ }
      try { out.destroy(); } catch { /* مش مشكلة */ }
    }, Number(totalMs));
  }
  bump();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (abortErr) throw abortErr;
      if (done) break;
      const buf = Buffer.from(value);
      bytes += buf.length;
      if (onByte) { try { onByte(bytes); } catch { /* مش مهم */ } }
      if (!out.write(buf)) await once(out, 'drain');
      bump();
    }
    await new Promise((resolve, reject) => { out.end((err) => (err ? reject(err) : resolve())); });
    if (abortErr) throw abortErr;
    return bytes;
  } catch (err) {
    try { out.destroy(); } catch { /* مش مشكلة */ }
    throw abortErr || err;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (totalTimer) clearTimeout(totalTimer);
  }
}

/**
 * محاولات على أي تنزيل: ملفين ليهم نفس file_id بيتشاركوا كاش السيرفر المحلي،
 * وأول واحد بيشيل الملف بعد القراية، فالتاني بياخد ENOENT. ده مش خطأ في الملف.
 */
// "fetch failed" هو اللي undici بيرميه لما الاتصال بيتقطع في نص التنزيل.
// الملف الكبير بياخد دقايق، والقطعة اللي بتفشل في الآخر بتخلي السيرفر
// محتفظ بالملف، فالمحاولة اللي بعدها بتيجي من الكاش على طول.
const TRANSIENT = /ENOENT|temporarily unavailable|wrong file_id|ETIMEDOUT|ECONNRESET|socket hang up|fetch failed|UND_ERR|other side closed|aborted|SHORT|EMPTY_PART|IDLE/i;

export async function withRetry(fn, { attempts = 10, delayMs = 3000, fixedDelay = false } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = `${String(err?.code || '')} ${String(err?.message || err)} ${String(err?.cause?.code || '')} ${String(err?.cause?.message || '')}`;
      if (!TRANSIENT.test(msg)) throw err;
      // "الملف مش متاح" بيرجع من getFile على طول — مش تنزيل اتقطع. لو لسه
      // مش متاح بعد 3 محاولات، المشكلة في الملف نفسه مش في الشبكة: بنسيب
      // الطابور يأجله بدل ما نحرق 12 دقيقة على الفاضي.
      if (/wrong file_id|temporarily unavailable/i.test(msg) && attempt >= 3) throw err;
      // التنزيل اللي بيسكت مرتين ورا بعض مش هيقوم في المحاولة العاشرة:
      // بنسيب الملف يرجع الطابور بدل ما نحرق نص ساعة عليه.
      if (/IDLE/i.test(msg) && attempt >= 2) throw err;
      // نسخة ناقصة على السيرفر المحلي (EMPTY_PART/SHORT) بترجع بنفس الحجم
      // الصغير كل محاولة — مش عطل شبكة. أربع محاولات كفاية، وبعدها الملف
      // بيتوقف بسببه بدل ما يحرق ١٢ دقيقة (٤٨ محاولة × ١٥ ثانية) على الفاضي.
      // نفس السقف بيمشي على مسار الملف الكبير، لأن الرقم هنا مش هناك.
      if (/EMPTY_PART|SHORT/i.test(msg) && attempt >= 4) throw err;
      const wait = fixedDelay ? delayMs : delayMs * attempt;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}
