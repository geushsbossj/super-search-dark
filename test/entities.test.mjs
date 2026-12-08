// الكيانات: لازم تلقط دومين، يوزرنيم، رقم، IP، وكوكيز — وكل واحدة بمكانها.
import { extractEntities, extractNumbers, maskValue, ENTITY_KINDS_AR } from '../src/core/entities.js';

let pass = 0, fail = 0; const bad = [];
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; bad.push(n); console.log(`  FAIL  ${n}  ->  ${x}`); } };
const kinds = (t) => extractEntities(t).map((e) => e.kind);
const find = (t, k) => extractEntities(t).find((e) => e.kind === k);

const text = 'سيرفر 192.168.1.25 وشغال على 10.0.0.7 وبورت 8080، والدومين api.example.com، '
  + 'اليوزر @tariq_dev، والتليفون +201116826549، والإيميل t@example.com، '
  + 'والكوكيز: session=abc123def456; csrftoken=zzz999; theme=dark';

check('IPv4 اتلقط', kinds(text).includes('ip'), JSON.stringify(kinds(text)));
check('IPv4 قيمته صح', find(text, 'ip')?.value === '192.168.1.25', JSON.stringify(find(text, 'ip')));
check('IPv4 عنده مكان في النص', typeof find(text, 'ip')?.char_start === 'number' && find(text, 'ip').char_start > 0);
check('IPv6 اتلقط', kinds('الجهاز على 2001:0db8:85a3:0000:0000:8a2e:0370:7334').includes('ip'), JSON.stringify(kinds('2001:0db8:85a3:0000:0000:8a2e:0370:7334')));
check('رقم مش IP ما بيتلقطش كـ IP', !kinds('العدد 999.999.999.999').includes('ip'), JSON.stringify(kinds('العدد 999.999.999.999')));
check('دومين اتلقط', find(text, 'domain')?.value === 'api.example.com', JSON.stringify(find(text, 'domain')));
check('يوزرنيم اتلقط', find(text, 'handle')?.value === '@tariq_dev', JSON.stringify(find(text, 'handle')));
check('تليفون اتلقط', Boolean(find(text, 'phone')), JSON.stringify(find(text, 'phone')));
check('كوكيز اتلقطت', kinds(text).includes('cookie'), JSON.stringify(kinds(text)));
const ck = find(text, 'cookie');
check('الكوكيز فيها الأزواج', /session=/.test(ck?.value || '') && /csrftoken=/.test(ck?.value || ''), ck?.value);
check('الكوكيز ليها مكان', typeof ck?.char_start === 'number');
check('كوكي واحد باسم معروف بيتلقط', kinds('token=abcdef123456').includes('cookie'), JSON.stringify(kinds('token=abcdef123456')));
check('كلام عادي مش كوكي', !kinds('الملف ده بيتكلم عن الكورسات').includes('cookie'), JSON.stringify(kinds('الملف ده بيتكلم عن الكورسات')));
check('الكوكي متخفي في العرض', !/abc123def456/.test(maskValue('cookie', ck?.value || '')), maskValue('cookie', ck?.value || ''));
check('الأنواع كلها ليها اسم عربي', ['ip', 'cookie', 'domain', 'handle', 'phone'].every((k) => ENTITY_KINDS_AR[k]), JSON.stringify(ENTITY_KINDS_AR));
// ── باسوردات قوايم التسريب ──
const leak = 'tariq@mail.com:Passw0rd!99\nali;P@ss123\nmona|Hunter2x\nsam\tQwerty77';
const pw = extractEntities(leak, 40).filter((e) => e.kind === 'password');
check('زوج user:pass اتلقط', pw.some((e) => e.value === 'tariq@mail.com:Passw0rd!99'), JSON.stringify(pw.map((e) => e.value)));
check('فاصل ; اتلقط', pw.some((e) => e.value === 'ali;P@ss123'), JSON.stringify(pw.map((e) => e.value)));
check('فاصل | اتلقط', pw.some((e) => e.value === 'mona|Hunter2x'), JSON.stringify(pw.map((e) => e.value)));
check('فاصل tab اتلقط', pw.some((e) => e.value === 'sam\tQwerty77'), JSON.stringify(pw.map((e) => e.value)));
check('الباسورد لوحده كيان منفصل', pw.some((e) => e.norm === 'passw0rd 99') && pw.some((e) => e.norm === 'hunter2x'), JSON.stringify(pw.map((e) => e.norm)));
check('الزوج بيتطبع بفاصل موحّد عشان البحث', pw.some((e) => e.norm === 'mona hunter2x'), JSON.stringify(pw.map((e) => e.norm)));
check('اللينك مش باسورد', !extractEntities('https://example.com/path').some((e) => e.kind === 'password'));
check('IPv6 مش باسورد', !extractEntities('2001:0db8:85a3:0000:0000:8a2e:0370:7334').some((e) => e.kind === 'password'));
check('البورت مش باسورد', !extractEntities('السيرفر 10.0.0.7:8080').some((e) => e.kind === 'password'));
check('password= بيفضل بيانات دخول', extractEntities('password:secret123').some((e) => e.kind === 'credential'));
check('الباسورد متخفي في العرض', !/P@ss123/.test(maskValue('password', 'ali;P@ss123')), maskValue('password', 'ali;P@ss123'));
check('الباسورد لوحده متخفي', !/Hunter2x/.test(maskValue('password', 'Hunter2x')), maskValue('password', 'Hunter2x'));
check('نوع الباسورد ليه اسم عربي', Boolean(ENTITY_KINDS_AR.password), JSON.stringify(ENTITY_KINDS_AR.password));

check('الأرقام الطويلة بتتسجل', extractNumbers('كود 1234567890').some((e) => e.value.includes('1234567890')), JSON.stringify(extractNumbers('كود 1234567890')));

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
if (fail) { console.log(bad.join('\n')); process.exit(1); }
