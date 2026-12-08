// تنزيل ملف من تيليجرام — بيشتغل مع السيرفر الرسمي ومع سيرفر محلي (--local).
//
// الفرق المهم: السيرفر المحلي بيرجّع مسار مطلق على الديسك في getFile،
// فمفيش تنزيل تاني ومفيش حد 20 ميجا. الملف بيتقري من الديسك وبعدين بيتشال.
import { readFileSync, unlinkSync, statfsSync, copyFileSync, createWriteStream, statSync, existsSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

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
 * @param {{api?:string, token:string, fileId:string, fetchImpl?:Function}} o
 * @returns {Promise<Buffer>}
 */
export async function downloadFile({ api, token, fileId, fetchImpl = fetch }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await (
    await fetchImpl(`${base}/bot${token}/getFile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
    })
  ).json();
  if (!info?.ok) throw new Error(info?.description || 'getFile فشل');

  const path = String(info.result?.file_path || '');
  // سيرفر محلي: الملف على الديسك أصلاً — بنقريه وبنشيله ورانا
  // ⚠️ مسار السيرفر المحلي جوّه الكونتينر مش موجود على الجهاز اللي بيشغّل
  // البوت، فبنقراه من الديسك بس لو موجود فعلًا، وإلا بننزّله بالـ HTTP من
  // السيرفر المحلي نفسه (نفس البورت). ومش بنمسح كاش السيرفر: لو مسحناه
  // بيفضل يرجّع مسار مش موجود لنفس الـ file_id.
  if (path.startsWith('/') && existsSync(path)) return readFileSync(path);
  const dl = await fetchImpl(`${base}/file/bot${token}/${path}`);
  if (!dl.ok) throw new Error(`تحميل الملف رجّع ${dl.status}`);
  return Buffer.from(await dl.arrayBuffer());
}

/**
 * نفس التنزيل، بس على الديسك: مفيش بافر في الذاكرة.
 * مع السيرفر المحلي الملف على الديسك أصلاً، فبننسخه بدل ما نقراه كله.
 * @returns {Promise<number>} حجم الملف الناتج بالبايت
 */
export async function downloadFileToPath({ api, token, fileId, dest, fetchImpl = fetch }) {
  const base = String(api || 'https://api.telegram.org').replace(/\/+$/, '');
  const info = await (
    await fetchImpl(`${base}/bot${token}/getFile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: fileId }),
    })
  ).json();
  if (!info?.ok) throw new Error(info?.description || 'getFile فشل');

  const path = String(info.result?.file_path || '');
  if (path.startsWith('/') && existsSync(path)) {
    copyFileSync(path, dest);
    return statSync(dest).size;
  }
  const dl = await fetchImpl(`${base}/file/bot${token}/${path}`);
  if (!dl.ok) throw new Error(`تحميل الملف رجّع ${dl.status}`);
  await pipeline(Readable.fromWeb(dl.body), createWriteStream(dest));
  return statSync(dest).size;
}

/**
 * محاولات على أي تنزيل: ملفين ليهم نفس file_id بيتشاركوا كاش السيرفر المحلي،
 * وأول واحد بيشيل الملف بعد القراية، فالتاني بياخد ENOENT. ده مش خطأ في الملف.
 */
const TRANSIENT = /ENOENT|temporarily unavailable|wrong file_id|ETIMEDOUT|ECONNRESET|socket hang up/i;

export async function withRetry(fn, { attempts = 10, delayMs = 3000, fixedDelay = false } = {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const msg = `${String(err?.code || '')} ${String(err?.message || err)}`;
      if (!TRANSIENT.test(msg)) throw err;
      const wait = fixedDelay ? delayMs : delayMs * attempt;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}
