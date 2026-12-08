import { toMessages, toFileText, buildBlocks, splitEntries } from '../src/core/render.mjs';
let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };
// إدخال واحد بس — عشان اختبارات القص والدمج متتشوش بتقسيم الإدخالات
const PW = '3alamecom.com/signup/:hichamyounous@gmail.com:Mu1987ha';
const LONG = 'x'.repeat(500) + ' password=Zz99!@# ' + 'y'.repeat(200);
const res = { items: [
  { uid: 'a', title: '3alamecom.com-6-999.txt', line: PW, text_status: 'done' },
  { uid: 'a', title: '3alamecom.com-6-999.txt', line: PW.slice(0, 40), text_status: 'done' },
  { uid: 'a', title: '3alamecom.com-6-999.txt', line: PW, text_status: 'done' },
  { uid: 'b', title: 'big.txt', line: LONG, text_status: 'done' },
  { uid: 'c', title: 'queued.rar', line: '', text_status: 'queued' },
], groups: [] };
const { header, blocks, pending } = buildBlocks(res, 2);
check('العنوان فيه العدد', header === 'لقيت 2 مطابقة', header);
check('بلوك لكل ملف', blocks.length === 2, String(blocks.length));
check('السطر الأول اسم الملف', blocks[0].split('\n')[0] === '3alamecom.com-6-999.txt', blocks[0]);
check('السطر الكامل زي ما هو بايت ببايت', blocks[0].split('\n')[1] === PW, blocks[0]);
check('مفيش نقط ولا قص', !/…|\.\.\./.test(blocks[0]), '');
check('الباسورد والإيميل كاملين', blocks[0].includes('Mu1987ha') && blocks[0].includes('hichamyounous@gmail.com'), '');
check('المكرر والبادئة اتدمجوا', blocks[0].split('\n').length === 2, blocks[0]);
check('السطر الطويل من غير قص', blocks[1].split('\n')[1] === LONG, String(blocks[1].length));
check('عدد المعلقين', pending === 1, String(pending));
const msgs = toMessages(res, 2, 400);
check('مفيش بلوك اتقطع في نصه', msgs.join('\n\n').includes(blocks[0]), '');
check('السطر الطويل اتقسم على رسايل', msgs.join('').includes(LONG.slice(0, 100)), msgs.map((m) => m.length).join(','));
check('العنوان مرة واحدة', msgs.filter((m) => m.includes('لقيت 2 مطابقة')).length === 1, '');
const txt = toFileText(res, 2);
check('الملف فيه نفس البلوكات بنفس الترتيب', txt.indexOf(blocks[0]) < txt.indexOf(blocks[1]), '');
check('الملف فيه السطر كامل', txt.includes(PW), '');
check('الملف فيه ملاحظة الاستخراج مرة واحدة', (txt.match(/لسه بيتفكّ/g) || []).length === 1, '');
const huge = { items: [{ uid: 'z', title: 'huge.txt', line: 'A'.repeat(9000), text_status: 'done' }], groups: [] };
const hm = toMessages(huge, 1);
check('سطر أطول من الحد بيتقسم', hm.length >= 3, String(hm.length));
check('مفيش حرف ضاع', hm.join('').replace(/[^A]/g, '').length === 9000, String(hm.join('').replace(/[^A]/g, '').length));

// ── سطر فيه كذا إدخال ورا بعضه: لازم يتفتح إدخال في كل سطر، بالحرف ──
const REAL = 'https://3alamecom.com:ali:Mu1987ha 3alamecom.com/signup/:hichamyounous@gmail.com:)uXi!^mx4bk*dGh 3alamecom.com/product/seamless-transitions-4/:mohamed awwad:Mohamed@196077# https://3alamecom.com:abomshari1989gmailcom:At102030 https://3alamecom.com/signup/:abomshari1989gmailcom:At102030 3alamecom.com/account:abdelalmahoud9@gmail.com:Zamalek14';
const EXPECT = [
  'https://3alamecom.com:ali:Mu1987ha',
  '3alamecom.com/signup/:hichamyounous@gmail.com:)uXi!^mx4bk*dGh',
  '3alamecom.com/product/seamless-transitions-4/:mohamed awwad:Mohamed@196077#',
  'https://3alamecom.com:abomshari1989gmailcom:At102030',
  'https://3alamecom.com/signup/:abomshari1989gmailcom:At102030',
  '3alamecom.com/account:abdelalmahoud9@gmail.com:Zamalek14',
];
const got = splitEntries(REAL);
check('السطر الحقيقي بيتقسم 6 إدخالات', got.length === 6, JSON.stringify(got));
check('كل إدخال بالحرف زي ما هو', JSON.stringify(got) === JSON.stringify(EXPECT), JSON.stringify(got));
check('الإدخال اللي فيه :)uXi سليم', got[1].includes(':)uXi!^mx4bk*dGh'), got[1]);
check('الإدخال اللي فيه # سليم', got[2].endsWith('Mohamed@196077#'), got[2]);
check('الإيميل جوه الإدخال مقطّعش', got[1].includes('hichamyounous@gmail.com'), got[1]);
const AR = 'الف مبروك يا صاحبي، الملف ده فيه كل حاجة عن السيرفر والداتابيز بتاعتنا';
check('جملة عربي عادية مبتتقسمش', JSON.stringify(splitEntries(AR)) === JSON.stringify([AR]), JSON.stringify(splitEntries(AR)));
const ONE = 'شوف 3alamecom.com:ali:Mu1987ha بس';
check('إدخال واحد بس = السطر كامل زي ما هو', JSON.stringify(splitEntries(ONE)) === JSON.stringify([ONE]), JSON.stringify(splitEntries(ONE)));
const blk = buildBlocks({ items: [{ uid: 'z', title: 'log.txt', line: REAL, text_status: 'done' }] }, 1);
check('البلوك فيه اسم الملف وبعده 6 سطور', blk.blocks.length === 1 && blk.blocks[0].split('\n').length === 7, JSON.stringify(blk.blocks));
check('العنوان بيعدّ البلوك', blk.header === 'لقيت 1 مطابقة', blk.header);
const msg = toMessages({ items: [{ uid: 'z', title: 'log.txt', line: REAL, text_status: 'done' }] }, 1).join('\n');
check('الرسالة فيها الستة إدخالات كاملة', EXPECT.every((e) => msg.includes(e)), msg.slice(0, 80));

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((n) => console.log('  - ' + n)); process.exit(1); }
