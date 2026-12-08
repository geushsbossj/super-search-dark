import { workflowFile } from '../runner/gha.mjs';

let pass = 0, fail = 0;
const check = (n, ok, x = '') => { if (ok) { pass++; console.log(`  PASS  ${n}`); } else { fail++; console.log(`  FAIL  ${n} -> ${x}`); } };

const a = workflowFile({ GITHUB_WORKFLOW_REF: 'o/r/.github/workflows/bot.yml@refs/heads/main' });
check('من GITHUB_WORKFLOW_REF بنجيب اسم الملف', a === 'bot.yml', a);

const b = workflowFile({ GITHUB_WORKFLOW: 'bot' });
check('اسم الـ workflow لوحده مبيتبعتش (404)', b === 'bot.yml', b);

const c = workflowFile({ GITHUB_WORKFLOW: 'probe.yml' });
check('لو فيه اسم ملف بنستخدمه زي ما هو', c === 'probe.yml', c);

console.log(`\nالنتيجة: ${pass} نجح، ${fail} فشل`);
process.exit(fail ? 1 : 0);
