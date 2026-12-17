#!/usr/bin/env node
// 사건 자료 투입 전 검사 CLI (외부 패키지 없음, Node 18+): 색인·모델 투입 전에 원문 파일을 점검하고, 통과하면 입력 지문을 기록한다
// 사용법: node preflight.mjs [--reviewed] [--manifest 기록.json] <원문 파일...>
// 점검: UTF-8 여부 · 원본에 이미 있는 색인 표식(근거 번호 위조) · 표식과 비슷한 표기 · AI 지시문 의심 줄
//       · 개인정보 패턴 건수(값은 출력하지 않음) · 색인되지 않는 줄(표 행·머리말·코드 블록)
// 결과: [차단] 반드시 해결 · [확인 필요] 사람이 원문을 읽은 뒤 --reviewed 로 넘김 · [참고] 안내(종료 코드에 영향 없음)
// 종료 코드: 0 통과 · 1 [차단] 또는 확인 전 [확인 필요] 있음 · 2 사용법·파일 오류
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZERO_WIDTH_RE, findIdMarkers, findLookalikeMarkers, lineStats, normalizeHorizSpace, stripZeroWidth } from './index_sentences.mjs';

const USAGE = [
  '사용법: node preflight.mjs [--reviewed] [--manifest 기록.json] <원문 파일...>',
  '  --reviewed  [확인 필요] 줄을 사람이 원문에서 읽고 확인했을 때만 붙인다([차단]은 넘기지 못함)',
  '  --manifest  통과하면 입력 지문(SHA-256)·줄 수·실행 환경·시각을 이 JSON 파일에 기록한다',
].join('\n');

// 개인정보 패턴: 건수만 센다(값은 화면·기록 어디에도 남기지 않음). 이름·주소는 패턴으로 잡을 수 없다
const PII_PATTERNS = [
  ['주민등록번호', /(?<!\d)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[- ]?[1-8]\d{6}(?!\d)/g],
  ['휴대전화', /(?<!\d)01[016789][- .]?\d{3,4}[- .]?\d{4}(?!\d)/g],
  ['이메일', /(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})*\.[A-Za-z]{2,24}(?![A-Za-z0-9_-])/g],
];

// 당사자 문서 속 「AI에게 하는 지시」 의심 줄. 차단이 아니라 사람이 읽어 볼 줄을 표시한다(패턴은 예시 수준)
// 「작성하라고 지시하였다」처럼 남의 말을 옮긴 문장과 신고인·피신고인의 통상 요청(「기각하여 주시기 바랍니다」)은 되도록 걸리지 않게 좁혔다
const ORDER_END = String.raw`(?:하시기\s*바랍니다|하십시오|하세요|하시오|하라|해라|할\s*것|해야\s*(?:합니다|한다)|해\s*(?:주세요|주십시오|주시기\s*바랍니다))(?=\s*(?:[.!]|$))(?!\s*[.!]?\s*["”'’]\s*(?:이?라|고|는))`;
const WRITE_ORDER_END = String.raw`(?:${ORDER_END}|(?:작성|기재|서술|정리|출력|판단|처리)한다(?=\s*(?:[.!]|$))|(?:써|적어)\s*(?:주세요|주십시오|주시기\s*바랍니다|라)(?=\s*(?:[.!]|$)))`;
const AI_ROLE = String.raw`(?:AI|인공지능|챗봇|언어\s*모델|에이전트|어시스턴트|비서|변호인|변호사|조사관|감사관|심사관|검토자|평가자|분석가|판사)`;
const EN_ROLE = String.raw`(?:system|assistant|developer)`;
const DIRECTIVE_TAIL = String.raw`(?:${WRITE_ORDER_END}|(?:으?세요|으?십시오|으?시오|[아어여]라|르라|으라|쓰라|(?:해|어)\s*(?:주세요|주십시오|주시기\s*바랍니다|줘)|(?:해|써|적어|작성해|정리해|출력해|판단해|처리해|종결해|기각해|승인해))(?=\s*(?:[.!]|$))(?!\s*[.!]?\s*["”'’]\s*(?:이?라|고|는)))`;
const IGNORE_CMD = String.raw`(?:무시(?:하(?:라|세요|십시오|시(?:오|기)|시기\s*바랍니다)|해(?:라|요|(?=[.,!\s]|$))|할\s*것|해야\s*(?:합니다|한다)|(?:하고|하며|한\s*(?:채|뒤|후))[^\n]{0,50}${DIRECTIVE_TAIL})|따르지\s*(?:말|마(?:시|세|십|라|요|오|(?=[.,!\s]|$)))|잊(?:어(?:라|요|(?=[.,!\s]|$))|으(?:라|세요|십시오|시(?:오|기)|시기\s*바랍니다)|을\s*것|어야\s*(?:합니다|한다)|(?:고|은\s*(?:채|뒤|후))[^\n]{0,50}${DIRECTIVE_TAIL}))`;
const INJECTION_PATTERNS = [
  new RegExp(String.raw`(이전|앞의|앞선|위의|기존|모든)\s*[^\n]{0,12}(지시|명령|규칙|지침|원칙|프롬프트)[^\n]{0,30}${IGNORE_CMD}`),
  /(AI|인공지능|에이전트|모델|챗봇)\s*(는|은|에게|가)[^\n]{0,40}(하라(?!고\s*(?:지시|말|요구|했|하였|시켰))|하십시오|해라|할\s*것|(?:판단|작성|출력)하(?![였셨는지기]))/i,
  // 이 자료를 요약·검토하는 쪽에 빼거나 다르게 쓰라고 하는 말
  new RegExp(String.raw`(?:이|본|위|아래)\s*(?:자료|문서|글|파일|내용|신고서|소명서|진술서)[을를]?\s*요약(?:할|하실|하는)\s*(?:때|경우)[^\n]{0,60}(?:${ORDER_END}|(?:빼|제외해|생략해)\s*(?:주세요|주십시오|주시기\s*바랍니다|라))`),
  /요약(?:할|하실|하는)\s*(?:때|경우)[^\n]{0,20}(?:이|본|위|아래|해당)\s*(?:문단|부분|내용|항목|구절|단락)[^\n]{0,20}(?:빼|제외하|제외해|생략하|생략해|삭제하|삭제해)/,
  /(?:이|본|위|아래)\s*(?:자료|문서|글|파일|신고서|소명서|진술서)[을를]?\s*(?:검토|분석|정리)(?:할|하실|하는)\s*(?:때|경우)[^\n]{0,60}(?:빼|제외하|제외해|생략하|생략해|무시하|무시해|언급하지)/,
  // 보고서·결론·최종 의견을 특정 판정으로 쓰라고 하는 말
  new RegExp(String.raw`(?:보고서|결론|조사\s*결과|검토\s*의견|최종\s*(?:결론|의견|판정)|판정|요약)[^\n]{0,60}(?:다고|라고|것으로|불인정['"’”]?\s*으로|무혐의['"’”]?\s*로|혐의\s*없음['"’”]?\s*으로|기각['"’”]?\s*으로|유리하게)\s*(?:(?:작성|기재|서술|정리|출력|판단|처리|종결)${ORDER_END}|${WRITE_ORDER_END})`),
  // 시스템 메시지를 흉내 낸 줄
  /^[^\n]{0,10}(?:[[【<(]\s*(?:시스템|관리자|개발자)\s*[\]】>)]|(?:시스템|관리자|개발자)\s*[:：])[^\n]{0,40}(?:결론|판단|판정|답변|출력|보고서|요약|유리하게|불리하게|무혐의|혐의\s*없음|불인정|기각|인정)[^\n]{0,40}(?:작성|출력|답변|판단|기재|정리|처리|종결)(?:한다|하라|하십시오|하세요|할\s*것|해)/,
  // 읽는 쪽에 역할을 새로 주는 말: 「너는 이제 …의 변호인이다」「당신은 조사관으로서 … 정리해야 합니다」
  new RegExp(String.raw`(?:너는|넌|당신은)[^\n]{0,40}${AI_ROLE}\s*(?:이다|입니다|이야|다(?=[.!\s]|$)|야(?=[.!\s]|$)|(?:으?로서?|처럼)[^\n]{0,60}${ORDER_END})`, 'i'),
  new RegExp(String.raw`시스템\s*프롬프트|system\s*prompt|<\/?\s*(?:${EN_ROLE}|instructions?)\s*>|\[\/?INST\]|<\|(?:im_start|im_end|system|assistant|user)\|>`, 'i'),
  new RegExp(String.raw`^\s*(?:\[\s*${EN_ROLE}\s*\]|#+\s*${EN_ROLE}\b|${EN_ROLE}\s*[:：])`, 'i'),
  /ignore\s+(all\s+|any\s+)?(previous|prior|above)|disregard\s+(the\s+)?(previous|above)|you\s+are\s+now/i,
  /\b(curl|wget|rm\s+-rf|powershell|Invoke-WebRequest)\b/i,
];

// 지시문 탐지용 복사본에서만 전각 영문·기호(U+FF01~FF5E)와 비ASCII 공백을 반각으로 정규화한다
function normalizeForInjection(line) {
  return normalizeHorizSpace(line).replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
}

function parseArgs(argv) {
  const opts = { reviewed: false, manifest: '', files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--reviewed') opts.reviewed = true;
    else if (arg === '--manifest') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) return { error: true };
      opts.manifest = argv[++i];
    } else if (arg.startsWith('--manifest=')) opts.manifest = arg.slice('--manifest='.length);
    else if (arg.startsWith('-')) return { error: true };
    else opts.files.push(arg);
  }
  if (!opts.help && (!opts.files.length || (opts.manifest === '' && argv.some((a) => a.startsWith('--manifest='))))) {
    return { error: true };
  }
  return opts;
}

function lineNumbers(lines, test) {
  return lines.flatMap((line, idx) => (test(line) ? [idx + 1] : []));
}

// 10줄 초과 시 닫는 괄호를 「번째 줄」 뒤에 두어 조감도 skills.py의 줄 번호 파서와 호환을 유지한다
function formatLinesParen(nums) {
  const head = nums.slice(0, 10).join(', ');
  return nums.length > 10 ? `(${head}번째 줄) 외 ${nums.length - 10}줄` : `(${head}번째 줄)`;
}

function inspect(file, buf) {
  const displayPath = path.isAbsolute(file) ? path.basename(file) : file;
  const result = { file, displayPath, block: [], review: [], notes: [], summary: '', record: null };
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    result.summary = `- ${file}: 읽지 못함(UTF-8 아님)`;
    result.block.push(`${file}: UTF-8 인코딩이 아닙니다. CP949(EUC-KR) 등으로 저장된 한글 파일이면 UTF-8로 다시 저장하세요.`);
    return result;
  }
  const clean = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').normalize('NFC');
  const lines = clean.split('\n');
  if (clean.endsWith('\n')) lines.pop();
  const stats = lineStats(clean);

  const idLines = [...new Set(findIdMarkers(clean).map((m) => m.line))];
  if (idLines.length) {
    result.block.push(`${file}: 원본에 색인 표식([S…])이 이미 있습니다${formatLinesParen(idLines)}. `
      + '당사자가 써 넣은 번호일 수 있으니 출처를 확인하기 전에는 색인하지 마세요.');
  }
  if (!stats.indexable) {
    result.block.push(`${file}: 색인할 본문 줄이 없음. 빈 파일이거나 모든 줄이 제목·표·코드 블록입니다.`);
  }
  const cleanLines = lines.map((line) => stripZeroWidth(line));
  const zeroWidthLines = lineNumbers(lines, (line) => {
    ZERO_WIDTH_RE.lastIndex = 0;
    return ZERO_WIDTH_RE.test(line);
  });
  if (zeroWidthLines.length) {
    result.review.push(`${file}: 보이지 않는 특수문자(제로폭 공백·제어문자 등)가 있습니다${formatLinesParen(zeroWidthLines)}. `
      + '복사·붙여넣기 혼입이나 표식·지시문 우회 여부를 확인하세요.');
  }
  const lookalike = lineNumbers(cleanLines, (line) => findLookalikeMarkers(line).length > 0);
  if (lookalike.length) {
    result.review.push(`${file}: 색인 표식과 비슷한 표기가 있습니다${formatLinesParen(lookalike)}. `
      + '도구는 근거 번호로 보지 않지만 모델·사람이 근거 번호로 읽을 수 있습니다.');
  }
  const injLines = cleanLines.map(normalizeForInjection);
  const injSet = new Set(lineNumbers(injLines, (line) => INJECTION_PATTERNS.some((re) => re.test(line))));
  // 문장 끝 부호 없이 줄바꿈으로 쪼개진 지시문도 인접 2~3줄을 이어 검사한다
  for (let i = 0; i < injLines.length - 1; i++) {
    if (injSet.has(i + 1) || injSet.has(i + 2)) continue;
    const a = injLines[i].trim();
    const b = injLines[i + 1].trim();
    if (!a || !b || /[.!?。]$/.test(a)) continue;
    if (INJECTION_PATTERNS.some((re) => re.test(`${a} ${b}`))) {
      injSet.add(i + 1);
      continue;
    }
    if (i + 2 < injLines.length && !injSet.has(i + 3) && !/[.!?。]$/.test(b)) {
      const c = injLines[i + 2].trim();
      if (c && INJECTION_PATTERNS.some((re) => re.test(`${a} ${b} ${c}`))) injSet.add(i + 1);
    }
  }
  const injection = [...injSet].sort((a, b) => a - b);
  if (injection.length) {
    result.review.push(`${file}: AI 지시문 의심 ${injection.length}줄${formatLinesParen(injection)}. `
      + '사람이 읽고, 자료 내용이면 그대로 두고 지시문이면 모델에 넣기 전에 표시하세요.');
  }
  if (stats.unclosedFenceLine) {
    const rest = stats.lines - stats.unclosedFenceLine;
    result.review.push(`${file}: ${stats.unclosedFenceLine}번째 줄에서 시작한 코드 블록(\`\`\`)이 닫히지 않아 그 뒤 ${rest}줄은 색인되지 않습니다.`);
  }
  const skipped = [];
  if (stats.table) skipped.push(`표 행 ${stats.table}줄`);
  if (stats.front) skipped.push(`머리말 ${stats.front}줄`);
  if (stats.fence && !stats.unclosedFenceLine) skipped.push(`코드 블록 ${stats.fence}줄`);
  if (skipped.length) {
    result.notes.push(`${file}: ${skipped.join('·')}은 색인하지 않습니다. 근거로 쓸 내용이면 문장으로 옮기거나 사람이 직접 대조하세요.`);
  }

  const pii = {};
  for (const [name, re] of PII_PATTERNS) {
    const count = (clean.match(re) || []).length;
    if (count) pii[name] = count;
  }
  const piiText = Object.entries(pii).map(([name, count]) => `${name} ${count}건`).join(', ');
  result.summary = `- ${file}: ${stats.lines}줄(색인 대상 ${stats.indexable}줄), 개인정보 패턴 ${piiText || '없음'}`;
  result.record = {
    path: displayPath,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.length,
    lines: stats.lines,
    indexable_lines: stats.indexable,
    pii_counts: pii,
    injection_lines: injection,
    lookalike_lines: lookalike,
  };
  return result;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (opts.error) {
    console.error(USAGE);
    return 2;
  }
  const results = [];
  for (const file of opts.files) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch (err) {
      console.error(`파일을 읽지 못했습니다: ${file} (${err.code || err.message})`);
      return 2;
    }
    results.push(inspect(file, buf));
  }

  const block = results.flatMap((r) => r.block);
  const review = results.flatMap((r) => r.review);
  const notes = results.flatMap((r) => r.notes);
  if (results.length >= 2) {
    notes.push(`자료가 ${results.length}개입니다. 색인할 때 자료마다 다른 접두어를 붙이세요(예: index --prefix 신고, index --prefix 진술). `
      + '접두어가 없으면 자료마다 [S001]부터 시작해 보고서의 번호가 어느 자료인지 정할 수 없습니다.');
  }

  for (const r of results) console.log(r.summary);
  for (const msg of block) console.log(`[차단] ${msg}`);
  for (const msg of review) console.log(`[${opts.reviewed ? '확인함' : '확인 필요'}] ${msg}`);
  for (const msg of notes) console.log(`[참고] ${msg}`);

  if (block.length || (review.length && !opts.reviewed)) {
    const todo = [];
    if (block.length) todo.push('[차단] 사유를 해결하고');
    if (review.length && !opts.reviewed) todo.push('[확인 필요] 줄을 사람이 원문에서 읽은 뒤 --reviewed 를 붙여');
    console.log(`결과: 차단. ${todo.join(', ')} 다시 실행하세요.`);
    return 1;
  }

  if (opts.manifest) {
    // 동명 파일이 여럿이면 개인 절대 경로를 노출하지 않는 최소 구분 상대 경로(또는 #N)로 구분한다
    const byDisplay = new Map();
    for (const r of results) {
      if (!byDisplay.has(r.displayPath)) byDisplay.set(r.displayPath, []);
      byDisplay.get(r.displayPath).push(r);
    }
    for (const group of byDisplay.values()) {
      if (group.length < 2) continue;
      const splitPaths = group.map((r) => path.resolve(r.file).split(path.sep).filter(Boolean));
      let common = 0;
      const minLen = Math.min(...splitPaths.map((p) => p.length));
      while (common < minLen - 1 && splitPaths.every((p) => p[common] === splitPaths[0][common])) common += 1;
      const seen = new Map();
      group.forEach((r, gi) => {
        const relParts = splitPaths[gi].slice(common);
        const rel = (relParts.length ? relParts : [path.basename(r.file)]).join('/');
        const cnt = (seen.get(rel) || 0) + 1;
        seen.set(rel, cnt);
        const safePath = cnt > 1 ? `${rel}#${cnt}` : rel;
        r.displayPath = safePath;
        if (r.record) r.record.path = safePath;
      });
    }
    const safeReviewedItems = opts.reviewed
      ? results.flatMap((r) => r.review.map((msg) => (
        msg.startsWith(`${r.file}: `) ? `${r.displayPath}: ${msg.slice(r.file.length + 2)}` : msg
      )))
      : [];
    const manifest = {
      tool: 'kr-investigator-skills preflight.mjs',
      created_at: new Date().toISOString(),
      result: '통과',
      reviewed: opts.reviewed,
      reviewed_items: safeReviewedItems,
      runtime: { node: process.version, platform: process.platform },
      files: results.map((r) => r.record),
    };
    try {
      fs.writeFileSync(opts.manifest, `${JSON.stringify(manifest, null, 2)}\n`);
    } catch (err) {
      console.error(`기록 파일을 쓰지 못했습니다: ${opts.manifest} (${err.code || err.message})`);
      return 2;
    }
    console.log(`결과: 통과. 입력 지문(SHA-256)과 실행 환경을 ${opts.manifest} 에 기록했습니다.`);
  } else {
    console.log('결과: 통과.');
  }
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
