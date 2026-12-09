// تنزيل ملف من تيليجرام — بيشتغل مع السيرفر الرسمي ومع سيرفر محلي (--local).
//
// الفرق المهم: السيرفر المحلي بيرجّع مسار مطلق على الديسك في getFile،
// فمفيش تنزيل تاني ومفيش حد 20 ميجا. الملف بيتقري من الديسك وبعدين بيتشال.
import { readFileSync, unlinkSync, statfsSync, copyFileSync, createWriteStream, statSync, existsSync, linkSync } from 'node:fs';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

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
export async function downloadFile({ api, token, fileId, fetchImpl = fetch }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await getFileInfo(base, token, fileId, fetchImpl);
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
 * نفس التنزيل، بس على الديسك: مفيش بافر في الذاكرة.
 * مع السيرفر المحلي الملف على الديسك أصلاً، فبننسخه بدل ما نقراه كله.
 * @returns {Promise<number>} حجم الملف الناتج بالبايت
 */
export async function downloadFileToPath({ api, token, fileId, dest, fetchImpl = fetch, exec = execFileSync, onPath = null }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await getFileInfo(base, token, fileId, fetchImpl);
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
      copyFileSync(host, dest);
    }
    // ⚠️ نسخة السيرفر المحلي ممكن تكون فاضية أو ناقصة (تنزيل اتقطع قبل كده
    // واتخزن). قبل كده كنا بنرجّع صفر بايت وبنضم الجزء الفاضي على باقي
    // المجموعة، فيطلع أرشيف ناقص يتفتح ساعات على الفاضي. دلوقتي بنشيل النسخة
    // الناقصة وبنكمّل للتنزيل من تيليجرام في نفس النداء.
    const want = Number(info.result?.file_size || 0);
    const gotHost = statSync(dest).size;
    if (!want || gotHost >= want) return gotHost;
    try { dropCachedCopy(path); } catch { /* مش قاتل */ }
    try { unlinkSync(dest); } catch { /* مش قاتل */ }
  }
  // سقف وقت على جسم التنزيل نفسه: الاتصال اللي بيسكت بيفضل ماسك الشغلانة
  // للأبد، والملف بيتحسب شغال وهو مش شغال. مع السقف ده القطع بيترمي والـ
  // withRetry بيجرّب من جديد بدل ما الملف يعلّق الطابور.
  const dlSignal = () => AbortSignal.timeout(Number(process.env.TG_DL_TIMEOUT_MS || 1200000));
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
  await pipeline(Readable.fromWeb(dl.body), createWriteStream(dest));
  // تنزيل اتقطع في النص من غير ما يرمي خطأ: الملف بيوصل ناقص، و7z بعدها
  // بيقول "Is not archive" والملف كله بيتحسب فاشل بدل ما ينزّل تاني.
  // بنقارن بالحجم اللي تيليجرام قاله، والقارئ بيجرّب من جديد.
  const expected = Number(info.result?.file_size || 0);
  const got = statSync(dest).size;
  if (expected && got < expected) throw new Error(`تنزيل ناقص SHORT ${got}/${expected}`);
  return got;
}

/**
 * محاولات على أي تنزيل: ملفين ليهم نفس file_id بيتشاركوا كاش السيرفر المحلي،
 * وأول واحد بيشيل الملف بعد القراية، فالتاني بياخد ENOENT. ده مش خطأ في الملف.
 */
// "fetch failed" هو اللي undici بيرميه لما الاتصال بيتقطع في نص التنزيل.
// الملف الكبير بياخد دقايق، والقطعة اللي بتفشل في الآخر بتخلي السيرفر
// محتفظ بالملف، فالمحاولة اللي بعدها بتيجي من الكاش على طول.
const TRANSIENT = /ENOENT|temporarily unavailable|wrong file_id|ETIMEDOUT|ECONNRESET|socket hang up|fetch failed|UND_ERR|other side closed|aborted|SHORT|EMPTY_PART/i;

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
      const wait = fixedDelay ? delayMs : delayMs * attempt;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}
