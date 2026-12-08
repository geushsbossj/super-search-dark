import { toMessages, toFileText, buildBlocks } from '../src/core/render.mjs';
let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };
const PW = 'https://3alamecom.com:ali:Mu1987ha 3alamecom.com/signup/:hichamyounous@gmail.com:Mu1987ha';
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
console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
if (fail) { console.log('اللي فشل:'); bad.forEach((n) => console.log('  - ' + n)); process.exit(1); }
