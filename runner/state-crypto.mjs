// تشفير الحالة قبل ما تتحفظ على فرع في ريبو عام.
// AES-256-GCM: لو حد لمس البايتات، الفك بيرفض. المفتاح في secret مش في الريبو.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const MAGIC = Buffer.from('REVEN1\0', 'latin1'); // 7 بايت
const IV_LEN = 12;
const TAG_LEN = 16;

export function keyFromEnv(env = process.env) {
  const raw = String(env.STATE_KEY || '').trim();
  if (!raw) return null;
  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('STATE_KEY لازم يكون 32 بايت base64');
  return key;
}

export function encryptBuffer(buf, key) {
  if (!key) throw new Error('مفيش مفتاح تشفير');
  const iv = randomBytes(IV_LEN);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), body]);
}

export function decryptBuffer(blob, key) {
  if (!key) throw new Error('مفيش مفتاح تشفير');
  const b = Buffer.from(blob);
  if (b.length < MAGIC.length + IV_LEN + TAG_LEN || !b.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('الملف مش مشفّر بالصيغة دي');
  }
  const iv = b.subarray(MAGIC.length, MAGIC.length + IV_LEN);
  const tag = b.subarray(MAGIC.length + IV_LEN, MAGIC.length + IV_LEN + TAG_LEN);
  const body = b.subarray(MAGIC.length + IV_LEN + TAG_LEN);
  const d = createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]);
}

export const isEncrypted = (buf) => {
  const b = Buffer.from(buf);
  return b.length > MAGIC.length && b.subarray(0, MAGIC.length).equals(MAGIC);
};
