// مداخل الفيديو/الصوت جوه الأرشيف: ما بتتاخدش غير لما التحويل الصوتي يبقى مفتوح،
// وبسقف حجم للمدخل وعدد مداخل لكل أرشيف.
import { pickEntries } from '../extractor/archive.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const items = [
  { name: 'notes.txt', size: 1000, folder: false },
  { name: 'lesson1.mp4', size: 300 * 1024 * 1024, folder: false },
  { name: 'lesson2.mp4', size: 200 * 1024 * 1024, folder: false },
  { name: 'cover.jpg', size: 50000, folder: false },
  { name: 'audio.mp3', size: 10 * 1024 * 1024, folder: false },
  { name: 'huge.mkv', size: 900 * 1024 * 1024, folder: false },
];

// الافتراضي: زي الأول بالظبط — الفيديو والصوت ما بيتاخدوش
const off = pickEntries(items, { from: 0 });
check('من غير التحويل: النصي بس', off.names.join(',') === 'notes.txt', off.names.join(','));
check('من غير التحويل: مفيش فيديو', !off.names.some((n) => /\.(mp4|mkv|mp3)$/.test(n)), off.names.join(','));

// التحويل مفتوح: بيدخل بس بسقف العدد (٣) وسقف الحجم (٤٠٠ ميجا)
const on = pickEntries(items, { from: 0, allowAv: true });
check('التحويل مفتوح: النصي لسه موجود', on.names.includes('notes.txt'), on.names.join(','));
check('التحويل مفتوح: الفيديو والصوت دخلوا', on.names.includes('lesson1.mp4') && on.names.includes('audio.mp3'), on.names.join(','));
check('سقف الحجم بيرمي الضخم', !on.names.includes('huge.mkv'), on.names.join(','));
check('سقف العدد ٣ مداخل صوت/فيديو', on.names.filter((n) => /\.(mp4|mkv|mp3)$/.test(n)).length === 3, on.names.join(','));

const tight = pickEntries(items, { from: 0, allowAv: true, avLimit: 1 });
check('سقف عدد ١', tight.names.filter((n) => /\.(mp4|mkv|mp3)$/.test(n)).length === 1, tight.names.join(','));

const small = pickEntries(items, { from: 0, allowAv: true, avMaxBytes: 20 * 1024 * 1024, avLimit: 9 });
check('سقف حجم صغير يخلي الصوت بس', small.names.filter((n) => /\.(mp4|mkv|mp3)$/.test(n)).join(',') === 'audio.mp3', small.names.join(','));

const none = pickEntries(items, { from: 0, allowAv: false, avLimit: 9 });
check('مقفول + سقف كبير: لسه مفيش فيديو', none.names.length === 1, none.names.join(','));

// العدّاد: بيعد كل مداخل الصوت/الفيديو في القايمة حتى لو ما اتختارتش.
// ده الرقم اللي بيقيس كام ساعة فيديو في المكتبة من غير أي تحويل أو تنزيل.
const counted = pickEntries(items, { from: 0, allowAv: false });
check('العدّاد شاف ٤ مداخل صوت/فيديو', counted.avSeen === 4, String(counted.avSeen));
check('العدّاد جمع البايتات', counted.avSeenBytes === (300 + 200 + 10 + 900) * 1024 * 1024, String(counted.avSeenBytes));
check('العدّاد مش بيغيّر الاختيار', counted.names.join(',') === 'notes.txt', counted.names.join(','));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
