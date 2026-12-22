#!/usr/bin/env node
// 제출 전 최종 검사 CLI (외부 패키지 없음, Node 18+): 근거 번호를 지운 제출본에 내부 작업 흔적이나 개인정보가 남지 않았는지 본다
// 사용법: node final_check.mjs [--reviewed] [--names 이름목록.txt] <제출본.md> [제출본2.md ...]
// 점검: 남은 근거 번호 · 남은 작업 표시([확인 필요]·보류·AI 잠정 의견 등) · 보이지 않는 제어문자 · 주민등록번호
//       · 연락처·계좌 등 개인정보 패턴 · --names 로 준 실명(값은 화면에 내지 않고 줄 번호만 알림)
// 결과: [차단] 반드시 해결 · [확인 필요] 사람이 읽은 뒤 --reviewed 로 넘김 · [참고] 안내(종료 코드에 영향 없음)
// 종료 코드: 0 통과 · 1 [차단] 또는 확인 전 [확인 필요] 있음 · 2 사용법·파일·인코딩 오류
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZERO_WIDTH_RE, findIdMarkers, findLookalikeMarkers, normalizeHorizSpace, normalizeText, stripZeroWidth } from './index_sentences.mjs';
import { PII_PATTERNS } from './preflight.mjs';

const USAGE = [
  '사용법: node final_check.mjs [--reviewed] [--names 이름목록.txt] <제출본.md> [제출본2.md ...]',
  '  --reviewed  [확인 필요] 줄을 사람이 읽고 제출해도 된다고 확인했을 때만 붙인다([차단]은 넘기지 못함)',
  '  --names     남아 있으면 안 되는 실명 목록(한 줄에 한 이름, # 으로 시작하는 줄은 무시). 외부 제출용 익명본을 확인할 때 쓴다',
].join('\n');

// 초안에만 있어야 하는 작업 표시. 제출본에 남으면 검토가 끝나지 않은 문서다
const WORK_MARKS = [
  ['확인 필요 표시', /\[(?:보강[ \t]*|적용[ \t]*조항[ \t]*)?확인[ \t]*필요/],
  ['지시문 의심 표시', /\[지시문[ \t]*의심/],
  ['AI 잠정 의견', /AI[ \t]*잠정[ \t]*의견|쟁점[ \t]*결론에[ \t]*따른[ \t]*잠정안/],
  ['보류된 판정·조치', /(?:최종[ \t]*판정|조치[ \t]*방향)[ \t]*[:：][ \t]*보류/],
  ['예시 자리표시', /\[예[ \t]*:/],
];
// 제출본에 남아 있으면 바로 막는 개인정보. 나머지는 사람이 필요한 기재인지 판단한다
const BLOCK_PII = new Set(['주민등록번호']);

function readUtf8(file) {
  const buf = fs.readFileSync(file);
  try {
    return normalizeText(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    const err = new Error(`"${file}" 이(가) UTF-8 인코딩이 아닙니다. UTF-8로 다시 저장해 주세요.`);
    err.code = 'KRINV_NOT_UTF8';
    throw err;
  }
}

function formatLines(nums) {
  const uniq = [...new Set(nums)].sort((a, b) => a - b);
  return uniq.length > 10 ? `${uniq.slice(0, 10).join(', ')}번째 줄 외 ${uniq.length - 10}줄` : `${uniq.join(', ')}번째 줄`;
}

// 이름 목록 → 글자 사이 띄어쓰기를 허용하는 정규식. 「김 가나」처럼 띄어 써도 찾는다
export function parseNames(text) {
  return normalizeText(text).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}
function namePattern(name) {
  const chars = [...name.replace(/\s+/g, '')].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(chars.join('[ \\t]?'));
}

export function finalCheck(text, names = []) {
  const block = [];
  const review = [];
  const lines = normalizeText(text).split('\n');
  const clean = lines.map((l) => normalizeHorizSpace(stripZeroWidth(l)));
  const at = (test) => clean.flatMap((l, i) => (test(l) ? [i + 1] : []));

  const ids = [...findIdMarkers(text).map((m) => m.line), ...at((l) => findLookalikeMarkers(l).length > 0)];
  if (ids.length) block.push(`근거 번호가 남아 있음(${formatLines(ids)}). index_sentences.mjs strip 으로 지우세요.`);
  for (const [label, re] of WORK_MARKS) {
    const hit = at((l) => re.test(l));
    if (hit.length) block.push(`작업 표시가 남아 있음: ${label}(${formatLines(hit)}). 확인을 마치고 문장을 고친 뒤 지우세요.`);
  }
  const hidden = lines.flatMap((l, i) => { ZERO_WIDTH_RE.lastIndex = 0; return ZERO_WIDTH_RE.test(l) ? [i + 1] : []; });
  if (hidden.length) block.push(`보이지 않는 제어문자가 있음(${formatLines(hidden)}).`);
  for (const [label, re] of PII_PATTERNS) {
    const hit = at((l) => { re.lastIndex = 0; return re.test(l); });
    if (hit.length) (BLOCK_PII.has(label) ? block : review).push(`${label} 형식이 있음(${formatLines(hit)}). 가리거나 지우세요.`);
  }
  names.forEach((name, i) => {
    const re = namePattern(name);
    const hit = at((l) => re.test(l));
    if (hit.length) block.push(`이름 목록 ${i + 1}번째 이름이 남아 있음(${formatLines(hit)}).`);
  });
  const fence = at((l) => /^[ ]{0,3}(?:`{3,}|~{3,})/.test(l));
  if (fence.length) review.push(`코드 블록 표시가 있음(${formatLines(fence)}). strip 은 코드 블록 안의 근거 번호를 지우지 않습니다.`);
  const notes = [];
  const issueIds = at((l) => /\[I\d+\]/.test(l));
  if (issueIds.length) notes.push(`쟁점 번호([I1] 등)가 있음(${formatLines(issueIds)}). 기관 서식에 맞지 않으면 지우세요.`);
  if (!lines.some((l) => l.trim())) block.push('내용이 없는 파일입니다.');
  return { block, review, notes };
}

function parseArgs(argv) {
  const opts = { reviewed: false, names: '', files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--reviewed') opts.reviewed = true;
    else if (arg === '--names' || arg.startsWith('--names=')) {
      const v = arg === '--names' ? argv[++i] : arg.slice('--names='.length);
      if (!v || v.startsWith('--')) return { error: true };
      opts.names = v;
    } else if (arg.startsWith('-')) return { error: true };
    else opts.files.push(arg);
  }
  return !opts.help && !opts.files.length ? { error: true } : opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return 0; }
  if (opts.error) { console.error(USAGE); return 2; }
  let names = [];
  const docs = [];
  try {
    if (opts.names) {
      names = parseNames(readUtf8(opts.names));
      if (!names.length || names.some((n) => n.replace(/\s+/g, '').length < 2)) {
        console.error(`오류: "${opts.names}" 에는 두 글자 이상의 이름을 한 줄에 하나씩 적으세요.`);
        return 2;
      }
    }
    for (const file of opts.files) docs.push([file, readUtf8(file)]);
  } catch (err) {
    console.error(err.code === 'KRINV_NOT_UTF8' ? `오류: ${err.message}` : `파일을 읽지 못했습니다: ${err.path || ''} (${err.code || err.message})`);
    return 2;
  }
  let blocked = 0;
  let pending = 0;
  for (const [file, text] of docs) {
    const { block, review, notes } = finalCheck(text, names);
    blocked += block.length;
    pending += opts.reviewed ? 0 : review.length;
    for (const msg of block) console.log(`[차단] ${file}: ${msg}`);
    for (const msg of review) console.log(`[${opts.reviewed ? '확인함' : '확인 필요'}] ${file}: ${msg}`);
    for (const msg of notes) console.log(`[참고] ${file}: ${msg}`);
  }
  console.log(`[참고] ${names.length ? `이름은 목록에 적은 ${names.length}개만 찾았습니다. 주소` : '이름·주소'}·직위·정황으로 사람을 알아볼 수 있는 표현은 찾지 못합니다. 사람이 읽고 확인하세요.`);
  if (blocked || pending) {
    console.log(`결과: 제출 보류. [차단] ${blocked}건${pending ? `, [확인 필요] ${pending}건(사람이 읽은 뒤 --reviewed)` : ''}을 해결하고 다시 실행하세요.`);
    return 1;
  }
  console.log(`결과: 통과. 제출본 ${docs.length}건에서 근거 번호·작업 표시${names.length ? '·목록의 이름' : ''}이 남아 있지 않습니다.`);
  return 0;
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectRun()) process.exitCode = main();
