// تحديد القطع الناقصة والكتب اللي كانت جواها من فهرس الكلمات.
import { planMissingPieces, missingWordIndexFiles, SEG_NAME } from '../runner/missing-pieces.mjs';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };

// المانيڤست الحقيقي بيحفظ رقم الأصل (id) في `asset`، مش اسمه — والاختبار
// لازم يبقى بنفس الشكل وإلا بيعدي على خطأ المقارنة بالرقم مع الاسم.
const manifest = [
  { n: 1, asset: '900001', items: 1, bytes: 100 },
  { n: 2, asset: '900002', items: 1, bytes: 200 },
  { n: 3, asset: '900003', items: 1, bytes: 300 },
  { n: 4, asset: '900004', items: 1, bytes: 400 },
];
// ٣ بس اللي مش موجودة
const assetNames = [SEG_NAME(1), SEG_NAME(2), SEG_NAME(4)];

// فهرس كلمات مزيّف: كل كلمة → القطع اللي فيها
const index = new Map(Object.entries({
  مونتاج: new Set([3]),
  بريمير: new Set([3]),
  تصدير: new Set([3]),
  محاسبة: new Set([1]),
  جرد: new Set([1]),
  تصميم: new Set([2, 4]),
  الوان: new Set([2]),
  كورس: new Set([1, 2, 3, 4]), // شائعة — لازم تتشال
}));
const wiStore = { piecesFor: (t) => index.get(t) || null };

const items = [
  { uid: 'aaaa1111', text_excerpt: 'كورس مونتاج على بريمير تصدير احترافي', text_chars: 900, lines: 40 },
  { uid: 'bbbb2222', text_excerpt: 'كورس محاسبة جرد دفتر', text_chars: 500, lines: 20 },
  { uid: 'cccc3333', text_excerpt: 'كورس تصميم الوان', text_chars: 700, lines: 30 },
];

const r = planMissingPieces({ manifest, assetNames, wiStore, items });
check('لقط القطعة الناقصة الوحيدة', r.missing.length === 1 && r.missing[0].n === 3, JSON.stringify(r.missing));
check('عرف الكتاب اللي كان في القطعة ٣', r.affected.length === 1 && r.affected[0].uid === 'aaaa1111', JSON.stringify(r.affected));
check('الكتاب اللي في قطعة موجودة ما اتعلّمش', !r.affected.some((a) => a.uid === 'bbbb2222' || a.uid === 'cccc3333'), JSON.stringify(r.affected.map((a) => a.uid)));
check('نسبة الأصوات مظبوطة', r.affected[0].share === 1 && r.affected[0].votes === 3, JSON.stringify(r.affected[0]));
check('الكلمة الشائعة ما اتستخدمتش', r.affected[0].words === 3, String(r.affected[0].words));

// ملف مش ليه كلمات نادرة خالص: بيتحسب «مش مقدر أحكم» مش ضايع
const r2 = planMissingPieces({ manifest, assetNames, wiStore, items: [{ uid: 'dddd4444', text_excerpt: 'كورس بس' }] });
check('الملف اللي كلماته كلها شائعة = مش مقدر أحكم', r2.affected.length === 0 && r2.undecided === 1, JSON.stringify(r2));

// فهرس الكلمات نفسه: بلوك ناقص
const wi = missingWordIndexFiles({ expected: ['wiw1-0001-0.json.gz', 'wiw1-0141-0.json.gz'], assetNames: ['wiw1-0001-0.json.gz'] });
check('بلوك فهرس الكلمات الناقص اتلقط', wi.length === 1 && wi[0] === 'wiw1-0141-0.json.gz', JSON.stringify(wi));

// مفيش قطع ناقصة: مفيش شغل
const r3 = planMissingPieces({ manifest, assetNames: manifest.map((m) => SEG_NAME(m.n)), wiStore, items });
check('كله موجود = مفيش كتب متأثرة', r3.missing.length === 0 && r3.affected.length === 0, JSON.stringify(r3));

// من غير فهرس كلمات: بيقول القطع الناقصة بس وما يخمّنش
const r4 = planMissingPieces({ manifest, assetNames, wiStore: null, items });
check('من غير فهرس: يقول القطع وما يخمّنش كتب', r4.missing.length === 1 && r4.affected.length === 0, JSON.stringify(r4));

console.log(`\n${fail ? 'FAIL' : 'OK'}  ${pass} passed, ${fail} failed`);
if (fail) { console.log('failed:', bad.join(' | ')); process.exit(1); }
