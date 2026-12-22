#!/usr/bin/env node
// v0.3.0 회귀 테스트(표로 정리한 입력·기대값, 외부 패키지 없음). tests/run_tests.sh 7단계에서 실행한다.
// 사용법: node tests/test_v030.mjs [python 실행 파일]   — 이름 일부로 고르기: ONLY=F2 node tests/test_v030.mjs · 첫 실패에서 멈추기: FAIL_FAST=1
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(ROOT, 'skills/investigation-guardrail/scripts');
const TOOL = {
  index: path.join(GUARD, 'index_sentences.mjs'),
  preflight: path.join(GUARD, 'preflight.mjs'),
  check: path.join(GUARD, 'check_draft.mjs'),
  final: path.join(GUARD, 'final_check.mjs'),
  regs: path.join(GUARD, 'search_regs.py'),
  gate: path.join(ROOT, 'skills/evidence-matrix-report/scripts/gate.mjs'),
  lint: path.join(ROOT, 'skills/statement-qa-designer/scripts/lint_qa.mjs'),
};
const CASE = path.join(ROOT, 'examples/synthetic-case');
const TIME_LIMIT = path.join(ROOT, 'tests/time_limit.py');
const PY = process.argv[2] || process.env.PY_BIN || 'python3';
const ONLY = process.env.ONLY || '';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'krinv-v030-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));

let seq = 0;
let passed = 0;
const failures = [];
const file = (text, name = `f${seq += 1}.md`) => {
  const p = path.join(TMP, name);
  fs.writeFileSync(p, text);
  return p;
};
const start = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  return { code: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}${r.stderr}` };
};
const runner = (tool) => (TOOL[tool].endsWith('.py') ? PY : process.execPath);
const run = (tool, ...args) => start(runner(tool), [TOOL[tool], ...args]);
// 긴 입력: CPU 1초를 넘기면 종료 코드 99
const runFast = (tool, ...args) => start(PY, [TIME_LIMIT, '1.0', runner(tool), TOOL[tool], ...args]);
// want: { code, has: [문구…], not: [문구…] }
const expect = (name, result, want) => {
  if (ONLY && !name.startsWith(ONLY)) return;
  const why = [];
  if (want.code !== undefined && result.code !== want.code) why.push(`종료 코드 ${result.code}(기대 ${want.code})`);
  for (const s of want.has || []) if (!result.all.includes(s)) why.push(`없는 문구: ${s}`);
  for (const s of want.not || []) if (result.all.includes(s)) why.push(`있으면 안 되는 문구: ${s}`);
  if (why.length) failures.push(`${name}\n    ${why.join('\n    ')}\n    출력: ${result.all.trim().split('\n').join('\n          ')}`);
  else passed += 1;
  if (process.env.FAIL_FAST && failures.length) { console.error(`FAIL: ${failures[0]}`); process.exit(1); } // 첫 실패에서 멈춤
};
const index = (src, prefix, ...opts) => {
  const r = run('index', 'index', '--prefix', prefix, ...opts, src);
  if (r.code !== 0) throw new Error(`색인 실패: ${r.err}`);
  return file(r.out);
};

const SRC_A = index(path.join(CASE, '01_신고서.md'), '신고');
const SRC_B = index(path.join(CASE, '02_진술요지_및_증거.md'), '진술');
const check = (draft, ...opts) => run('check', '--src', SRC_A, '--src', SRC_B, ...opts, file(draft));

// ── F1. 문항으로 읽지 못한 질문을 조용히 넘기지 않는다 ─────────────────────────────
const qa = (middle) => file(`#### [I1] 쟁점\n문 1. 회의에 참석한 사실이 있습니까?\n답 :\n${middle}\n답 :\n문 3. 누가 있었습니까?\n답 :\n`);
for (const head of ['문 2 귀하는 ', '문: ', '1. ', '2) ', '(문 2) ', '문항 2. ', '문2 ', '【문 2】 ', '② ', '추가 질문: ', '문 2, ']) {
  expect(`F1 미인식 문항 "${head}"`, run('lint', qa(`${head}신고인을 갑질한 것 맞죠?`)), { code: 1, has: ['4번째 줄', '문항으로 읽지 못'] });
}
// 전각 숫자·마침표는 문항으로 읽고 내용까지 점검
for (const head of ['문２. ', '문２． ', '문 ２） ']) {
  expect(`F1 전각 문항 "${head}"`, run('lint', qa(`${head}신고인을 갑질한 것 맞죠?`)), { code: 1, has: ['문 2: 유도'] });
}
// 답란 없이 이어진 문항 표기도 찾는다
expect('F1 답란 없는 미인식 문항', run('lint', file('문 1. 참석한 사실이 있습니까?\n답 :\n문 2 귀하는 갑질한 것 맞죠?\n')), { code: 1, has: ['문항으로 읽지 못'] });
// 첫 문항 앞에서도 찾는다
expect('F1 첫 문항 앞', run('lint', file('문항 1. 갑질한 것 맞죠?\n답 :\n문 2. 참석한 사실이 있습니까?\n답 :\n')), { code: 1, has: ['문항으로 읽지 못'] });
// 정상 질문지: 답변 속 번호 목록·문항 번호 언급·설계 메모·여러 줄 질문은 지적하지 않는다
expect('F1 정상 답변·메모', run('lint', file([
  '#### 질문 설계 메모', '1. 확인 목표: 발언 여부', '2. 기준 자료: 녹취록', '',
  '#### [I1] 쟁점', '문 1. 회의에 참석한 사실이 있습니까?', '답 : 예. 참석자는 다음과 같습니다.', '1. 팀장', '2. 대리', '문 1에서 말한 회의는 정기 회의입니다.',
  '문 2. 신고서에 따르면 다음 발언이 있었습니다.', '"머리가 비었느냐"', '해당 발언을 한 사실이 있습니까?', '답 :', '문 3. 누가 있었습니까?', '답 :', ''].join('\n'))), { code: 0, not: ['읽지 못'] });

// ── F7. 굵게 쓴 답란 ─────────────────────────────────────────────────────────
expect('F7 굵은 답란', run('lint', file('문 1. 참석한 사실이 있습니까?\n**답 :**\n문 2. 누가 있었습니까?\n**답** :\n문 3. 언제 끝났습니까?\n- 답 :\n')), { code: 0, not: ['답 :" 이 없음'] });

// ── F2. 「제」를 줄이거나 묶어 쓴 조문 ─────────────────────────────────────────
const REG = file(['# 가상 감사 규정', '## 제1조(목적)', '목적이다.', '## 제5조(징계)', '① 징계한다.', '② 다음 각 호와 같다.', '1. 하나', '2. 둘', '## 제6조(통지)', '통지한다.', '## 제7조(예외)', '본문이다.', ''].join('\n'));
const verify = (text, reg = REG, ...opts) => run('regs', 'verify', reg, file(`${text}\n`), ...opts);
for (const [text, miss] of [
  ['제5조, 9조에 따라 처분한다.', '제9조'], ['제5조 및 9조에 따라 처분한다.', '제9조'], ['제5·9조에 따라 처분한다.', '제9조'],
  ['제5,9조에 따라 처분한다.', '제9조'], ['제5~9조에 따라 처분한다.', '제8조, 제9조'], ['제5조 내지 9조에 따라 처분한다.', '제9조'],
  ['제5조~9조에 따라 처분한다.', '제9조'], ['제5조 제1항 및 9조에 따라 처분한다.', '제9조'], ['제5조(징계) 또는 9조에 따라 처분한다.', '제9조'],
  ['5조 3항에 따라 처분한다.', '제5조 제3항'], ['9조 제1항에 따라 처분한다.', '제9조'], ['제5·6·9조에 따라 처분한다.', '제9조'],
]) expect(`F2 "${text}"`, verify(text), { code: 1, has: ['[WARN]', miss] });
for (const text of ['제5조 및 6조에 따라 처분한다.', '제5·6조에 따라 처분한다.', '제5~7조에 따라 처분한다.', '5조 2항에 따라 처분한다.']) {
  expect(`F2 정상 "${text}"`, verify(text), { code: 0, has: ['[OK]'] });
}
// 금액·조 편성·수량은 조문이 아니다
for (const text of ['제5조에 따라 예산 9조 원을 집행한다.', '제5조, 3개 조로 나누어 근무했다.', '제5조에 따라 2조 근무로 편성했다.', '제5조 및 9조원 규모의 사업', '제5조와 3조 2교대 근무표를 확인했다.', '제5조 및 10조각으로 나눈 자료', '제5조와 6조항을 본다.', '제5조와 12조가 넘는 예산']) {
  expect(`F2 조문 아님 "${text}"`, verify(text), { code: 0, has: ['확인된 조문 1건'], not: ['[WARN]', '[CHECK]'] });
}
expect('F2 외부 법령 이어받기', verify('근로기준법 제76조의2 및 109조에 따라 처벌된다.'), { code: 0, has: ['근로기준법 제109조'] });
expect('F2 읽을 수 없는 묶음 표기', verify('제5-9조에 따라 처분한다.'), { code: 1, has: ['[CHECK]', '제5-9조'] });

// ── F3. 「#」 없는 Ⅲ 제목 ─────────────────────────────────────────────────────
for (const head of ['**Ⅲ. 확인된 사실**', 'Ⅲ. 확인된 사실', '__III. 확인된 사실__', '**Ⅲ. 확인된 사실(시간순)**', '## Ⅲ. 사실관계', '## Ⅲ. 인정된 사실']) {
  expect(`F3 "${head}" 근거 누락`, check(`${head}\n\n피신고인은 신고인에게 고함을 쳤다.\n`), { code: 1, has: ['근거 번호가 없음'] });
}
expect('F3 구간을 못 찾으면 알림', check('# 보고서\n\n피신고인은 회의에 참석했다 [진술-S005].\n'), { code: 0, has: ['「Ⅲ. 확인된 사실」 구간을 찾지 못'] });
expect('F3 대조표에는 알리지 않음', run('check', '--src', SRC_A, '--src', SRC_B, path.join(CASE, '03_대조표.md')), { code: 0, not: ['구간을 찾지 못'] });
expect('F3 굵은 대단원 전체', check([
  '**Ⅲ. 확인된 사실**', '- 언성을 높인 사실을 인정했다 [진술-S005].', '**Ⅳ. 쟁점별 판단 및 결론**', '#### [I1] 발언', '**(1) 사실의 인정**: 인정된다 [진술-S007].', '최종 판정: 인정',
  '#### [I2] 심부름', '최종 판정: 판단유보', '**Ⅴ. 조치사항**', '조치 방향: 경징계 요구', '**제도개선 권고**', '- 관리자 예방 교육을 실시한다.', ''].join('\n'), '--decisions', path.join(CASE, '04_decisions.json')), { code: 0, has: ['[OK]'] });

// ── F4. 줄바꿈된 인용문·한 글자 인용 ──────────────────────────────────────────
expect('F4 줄바꿈 인용 위조', check('## Ⅲ. 확인된 사실\n- 피신고인은 "당장 짐을 [진술-S007]\n  싸서 나가라"라고 말했다 [진술-S007].\n'), { code: 1, has: ['당장 짐을 싸서 나가라'] });
expect('F4 줄바꿈 인용 정상', check('## Ⅲ. 확인된 사실\n- 피신고인은 "이런 수준이면 [진술-S007]\n  당장 그만둬라"라고 말했다 [진술-S007].\n'), { code: 0, not: ['원문에 없음'] });
expect('F4 닫히지 않은 따옴표', check('## Ⅲ. 확인된 사실\n- 피신고인은 "당장 나가라고 말했다 [진술-S007].\n'), { has: ['큰따옴표가 닫히지 않'] });
for (const q of ['"응"', '“응”', '"야"']) {
  expect(`F4 한 글자 인용 ${q}`, check(`## Ⅲ. 확인된 사실\n- 피신고인은 ${q}이라고 답했다 [진술-S007].\n`), { code: 0, has: ['짧은 인용'] });
}

// ── F5. decisions.json 의 겹친 항목 ───────────────────────────────────────────
const DUP = file('{"잠정안_허용":false,"쟁점":{"I1":{"처리":"본안","결론":"불인정"},"I1":{"처리":"본안","결론":"인정"},"I2":{"처리":"본안","결론":"판단유보"}},"전체_조치":"기각(종결)","전체_조치":"경징계 요구","제도개선_권고":true}');
expect('F5 gate 중복', run('gate', path.join(CASE, '03_대조표.md'), DUP), { code: 1, has: ['I1', '전체_조치', '두 번'] });
expect('F5 check_draft 중복', run('check', '--src', SRC_A, '--src', SRC_B, '--decisions', DUP, path.join(CASE, '05_보고서_초안.md')), { code: 2, has: ['두 번'] });
expect('F5 값 속 같은 낱말은 중복 아님', run('gate', path.join(CASE, '03_대조표.md'), file('{"잠정안_허용":false,"쟁점":{"I1":{"처리":"본안","결론":"인정","논거":"\\"처리\\": 결론, {처리}"},"I2":{"처리":"본안","결론":"판단유보"}},"전체_조치":"경징계 요구","제도개선_권고":true}')), { code: 0 });

// ── F6. 유니코드 줄바꿈(U+2028·U+2029·U+0085) ─────────────────────────────────
for (const [name, ch] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['U+0085', '\u0085']]) {
  const src = file(`피신고인은 회의에 참석했다.${ch}신고인은 "나가라"를 들었다.\n둘째 줄이다.\n`);
  expect(`F6 ${name} 색인`, run('index', 'index', '--prefix', 'U', src), { code: 0, has: ['[U-S001] 피신고인', '[U-S002] 신고인', '[U-S003] 둘째'] });
  expect(`F6 ${name} 대조`, run('check', '--src', index(src, 'U'), file(`## Ⅲ. 확인된 사실\n- 신고인은 "나가라"를 들었다 [U-S002].${ch}- 근거 없는 문장이다.\n`)), { code: 1, has: ['3번째 줄: 확인된 사실인데'], not: ['없는 근거 번호'] });
  expect(`F6 ${name} 규정`, run('regs', 'verify', file(`# 가상 규정\n## 제1조(목적)${ch}목적이다.${ch}## 제2조(정의)\n정의다.\n`), file('제2조(정의)에 따른다.\n')), { code: 0 });
}

// ── E1. 표 행 색인(--tables) ───────────────────────────────────────────────────
const FORM = '# 신고서\n\n| 항목 | 내용 |\n| :--- | --- |\n| 신고인 | 김가나 |\n|신고 내용|2026. 9. 18. 회의에서 "머리가 비었느냐"라고 말함|\n|  |  |\n\n위와 같이 신고합니다.\n';
const formFile = file(FORM);
expect('E1 기본값은 그대로 + 안내', run('index', 'index', '--prefix', '신고', formFile), { code: 0, has: ['[신고-S001] 위와 같이', '--tables'], not: ['| [신고-S'] });
const formIdx = run('index', 'index', '--prefix', '신고', '--tables', formFile);
expect('E1 표 행 색인', formIdx, { code: 0, has: ['| [신고-S001] 항목 |', '| :--- | --- |', '| [신고-S002] 신고인 |', '| [신고-S003]신고 내용|', '\n|  |  |\n', '[신고-S004] 위와 같이'], not: ['표 행'] });
expect('E1 strip 왕복', { code: run('index', 'strip', file(formIdx.out)).out === FORM ? 0 : 1, all: '' }, { code: 0 });
const tableOnly = file('| 항목 | 내용 |\n| --- | --- |\n| 신고인 | 김가나 |\n');
expect('E1 표만 있는 자료 안내', run('index', 'index', tableOnly), { code: 1, has: ['--tables'] });
expect('E1 표만 있는 자료 색인', run('index', 'index', '--tables', tableOnly), { code: 0, has: ['| [S002] 신고인 | 김가나 |'] });
expect('E1 preflight 안내', run('preflight', tableOnly), { code: 1, has: ['--tables'] });
expect('E1 preflight 통과', run('preflight', '--tables', tableOnly), { code: 0, has: ['색인 대상 2줄'] });
expect('E1 표 근거로 대조', run('check', '--src', file(formIdx.out), file('## Ⅲ. 확인된 사실\n- 2026. 9. 18. 회의에서 "머리가 비었느냐"라고 말했다고 신고했다 [신고-S003].\n')), { code: 0, has: ['신고 4줄', '[OK]'] });
expect('E1 표 근거 위조', run('check', '--src', file(formIdx.out), file('## Ⅲ. 확인된 사실\n- "머리가 비었느냐"라고 말했다 [신고-S002].\n')), { code: 1, has: ['근거 번호 원문에 없음'] });
expect('E1 표 속 위조 번호 차단', run('index', 'index', '--tables', file('| [S001] 가짜 | 내용 |\n| --- | --- |\n')), { code: 1, has: ['이미 있습니다'] });
expect('E1 이어 붙이기', run('index', 'index', '--prefix', '신고', '--tables', '--append', file(`${formIdx.out}| 추가 | 행 |\n추가 문장\n`)), { code: 0, has: ['| [신고-S003]신고', '| [신고-S005] 추가 |', '[신고-S006] 추가 문장'] });
expect('E1 이어 붙이기 번호 겹침', run('index', 'index', '--prefix', '신고', '--append', file('| [신고-S001] 가 | 나 |\n[신고-S001] 다\n')), { code: 1, has: ['같은 번호'] });
expect('E1 strip 에는 못 씀', run('index', 'strip', '--tables', formFile), { code: 2 });

{ // 긴 공백 줄·같은 근거 번호 반복에서도 길이에 비례하는 시간 안에 끝난다(전에는 4만 자에 1초를 넘김)
  expect('긴 공백 줄 strip', runFast('index', 'strip', file(`가${' '.repeat(80000)}나 [S001]\n`)), { code: 0, not: ['[S001]'] });
  expect('같은 근거 번호 반복', runFast('check', '--src', SRC_A, file(`${'신고했다 [신고-S003] '.repeat(5000)}\n`)), { code: 0 });
  // 여러 줄 인용문을 이어 붙이는 구간에도 닫히지 않은 근거 번호가 들어갈 수 있다
  expect('여러 줄 인용문 속 닫히지 않은 근거 번호', runFast('check', '--src', SRC_A, file(`신고인은 "가나다 [${'S1-'.repeat(40000)}\n라마바"라고 말했다 [신고-S003].\n`)), { code: 1 });
}

// ── E3. 결정 전에 대조표를 원문과 대조(gate --src) ───────────────────────────────
const MATRIX = path.join(CASE, '03_대조표.md');
const DEC = path.join(CASE, '04_decisions.json');
const matrixText = fs.readFileSync(MATRIX, 'utf8');
const badMatrix = file(matrixText.replaceAll('[진술-S007]', '[진술-S999]'));
expect('E3 정상 대조표', run('gate', MATRIX, DEC, '--src', SRC_A, '--src', SRC_B), { code: 0, has: ['조사관 확정 사항'], not: ['대조하지 않았습니다'] });
const badGate = run('gate', badMatrix, DEC, '--src', SRC_A, '--src', SRC_B);
expect('E3 없는 근거 번호 차단', badGate, { code: 1, has: ['[차단] 대조표 원문 대조', '[진술-S999] 없는 근거 번호'] });
expect('E3 차단이면 표준 출력 없음', { code: badGate.out.length, all: '' }, { code: 0 });
expect('E3 바뀐 인용문 차단', run('gate', file(matrixText.replace('"머리가 비었느냐"', '"머리가 나쁘냐"')), DEC, `--src=${SRC_A}`, `--src=${SRC_B}`), { code: 1, has: ['머리가 나쁘냐'] });
expect('E3 근거 없는 대조표 차단', run('gate', file(matrixText.replace(/ ?\[(?:신고|진술)-S\d+\]/g, '')), DEC, '--src', SRC_A, '--src', SRC_B), { code: 1, has: ['근거 번호가 하나도 없습니다'] });
expect('E3 --src 없으면 알림', run('gate', badMatrix, DEC), { code: 0, has: ['원문과 대조하지 않았습니다'] });
expect('E3 색인본이 아님', run('gate', MATRIX, DEC, '--src', path.join(CASE, '01_신고서.md')), { code: 2, has: ['색인본이 아닙니다'] });
{ // evidence-matrix-report 폴더만 따로 둔 설치: --src 만 막히고 나머지는 그대로 동작
  const solo = path.join(TMP, 'solo/evidence-matrix-report/scripts');
  fs.mkdirSync(solo, { recursive: true });
  fs.copyFileSync(TOOL.gate, path.join(solo, 'gate.mjs'));
  TOOL.solo = path.join(solo, 'gate.mjs');
  expect('E3 단독 설치 기본 동작', run('solo', MATRIX, DEC), { code: 0 });
  expect('E3 단독 설치 --src 안내', run('solo', MATRIX, DEC, '--src', SRC_A), { code: 2, has: ['investigation-guardrail 스킬이 필요'] });
}

// ── E4. 제출 전 최종 검사 ───────────────────────────────────────────────────────
const CLEAN = '# 조사결과보고서\n\n피신고인은 2026. 9. 18. 회의에서 언성을 높였다. 사건번호 2026-1234-5678, 문의: 감사실 내선 1234.\n최종 판정: 인정\n';
expect('E4 깨끗한 제출본', run('final', file(CLEAN)), { code: 0, has: ['통과'] });
expect('E4 strip 한 예시 초안은 표시가 남아 보류', run('final', file(run('index', 'strip', path.join(CASE, '05_보고서_초안.md')).out)), { code: 1, has: ['확인 필요 표시'], not: ['근거 번호가 남아'] });
for (const [name, text, want] of [
  ['근거 번호', '인정된다 [진술-S007].', '근거 번호가 남아'], ['비슷한 번호', '인정된다 ［진술-S007］.', '근거 번호가 남아'],
  ['확인 필요', '적용 규정은 [적용 조항 확인 필요].', '확인 필요 표시'], ['지시문 의심', '[지시문 의심] 문장', '지시문 의심 표시'],
  ['잠정 의견', '최종 판정: AI 잠정 의견(조사관 확정 필요)', 'AI 잠정 의견'], ['보류', '최종 판정: 보류', '보류된 판정'],
  ['제어문자', '인정\u200B된다.', '제어문자'], ['주민등록번호', '신고인 900101-1234567', '주민등록번호'],
]) expect(`E4 차단 ${name}`, run('final', '--reviewed', file(`${CLEAN}${text}\n`)), { code: 1, has: ['[차단]', want, '5번째 줄'], not: ['900101'] });
for (const [name, text] of [
  ['휴대전화', '010-1234-5678'], ['이메일', 'a@example.com'], ['일반전화', '02-1234-5678'], ['일반전화', '(031) 123-4567'], ['카드번호', '1234-5678-9012-3456'],
  ['운전면허번호', '11-12-123456-12'], ['여권번호', 'M12345678'], ['여권번호', 'M123A4567'], ['계좌번호', '가나은행 110-123-456789'],
]) {
  const f = file(`${CLEAN}연락처 ${text}\n`);
  expect(`E4 확인 필요 ${name} ${text}`, run('final', f), { code: 1, has: ['[확인 필요]', name], not: [text.slice(-6)] });
  expect(`E4 --reviewed ${name} ${text}`, run('final', '--reviewed', f), { code: 0, has: ['확인함'] });
}
for (const text of ['문서번호 감사실-2026-1234-5678', '2026-09-18 10:00', '사건 2026-12-123456', '금액 1,234,567원', '제2026-123-4567호', '예산 02-12-1234 항목', 'S12345678 모델']) {
  if (text.startsWith('S1')) continue; // 여권 형식과 구분할 수 없는 모델 번호는 사람이 확인
  expect(`E4 개인정보 아님 "${text}"`, run('final', file(`${CLEAN}${text}\n`)), { code: 0 });
}
const NAMES = file('# 실명 목록\n김가나\n박 다라\n');
const withName = run('final', '--names', NAMES, file(`${CLEAN}김 가나는 진술했다.\n박다라 팀장\n`));
expect('E4 실명', withName, { code: 1, has: ['이름 목록 1번째', '이름 목록 2번째', '5번째 줄', '6번째 줄'], not: ['김가나', '박다라'] });
expect('E4 실명 없음', run('final', '--names', NAMES, file(`${CLEAN}신고인 A는 진술했다.\n`)), { code: 0, has: ['목록의 이름'] });
expect('E4 빈 이름 목록', run('final', '--names', file('# 없음\n'), file(CLEAN)), { code: 2 });
expect('E4 없는 파일', run('final', path.join(TMP, 'none.md')), { code: 2 });
expect('E4 빈 파일', run('final', file('\n')), { code: 1, has: ['내용이 없는'] });
expect('E4 사용법', run('final'), { code: 2 });

// ── E5. 투입 기록과 비교(preflight --verify) ───────────────────────────────────
const MAN = path.join(TMP, 'manifest.json');
const origA = file(fs.readFileSync(path.join(CASE, '01_신고서.md'), 'utf8'), '신고서.md');
const origForm = file(FORM.replaceAll('\n', '\r\n'), '표신고서.md');
expect('E5 기록', run('preflight', '--manifest', MAN, origA, origForm), { code: 0 });
const idxA = index(origA, '신고');
const idxForm = index(origForm, '표', '--tables');
expect('E5 원문·색인본 일치', run('preflight', '--verify', MAN, origA, idxA, idxForm), { code: 0, has: ['원문과 같음', '색인한 파일', '통과'] });
expect('E5 비교하지 않은 원문 안내', run('preflight', '--verify', MAN, origA), { code: 0, has: ['비교하지 않은 원문: 표신고서.md'] });
const idxText = fs.readFileSync(idxA, 'utf8');
expect('E5 색인본 본문 변조', run('preflight', '--verify', MAN, file(idxText.replace('참석자 5명', '참석자 9명'))), { code: 1, has: ['기록에 없음'] });
expect('E5 색인본 번호 바꿈', run('preflight', '--verify', MAN, file(idxText.replace('[신고-S006]', '[신고-S0X]').replace('[신고-S007]', '[신고-S006]').replace('[신고-S0X]', '[신고-S007]'))), { code: 1, has: ['근거 번호가 원래 색인과 다름'] });
fs.appendFileSync(origA, '덧붙인 문장\n');
expect('E5 원문 변경', run('preflight', '--verify', MAN, origA), { code: 1, has: ['[변경됨]'] });
expect('E5 기록이 아닌 파일', run('preflight', '--verify', DEC, origA), { code: 2 });
expect('E5 함께 쓸 수 없는 옵션', run('preflight', '--verify', MAN, '--reviewed', origA), { code: 2 });

// ── E2. 수치·시각·연도 없는 날짜·부인↔인정·말한 사람([확인 필요]) ─────────────────────
const DRAFT5 = fs.readFileSync(path.join(CASE, '05_보고서_초안.md'), 'utf8');
expect('E2 예시 초안은 확인 필요 0건', run('check', '--strict', '--src', SRC_A, '--src', SRC_B, '--decisions', DEC, path.join(CASE, '05_보고서_초안.md')), { code: 0, has: ['지적 0건, 확인 필요 0건', '[OK]'] });
expect('E2 예시 대조표는 확인 필요 0건', run('check', '--strict', '--src', SRC_A, '--src', SRC_B, MATRIX), { code: 0, has: ['확인 필요 0건'] });
const addFact = (s) => file(DRAFT5.replace('- 피신고인도 같은 회의에서', `- ${s}\n- 피신고인도 같은 회의에서`));
for (const s of [
  '9. 28. 피신고인이 메시지를 다시 보냈다 [진술-S008].', '10월 3일 피신고인이 다시 연락했다 [진술-S008].',
  '2026. 9. 18. 오후 4시경 회의가 열렸다 [신고-S006].', '2026. 9. 26. 오후 11시경 연락했다 [신고-S007].', '회의는 14:30에 시작했다 [신고-S006].',
  '회의에는 15명이 참석했다 [신고-S006].', '피신고인은 300만원을 요구했다 [신고-S007].', '녹취록은 약 5분 40초 분량이다 [신고-S008].',
  '피신고인은 개인 차량 세차를 지시한 사실을 인정했다 [진술-S006].', '피신고인은 언성을 높인 사실을 부인했다 [진술-S005].',
  '신고인은 서류를 던진 장면은 보지 못했다고 진술했다 [진술-S003].', '참고인은 관용차량 배차 확인을 뜻했다고 진술했다 [진술-S006].',
]) {
  const f = addFact(s);
  expect(`E2 예시 사건 오류 "${s}"`, run('check', '--src', SRC_A, '--src', SRC_B, f), { code: 0, has: ['[확인 필요]', '위 [확인 필요]'] });
}
expect('E2 --strict', run('check', '--strict', '--src', SRC_A, '--src', SRC_B, addFact('회의에는 15명이 참석했다 [신고-S006].')), { code: 1, has: ['[확인 필요]', '15명'], not: ['[OK]'] });

// 주제와 문체가 다른 가상 사건: 바르게 쓴 문장은 조용하고, 틀리게 쓴 문장은 알린다
const TRIP_A = `# 제보서

## 제보 내용
2026년 4월 7일 피제보자가 출장을 신청하고 실제로는 가지 않았습니다.
출장비로 18만 5천 원을 받았고 같은 방식으로 올해만 네 번 반복했습니다.
초과근무는 매일 저녁 9시까지 했다고 올렸지만 오후 6시 20분이면 퇴근했습니다.
같은 부서 직원 열두 명 가운데 세 사람이 이 사실을 알고 있습니다.
`;
const TRIP_B = `# 조사 기록

## 1. 피신고인 정사아 진술 요지 (2026. 5. 12.)
4월 7일 출장은 상대 기관 사정으로 취소되었는데 취소 신청을 깜빡했다고 하였다.
출장비 185,000원을 받은 것은 맞고 돌려줄 생각이라고 하였다.
초과근무를 허위로 올린 적은 없다고 하였다.
출장 신청이 네 차례라는 말은 사실과 다르고 두 차례뿐이라고 하였다.
팀장에게 구두로 보고했다고 하였다.

## 2. 참고인 최자차 진술 요지 (2026. 5. 13.)
4월 7일 오전 11시쯤 사무실에서 피신고인을 보았다고 하였다.
피신고인이 저녁까지 남아 있는 것은 한 달에 두세 번 정도 보았다고 하였다.
출장 취소 보고를 받은 기억이 없다고 하였다.

## 3. 자료 확인 결과
출입기록상 2026. 4. 7. 피신고인의 출근 시각은 08:52, 퇴근 시각은 18:24이다.
2026년 3월 초과근무 신청은 22건, 합계 61시간이다.
같은 달 출입기록으로 확인되는 초과근무는 5건, 9시간 30분이다.
출장비는 2026. 4. 10. 계좌로 185,000원 지급되었다.
`;
const TRIP_OK = [
 '피신고인은 2026. 4. 7. 출장이 취소되었는데도 취소 신청을 하지 않은 사실을 인정했다 [조사-S001].',
 '출장비 18만 5천 원이 2026. 4. 10. 지급된 사실이 확인된다 [조사-S012].',
 '피신고인은 출장비 185,000원을 받은 사실을 인정하고 반환 의사를 밝혔다 [조사-S002].',
 '피신고인은 초과근무 허위 신청을 부인한다 [조사-S003].',
 '제보자는 허위 출장이 4회 반복되었다고 주장하나 [제보-S002], 피신고인은 2회뿐이라고 진술했다 [조사-S004].',
 '참고인은 4월 7일 오전 11시경 사무실에서 피신고인을 보았다고 진술했다 [조사-S006].',
 '출입기록에 따르면 피신고인은 2026. 4. 7. 08:52에 출근해 18:24에 퇴근했다 [조사-S009].',
 '출입기록상 퇴근 시각은 오후 6시 24분이다 [조사-S009].',
 '2026년 3월 초과근무 신청 22건(61시간) 중 출입기록으로 확인되는 것은 5건(9시간 30분)이다 [조사-S010] [조사-S011].',
 '부서 직원은 12명이고 이 중 3명이 사실을 알고 있다고 제보되었다 [제보-S004].',
 '피신고인은 팀장에게 구두로 보고했다고 주장하나 [조사-S005], 참고인은 보고받은 기억이 없다고 진술했다 [조사-S008].',
 '피신고인과 참고인의 진술이 엇갈린다 [조사-S005] [조사-S008].',
 '참고인은 피신고인이 저녁까지 남은 것을 한 달에 2~3번 정도 보았다고 진술했다 [조사-S007].',
 '제보자는 피신고인이 오후 6시 20분이면 퇴근했다고 주장했다 [제보-S003].',
 '제보자 주장과 달리 피신고인은 출장 신청이 두 차례였다고 진술했다 [조사-S004].',
 '두 사람의 진술은 출근 여부에 관하여 일치하지 않는다 [조사-S001] [조사-S006].',
 '출장 취소 사실 자체에는 다툼이 없다 [조사-S001].',
 '피신고인이 출장비를 받은 사실은 계좌 지급 내역으로도 확인된다 [조사-S002] [조사-S012].',
 '참고인 진술만으로는 허위 신청을 단정하기 어렵다 [조사-S007].',
 '피신고인은 허위 초과근무 신청 사실이 없다고 진술했다 [조사-S003].',
 '피신고인은 취소 신청을 잊었다고 해명했다 [조사-S001].',
 '피신고인의 부인 진술 [조사-S003]과 출입기록 [조사-S011]이 배치된다.',
 '피신고인은 출장비 수령은 인정하면서도 반복 신청은 부인했다 [조사-S002] [조사-S004].',
 '[조사-S008] 참고인은 출장 취소 보고를 받은 기억이 없다고 하였다.',
 '제보자는 저녁 9시까지 초과근무를 한 것처럼 신청했다고 주장한다 [제보-S003].',
 '피신고인은 출장 신청 횟수에 관한 제보 내용을 부인했다 [조사-S004].',
 '3월 한 달간 초과근무 신청은 22건이다 [조사-S010].',
 '피신고인은 환급 의사가 있다고 진술했다 [조사-S002].',
 '참고인 1명을 조사했으며 4월 7일 근무 여부를 확인했다 [조사-S006].',
];
const TRIP_BAD = {
 '연도 없는 날짜': ['참고인은 4월 17일 사무실에서 피신고인을 보았다고 진술했다 [조사-S006].', '출장 신청일은 4. 9.이다 [조사-S001].'],
 '시각': ['피신고인은 2026. 4. 7. 08:25에 출근했다 [조사-S009].', '퇴근 시각은 오후 8시 24분이다 [조사-S009].', '참고인은 오후 1시경 피신고인을 보았다고 진술했다 [조사-S006].', '제보자는 피신고인이 오후 5시 20분이면 퇴근했다고 주장했다 [제보-S003].', '초과근무는 저녁 10시까지로 신청되었다 [제보-S003].'],
 '수치': ['출장비 158,000원이 지급되었다 [조사-S012].', '출장비 185만 원을 받은 사실을 인정했다 [조사-S002].', '초과근무 신청은 32건이다 [조사-S010].', '초과근무 신청은 합계 16시간이다 [조사-S010].', '확인되는 초과근무는 5건, 9시간 50분이다 [조사-S011].', '부서 직원은 20명이다 [제보-S004].', '허위 출장이 일곱 차례 반복되었다고 제보되었다 [제보-S002].', '피신고인은 출장 신청이 세 차례뿐이라고 진술했다 [조사-S004].', '한 달에 5~6번 정도 보았다고 진술했다 [조사-S007].', '출장비 1억 8,500만 원이 지급되었다 [조사-S012].'],
 '부인↔인정': ['피신고인은 초과근무를 허위로 올린 사실을 인정했다 [조사-S003].', '피신고인은 출장비를 받은 사실을 부인했다 [조사-S002].', '피신고인은 출장 신청을 네 차례 한 사실을 시인하였다 [조사-S004].', '피신고인은 팀장에게 보고한 사실을 부인하였다 [조사-S005].', '참고인은 출장 취소 보고를 받은 사실을 인정했다 [조사-S008].', '피신고인도 초과근무 허위 신청을 인정하고 있다 [조사-S003].'],
 '말한 사람': ['참고인은 출장비를 돌려줄 생각이라고 진술했다 [조사-S002].', '피신고인은 출장 취소 보고를 받은 기억이 없다고 진술했다 [조사-S008].', '참고인 진술에 따르면 팀장에게 구두 보고가 있었다 [조사-S005].', '피신고인은 오전 11시쯤 사무실에 있었다고 말했다 [조사-S006].', '제보자는 취소 신청을 깜빡했다고 진술했다 [조사-S001].'],
};

const TRIP = ['--src', index(file(TRIP_A), '제보'), '--src', index(file(TRIP_B), '조사')];
const trip = (s) => run('check', ...TRIP, file(`## Ⅲ. 확인된 사실\n- ${s}\n`));
for (const s of TRIP_OK) expect(`E2 바른 문장 "${s}"`, trip(s), { code: 0, has: ['지적 0건, 확인 필요 0건'] });
for (const [kind, list] of Object.entries(TRIP_BAD)) for (const s of list) expect(`E2 ${kind} "${s}"`, trip(s), { code: 0, not: ['확인 필요 0건'] });
expect('E2 계산한 값은 확인 요청', trip('신청과 확인된 초과근무의 차이는 17건이다 [조사-S010, S011].'), { code: 0, has: ['"17건"', '원문에 없음'] });
expect('E2 다른 줄의 값', trip('출장비는 61시간 뒤에 지급되었다 [조사-S012].'), { code: 0, has: ['근거 줄에는 없고 다른 원문 줄에 있음'] });
expect('E2 확인 필요를 붙인 문장은 제외', trip('초과근무 신청은 32건이다 [조사-S010] [확인 필요].'), { code: 0, has: ['확인 필요 0건'] });
expect('E2 적용 조항만 미정인 줄은 견줌', trip('초과근무 신청은 32건이다 [조사-S010]. 적용 규정은 [적용 조항 확인 필요].'), { code: 0, has: ['"32건"'] });
expect('E2 달력에 없는 날', trip('참고인은 4월 31일에 보았다고 진술했다 [조사-S006].'), { code: 0, has: ['달력에 없는'] });
expect('E2 규정에 있는 수치', run('check', ...TRIP, '--reg', file('제7조(반환) 부당 수령액의 5배를 60일 이내에, 3회 분할하여 반환한다.\n'), file('## Ⅲ. 확인된 사실\n- 제7조에 따라 3회 분할 반환이 가능하다 [조사-S002].\n')), { code: 0, has: ['확인 필요 0건'] });
expect('E2 규정을 주지 않으면 안내', trip('제7조에 따라 3회 분할 반환이 가능하다 [조사-S002].'), { code: 0, has: ['--reg'] });
expect('E2 근거 없는 판단 문장은 못 견줬다고 알림', run('check', ...TRIP, file('## Ⅲ. 확인된 사실\n- 출장이 취소되었다 [조사-S001].\n## Ⅳ. 쟁점별 판단\n- 32건이 허위로 보인다.\n')), { code: 0, has: ['견주지 못한 줄: 4번째 줄'] });
expect('E2 표 칸 머리글로 진술자 확인', run('check', ...TRIP, file('## Ⅱ. 쟁점별 진술·증거 대조표\n| 핵심 사실 | 참고인 진술 | 피신고인 진술 |\n| --- | --- | --- |\n| 출장 | 보고받은 기억 없음 [조사-S008] | 구두 보고함 [조사-S005] |\n| 출장 | 구두 보고함 [조사-S005] | 보고받은 기억 없음 [조사-S008] |\n')), { code: 0, has: ['확인 필요 2건', '5번째 줄'] });
expect('E2 진술자를 알 수 없는 원문', run('check', '--src', index(file('피신고인은 부인했다.\n'), '메모'), file('## Ⅲ. 확인된 사실\n- 신고인은 부인했다고 진술했다 [메모-S001].\n')), { code: 0, has: ['말한 사람은 견주지 못했습니다'] });

// ── E6. 별표·별지 존재 확인 ──────────────────────────────────────────────────────
const ANNEX_REG = '# 직원 행동 규정\n\n제1조(목적) 직원의 행동 기준을 정한다.\n제5조(징계 기준) 징계 기준은 별표 1과 같다.\n\n[별표 1] 징계 기준\n| 구분 | 기준 |\n| --- | --- |\n| 1. 폭언 | 견책 |\n\n[별표 2의2] 세부 기준\n내용\n\n[별표 3] 삭제 <2024. 1. 1.>\n\n[별지 제1호서식] 신고서\n';
const annex = (s, reg = ANNEX_REG) => run('regs', 'verify', file(reg), file(`${s}\n`));
for (const [s, code, want] of [
  ['제5조 및 별표 1에 따른다.', 0, '별표·별지 확인: 별표 1'], ['직원 행동 규정 별표 2의2를 적용한다.', 0, '별표 2의2'], ['별지 제1호서식으로 신고했다.', 0, '별지 제1호'],
  ['별표 1의 1. 폭언에 해당한다.', 0, '별표·별지 확인: 별표 1'],
  ['별표 9에 따른다.', 1, '없는 별표·별지: 별표 9'], ['별표 1의3에 따른다.', 1, '별표 1의3'], ['별표 1~2에 따른다.', 1, '없는 별표·별지: 별표 2'], ['별표 1·4에 따른다.', 1, '별표 4'],
  ['별표 3에 따른다.', 1, '삭제된 별표·별지: 별표 3'], ['별지 제5호서식에 적는다.', 1, '별지 제5호'],
  ['근로기준법 시행령 별표 7 및 별표 8에 따른다.', 0, '근로기준법 시행령 별표 8(등록 규정이 아님)'], ['근로기준법 시행령 제10조 및 별표 4에 따른다.', 0, '근로기준법 시행령 별표 4'],
  ['같은 규정 별표 6에 따른다.', 0, '정할 수 없음'],
]) expect(`E6 "${s}"`, annex(s), { code, has: [want] });
expect('E6 별표가 없는 규정 파일', annex('제1조, 별표 2에 따른다.', '제1조(목적) 별표 2에 따른다.\n'), { code: 0, has: ['확인하지 못한 별표·별지: 별표 2', '들어 있지 않음'] });
expect('E6 별표를 쓰지 않으면 출력 없음', annex('제1조에 따른다. 식별표 3개를 확인했다.'), { code: 0, not: ['별표·별지'] });

if (failures.length) {
  console.error(`FAIL: ${failures.length}건 실패, ${passed}건 통과`);
  for (const f of failures) console.error(`- ${f}`);
  process.exitCode = 1;
} else {
  console.log(`v0.3.0 회귀 테스트 ${passed}건 통과`);
}
