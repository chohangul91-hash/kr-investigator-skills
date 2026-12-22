#!/usr/bin/env node
// 2단계 체크포인트 게이트 CLI (외부 패키지 없음, Node 18+)
// 조사관 결정 파일(decisions.json)이 대조표의 모든 쟁점을 정해진 값으로 채웠을 때만 3단계 입력(조사관 확정 사항)을 낸다.
// 사용법: node gate.mjs <대조표.md> <decisions.json> [--src <색인본.md> ...] [--skill evidence-matrix-report/SKILL.md] > 3단계_입력.md
// --src 를 주면 대조표의 근거 번호·인용문·날짜를 원문과 대조해, 틀린 대조표를 보고 내린 결정이 다음 단계로 넘어가지 않게 한다
// 종료 코드: 0 통과(표준 출력에 3단계 입력) · 1 차단(표준 출력 없음, 사유는 표준 오류) · 2 사용법·파일·인코딩 오류
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 허용값: SKILL.md 2단계 체크포인트와 같아야 한다(tests/run_tests.sh 가 check_draft.mjs·SKILL.md 와 대조)
export const TREATMENTS = ['본안', '부수 사항', '제외'];
export const VERDICTS = ['AI 잠정 의견(조사관 확정 필요)', '인정', '일부 인정', '불인정', '판단유보'];
export const ACTIONS = [
  '쟁점 결론에 따른 잠정안', '중징계 요구', '경징계 요구', '징계·시정 요구', '기각(종결)', '일부 요구 · 일부 기각', '판단유보',
];
const TOP_KEYS = ['잠정안_허용', '쟁점', '전체_조치', '제도개선_권고'];
const ISSUE_KEYS = ['처리', '결론', '논거'];
const MATRIX_HEAD = ['핵심 사실(일시·행위)', '신고인·참고인 진술', '피신고인 진술', '객관적 증거 및 확인 여부'];

const ISSUE_HEAD_RE = /^[ ]{0,3}#{2,6}[ \t]*쟁점[ \t]*\d+[ \t]*[:：][ \t]*\[(I\d+)\][ \t]*(\S.*?)[ \t]*$/;
const HEADING_RE = /^[ ]{0,3}#{1,6}(?:[ \t]|(?=쟁점[ \t]*\d|신고|\[[IiＩｉ]\d+\]|\*\*))/;
const ISSUE_SUSPECT_HEAD_RE = /쟁점[ \t]*\d+|\[[IiＩｉ]\d+\]/;
const BLOCKQUOTE_PREFIX_RE = /^[ ]{0,3}(?:>[ \t]*)+/;
const HTML_ISSUE_HEAD_RE = /^[ ]{0,3}<h[1-6]\b[^>]*>[^\n]*(?:쟁점[ \t]*\d+|\[[IiＩｉ]\d+\])/i;
const PLAIN_NON_HEADING_ISSUE_RE = /^[ ]{0,3}(?:[-*+][ \t]+|\d+[.)][ \t]+)?쟁점[ \t]*\d+[ \t]*[:：]/;
const PLAIN_ID_LINE_RE = /^[ ]{0,3}(?:[-*+][ \t]+|\d+[.)][ \t]+)?\[([IiＩｉ]\d+)\]/;
const FENCE_RE = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/;
// 보이지 않는 제어문자(Unicode Cf)·한글 채움문자·변이 선택자(VS)·결합문자(CGJ) ([I\u200b2] 쟁점 숨김 우회 차단)
const ZERO_WIDTH_RE = /[\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
const UNICODE_HSPACE_RE = /[\p{Zs}]/gu;
// 줄바꿈: CRLF·CR 과 유니코드 줄 구분 문자(U+2028·U+2029·U+0085)를 모두 한 줄 끝으로 본다
const LINE_BREAK_RE = /\r\n?|[\u2028\u2029\u0085]/g;
const DISCIPLINE_ACTIONS = ['중징계 요구', '경징계 요구', '징계·시정 요구', '일부 요구 · 일부 기각'];

const USAGE = [
  '사용법: node gate.mjs <대조표.md> <decisions.json> [--src 색인본.md ...] [--skill SKILL.md] > 3단계_입력.md',
  '  대조표.md       1단계 출력(「#### 쟁점 N: [I1] 제목」 아래 4열 대조표)',
  '  decisions.json  조사관 결정(쟁점별 처리·결론·논거, 전체_조치, 제도개선_권고, 잠정안_허용)',
  '  --src           대조표가 근거로 삼은 색인본(여러 개 가능). 주면 근거 번호·인용문·날짜를 원문과 대조하고 틀리면 차단',
  '                  (investigation-guardrail 스킬 폴더가 이 스킬 폴더와 나란히 있어야 함)',
  '  --skill         evidence-matrix-report/SKILL.md 의 3단계 지시를 3단계 입력에 덧붙인다',
  '  통과하면 표준 출력에 3단계 입력을 내고, 차단되면 아무것도 내지 않는다(리디렉션한 파일은 0바이트).',
].join('\n');

class UsageError extends Error {}

function readUtf8(file, what) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (err) {
    throw new UsageError(`${what}을(를) 읽지 못했습니다: ${file} (${err.code || err.message})`);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '').replace(LINE_BREAK_RE, '\n').normalize('NFC');
  } catch {
    throw new UsageError(`"${file}" 이(가) UTF-8 인코딩이 아닙니다. CP949(EUC-KR) 등으로 저장된 파일이면 UTF-8로 다시 저장해 주세요.`);
  }
}

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const squash = (s) => s.replace(/\s+/g, '');
const MATRIX_HEAD_SQUASHED = squash(MATRIX_HEAD.join('|'));

function stripInlineMd(s) {
  let out = s;
  for (let i = 0; i < 4; i += 1) {
    const nxt = out
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1')
      .replace(/___([^_\n]+)___/g, '$1')
      .replace(/\*\*([^*\n]+)\*\*/g, '$1')
      .replace(/__([^_\n]+)__/g, '$1')
      .replace(/~~([^~\n]+)~~/g, '$1')
      .replace(/(?<!\*)\*(?![*\s])([^\s*](?:[^*\n]*[^\s*])?)\*(?!\*)/g, '$1')
      .replace(/(?<![A-Za-z0-9_])_(?![_\s])([^\s_](?:[^_\n]*[^\s_])?)_(?![A-Za-z0-9_])/g, '$1');
    if (nxt === out) break;
    out = nxt;
  }
  return out;
}

// 대조표의 쟁점 목록과 형식 오류
export function parseMatrix(text) {
  const lines = text.split('\n');
  const issues = new Map();
  const errors = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceStart = 0;
  const heads = [];
  const listIssueCands = [];
  const matrixHeadLines = [];
  const issueStarts = [];
  const checkNonHeading = (target, idx, trimmed) => {
    const plain = stripInlineMd(target);
    if (PLAIN_NON_HEADING_ISSUE_RE.test(plain) || HTML_ISSUE_HEAD_RE.test(target)) {
      errors.push(`${idx + 1}번째 줄: 쟁점 제목 형식이 다릅니다(「#### 쟁점 N: [I1] 제목」 형식으로): ${trimmed}`);
      return;
    }
    const lm = plain.match(PLAIN_ID_LINE_RE);
    if (lm) listIssueCands.push({ lineNo: idx + 1, rawId: lm[1], trimmed, idx });
  };
  lines.forEach((rawLine, idx) => {
    ZERO_WIDTH_RE.lastIndex = 0;
    if (ZERO_WIDTH_RE.test(rawLine)) {
      errors.push(`${idx + 1}번째 줄: 보이지 않는 제어문자(제로폭·양방향 문자 등)가 들어 있습니다.`);
    }
    const line = rawLine.replace(ZERO_WIDTH_RE, '').replace(UNICODE_HSPACE_RE, ' ');
    const trimmed = line.trim();
    const fm = line.match(FENCE_RE);
    if (fm) {
      const rest = fm[2].trimEnd();
      if (!inFence) {
        if (!(fm[1][0] === '`' && rest.includes('`'))) {
          inFence = true; fenceChar = fm[1][0]; fenceLen = fm[1].length; fenceStart = idx + 1;
          return;
        }
      } else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^[ \t]*$/.test(rest)) {
        inFence = false;
        return;
      } else {
        return;
      }
    }
    if (inFence) {
      const unq = line.replace(BLOCKQUOTE_PREFIX_RE, '');
      const unqTrim = unq.trim();
      const plain = stripInlineMd(unq);
      const isFencedIssue = ISSUE_HEAD_RE.test(unq)
        || (HEADING_RE.test(unq) && ISSUE_SUSPECT_HEAD_RE.test(unq))
        || /^[ ]{0,3}#{1,6}[^\n]*\[[IiＩｉ]\d+\]/.test(unq)
        || PLAIN_NON_HEADING_ISSUE_RE.test(plain)
        || HTML_ISSUE_HEAD_RE.test(unq)
        || PLAIN_ID_LINE_RE.test(plain);
      const isFencedMatrixHead = unqTrim.startsWith('|') && squash(cells(unqTrim).join('|')) === MATRIX_HEAD_SQUASHED;
      if (isFencedIssue || isFencedMatrixHead) {
        errors.push(`${idx + 1}번째 줄: 코드 블록(\`\`\`/~~~) 안에 대조표 쟁점 또는 대조표 표가 들어 있습니다. 코드 블록 표시를 빼고 본문으로 쓰세요.`);
      }
      return;
    }
    const unqTrim = line.replace(BLOCKQUOTE_PREFIX_RE, '').trim();
    if (unqTrim.startsWith('|') && squash(cells(unqTrim).join('|')) === MATRIX_HEAD_SQUASHED) {
      matrixHeadLines.push(idx);
    }
    if (!HEADING_RE.test(line)) {
      if (trimmed.startsWith('>')) {
        const unq = line.replace(BLOCKQUOTE_PREFIX_RE, '');
        if ((HEADING_RE.test(unq) && ISSUE_SUSPECT_HEAD_RE.test(unq)) || ISSUE_HEAD_RE.test(unq)) {
          errors.push(`${idx + 1}번째 줄: 쟁점 제목 형식이 다릅니다(「#### 쟁점 N: [I1] 제목」 형식으로): ${trimmed}`);
        } else if (!unq.trim().startsWith('|')) {
          checkNonHeading(unq, idx, trimmed);
        }
      } else if (!trimmed.startsWith('|') && !/^(?: {4}|\t)/.test(line)) {
        checkNonHeading(line, idx, trimmed);
      }
      return;
    }
    heads.push(idx);
    const m = line.match(ISSUE_HEAD_RE);
    if (m) {
      issueStarts.push(idx);
      if (issues.has(m[1])) issues.get(m[1]).lines.push(idx + 1);
      else issues.set(m[1], { title: m[2], lines: [idx + 1], start: idx });
    } else if (ISSUE_SUSPECT_HEAD_RE.test(line)) {
      errors.push(`${idx + 1}번째 줄: 쟁점 제목 형식이 다릅니다(「#### 쟁점 N: [I1] 제목」 형식으로): ${trimmed}`);
    }
  });
  for (const cand of listIssueCands) {
    const candId = cand.rawId.replace(/[Ｉｉ]/g, 'I').toUpperCase();
    let nxt = '';
    for (let j = cand.idx + 1; j < lines.length; j += 1) {
      const c = lines[j].replace(ZERO_WIDTH_RE, '').replace(UNICODE_HSPACE_RE, ' ').replace(BLOCKQUOTE_PREFIX_RE, '').trim();
      if (c) { nxt = c; break; }
    }
    if (!issues.has(candId) || nxt.startsWith('|')) {
      errors.push(`${cand.lineNo}번째 줄: 쟁점 제목 형식이 다릅니다(「#### 쟁점 N: [I1] 제목」 형식으로): ${cand.trimmed}`);
    }
  }
  if (inFence) {
    errors.push(`${fenceStart}번째 줄: 닫히지 않은 코드 블록(\`\`\`/~~~)이 있습니다.`);
  }
  if (!issues.size && !errors.length) {
    errors.push('대조표에서 「#### 쟁점 N: [I1] 제목」 형식의 쟁점 제목을 찾지 못했습니다.');
  }
  const ownedMatrixHeads = new Set();
  for (const start of issueStarts) {
    const end = heads.find((h) => h > start) ?? lines.length;
    const block = lines.slice(start + 1, end);
    const headAt = block.findIndex((l) => l.replace(ZERO_WIDTH_RE, '').replace(UNICODE_HSPACE_RE, ' ').trim().startsWith('|'));
    if (headAt >= 0) {
      const headLine = block[headAt].replace(ZERO_WIDTH_RE, '').replace(UNICODE_HSPACE_RE, ' ');
      if (squash(cells(headLine).join('|')) === MATRIX_HEAD_SQUASHED) ownedMatrixHeads.add(start + 1 + headAt);
    }
  }
  for (const tblIdx of matrixHeadLines) {
    if (!ownedMatrixHeads.has(tblIdx)) {
      errors.push(`${tblIdx + 1}번째 줄: 쟁점 제목(「#### 쟁점 N: [I1] 제목」) 없이 4열 대조표가 나왔습니다.`);
    }
  }
  for (const [id, issue] of issues) {
    if (issue.lines.length > 1) {
      errors.push(`[${id}] 쟁점 ID가 대조표에 두 번 이상 나옵니다(${issue.lines.join(', ')}번째 줄).`);
      continue;
    }
    const end = heads.find((h) => h > issue.start) ?? lines.length;
    const block = lines.slice(issue.start + 1, end);
    const headAt = block.findIndex((l) => l.trim().startsWith('|'));
    if (headAt < 0) {
      errors.push(`[${id}] 아래에 4열 대조표가 없음(머리글: | ${MATRIX_HEAD.join(' | ')} |).`);
      continue;
    }
    if (squash(cells(block[headAt]).join('|')) !== MATRIX_HEAD_SQUASHED) {
      errors.push(`[${id}] 대조표 머리글이 다릅니다. 「| ${MATRIX_HEAD.join(' | ')} |」 4열로 쓰세요.`);
      continue;
    }
    const sepCells = cells(block[headAt + 1] || '');
    const sepOk = sepCells.length === MATRIX_HEAD.length && sepCells.every((c) => /^:?-{3,}:?$/.test(c));
    const rows = block.slice(headAt + 2).filter((l) => l.trim().startsWith('|'));
    const validRows = rows.filter((r) => {
      const cols = cells(r);
      return cols.length >= MATRIX_HEAD.length && cols.some((c) => c.length > 0);
    });
    if (!sepOk || !validRows.length) {
      errors.push(`[${id}] 대조표에 4열 구분 줄(| :--- | … |)이나 내용이 있는 사실 행이 없습니다.`);
    }
  }
  return { issues, errors };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const quoteList = (list) => list.map((v) => `"${v}"`).join(' / ');
function hasInvisibleInValue(val) {
  if (typeof val === 'string') {
    ZERO_WIDTH_RE.lastIndex = 0;
    return ZERO_WIDTH_RE.test(val);
  }
  if (Array.isArray(val)) return val.some(hasInvisibleInValue);
  if (isObject(val)) return Object.entries(val).some(([k, v]) => hasInvisibleInValue(k) || hasInvisibleInValue(v));
  return false;
}

// JSON.parse 는 같은 항목이 두 번 있으면 뒤의 값만 조용히 남긴다. 조사관 결정이 뒤바뀌지 않게 겹친 항목 이름을 찾는다
export function duplicateJsonKeys(text) {
  const dup = new Set();
  const stack = [];
  let lastString = null;
  for (const [tok] of String(text).matchAll(/"(?:[^"\\]|\\.)*"|[{}[\]:,]/g)) {
    if (tok === '{') stack.push(new Set());
    else if (tok === '[') stack.push(null);
    else if (tok === '}' || tok === ']') stack.pop();
    else if (tok === ':' && lastString !== null && stack[stack.length - 1]) {
      const key = JSON.parse(lastString);
      const keys = stack[stack.length - 1];
      if (keys.has(key)) dup.add(key);
      keys.add(key);
    }
    lastString = tok[0] === '"' ? tok : null;
  }
  return [...dup];
}

// 결정 파일 검사. 차단 사유 목록을 돌려준다
export function checkDecisions(dec, issues) {
  const errors = [];
  if (!isObject(dec)) return ['decisions.json 최상위는 { } 객체여야 합니다.'];
  for (const key of Object.keys(dec)) {
    if (!TOP_KEYS.includes(key)) errors.push(`모르는 항목 "${key}" (쓸 수 있는 항목: ${TOP_KEYS.join(', ')})`);
  }
  const allowDraft = dec.잠정안_허용 === true;
  if ('잠정안_허용' in dec && typeof dec.잠정안_허용 !== 'boolean') errors.push('잠정안_허용 은 true 또는 false');
  const got = isObject(dec.쟁점) ? dec.쟁점 : {};
  if (!isObject(dec.쟁점)) errors.push('쟁점 은 { "I1": { … }, … } 형식이어야 합니다.');
  for (const id of issues.keys()) {
    if (!(id in got)) errors.push(`[${id}] 조사관 결정이 비어 있음`);
  }
  for (const [id, d] of Object.entries(got)) {
    if (!issues.has(id)) { errors.push(`[${id}] 대조표에 없는 쟁점`); continue; }
    if (!isObject(d)) { errors.push(`[${id}] 결정은 { "처리": …, "결론": …, "논거": … } 형식이어야 합니다.`); continue; }
    for (const key of Object.keys(d)) {
      if (!ISSUE_KEYS.includes(key)) errors.push(`[${id}] 모르는 항목 "${key}" (쓸 수 있는 항목: ${ISSUE_KEYS.join(', ')})`);
    }
    if (!TREATMENTS.includes(d.처리)) {
      errors.push(`[${id}] 처리 "${d.처리 ?? ''}" 는 ${quoteList(TREATMENTS)} 중 하나여야 함`);
    } else if (d.처리 === '본안') {
      if (!VERDICTS.includes(d.결론)) errors.push(`[${id}] 결론 "${d.결론 ?? ''}" 는 ${quoteList(VERDICTS)} 중 하나여야 함`);
      else if (d.결론 === VERDICTS[0] && !allowDraft) errors.push(`[${id}] AI 잠정 의견은 "잠정안_허용": true 일 때만 쓸 수 있음`);
    } else if (d.결론 !== undefined && d.결론 !== '') {
      errors.push(`[${id}] 처리가 "${d.처리}"인 쟁점에는 결론을 쓰지 않습니다(본안만 결론 지정).`);
    }
    if (d.논거 !== undefined && typeof d.논거 !== 'string') errors.push(`[${id}] 논거 는 문자열이어야 함`);
  }
  if (!ACTIONS.includes(dec.전체_조치)) errors.push(`전체_조치 "${dec.전체_조치 ?? ''}" 는 ${quoteList(ACTIONS)} 중 하나여야 함`);
  else if (dec.전체_조치 === ACTIONS[0] && !allowDraft) errors.push(`전체_조치 "${ACTIONS[0]}" 은 "잠정안_허용": true 일 때만 쓸 수 있음`);
  if (typeof dec.제도개선_권고 !== 'boolean') errors.push('제도개선_권고 는 true 또는 false');
  // 쟁점별 결론과 전체 조치의 명백한 모순 차단
  if (!errors.length) {
    const mainVerdicts = [...issues.keys()].map((id) => got[id]).filter((d) => d.처리 === '본안').map((d) => d.결론);
    const hasAdmitted = mainVerdicts.some((v) => v === '인정' || v === '일부 인정');
    const hasAllowableBasis = hasAdmitted || mainVerdicts.includes(VERDICTS[0]);
    if (DISCIPLINE_ACTIONS.includes(dec.전체_조치) && !hasAllowableBasis) {
      errors.push(`모순된 결정: 인정·일부 인정된 본안 쟁점이 없는데 전체_조치가 "${dec.전체_조치}"입니다.`);
    } else if (dec.전체_조치 === '일부 요구 · 일부 기각' && mainVerdicts.length > 0 && mainVerdicts.every((v) => v === '인정')) {
      errors.push('모순된 결정: 모든 본안 쟁점이 "인정"인데 전체_조치가 "일부 요구 · 일부 기각"입니다.');
    } else if (dec.전체_조치 === '기각(종결)' && hasAdmitted) {
      errors.push('모순된 결정: 인정·일부 인정된 본안 쟁점이 있는데 전체_조치가 "기각(종결)"입니다.');
    } else if (dec.전체_조치 === '기각(종결)' && mainVerdicts.length > 0 && !mainVerdicts.some((v) => v === '불인정') && mainVerdicts.some((v) => v === '판단유보')) {
      errors.push('모순된 결정: 불인정된 본안 쟁점 없이 판단유보만 있는데 전체_조치가 "기각(종결)"입니다.');
    }
  }
  return errors;
}

const cell = (s) => String(s || '').replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim();

export function stage3Input(issues, dec) {
  const rows = [...issues].map(([id, { title }]) => {
    const d = dec.쟁점[id];
    const verdict = d.처리 === '본안' ? d.결론 : '해당 없음';
    return `| [${id}] ${cell(title)} | ${d.처리} | ${verdict} | ${cell(d.논거)} |`;
  });
  return [
    '## 조사관 확정 사항 (gate.mjs 검증 통과)',
    '',
    '| 쟁점 | 처리 | 결론 방향 | 핵심 논거 |',
    '| :--- | :--- | :--- | :--- |',
    ...rows,
    '',
    `- 전체 조치 방향: ${dec.전체_조치}`,
    `- 제도개선 권고 병행: ${dec.제도개선_권고 ? '예' : '아니요'}`,
    '- 작성 형식: 각 본안 쟁점의 끝줄은 `최종 판정: <결론 방향>`, Ⅴ 첫 줄은 `조치 방향: <전체 조치 방향>`으로 쓴다. '
      + '자료와 지정 방향이 맞지 않는 쟁점은 `[보강 확인 필요: 지정 방향과 자료 불일치]`를 표시하고 `최종 판정: 보류`로 쓴다.',
    '',
  ].join('\n');
}

// SKILL.md 에서 "1. 절대 준수 원칙"과 "### 3단계" 지시를 함께 뽑아 3단계 입력에 넣는다
export function stage3Instructions(skillText) {
  const lines = skillText.split('\n');
  const start = lines.findIndex((l) => /^###[ \t]+3단계/.test(l));
  if (start < 0) return '';
  let end = lines.findIndex((l, i) => i > start && /^#{2,3}[ \t]/.test(l));
  if (end < 0) end = lines.length;
  const stage3 = lines.slice(start, end).join('\n').trim();
  const pStart = lines.findIndex((l) => /^##[ \t]+1\.[ \t]*절대[ \t]*준수[ \t]*원칙/.test(l));
  if (pStart < 0) return stage3;
  let pEnd = lines.findIndex((l, i) => i > pStart && /^##[ \t]/.test(l));
  if (pEnd < 0) pEnd = lines.length;
  const principles = lines.slice(pStart, pEnd).join('\n').trim();
  return `${principles}\n\n${stage3}`;
}

function parseArgs(argv) {
  const opts = { files: [], src: [], skill: '', hasSkill: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--skill') {
      if (i + 1 >= argv.length) return { error: true };
      opts.skill = argv[++i];
      opts.hasSkill = true;
    } else if (arg.startsWith('--skill=')) {
      opts.skill = arg.slice('--skill='.length);
      opts.hasSkill = true;
    } else if (arg === '--src' || arg.startsWith('--src=')) {
      const v = arg === '--src' ? argv[++i] : arg.slice('--src='.length);
      if (!v || v.startsWith('--')) return { error: true };
      opts.src.push(v);
    } else if (arg.startsWith('-')) return { error: true };
    else opts.files.push(arg);
  }
  if (!opts.help && (opts.files.length !== 2 || (opts.hasSkill && !opts.skill))) return { error: true };
  return opts;
}

// 대조표 원문 대조는 investigation-guardrail 의 check_draft.mjs 를 그대로 쓴다(같은 검사를 두 벌 두지 않음). --src 를 줄 때만 불러온다
async function checkMatrixSources(matrixText, srcFiles) {
  const here = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
  const tool = path.resolve(here, '../../investigation-guardrail/scripts/check_draft.mjs');
  if (!fs.existsSync(tool)) {
    throw new UsageError('--src 대조에는 investigation-guardrail 스킬이 필요합니다. 두 스킬 폴더를 나란히 두거나, check_draft.mjs 를 따로 실행하세요.');
  }
  const { checkDraft, loadSources } = await import(pathToFileURL(tool).href);
  let sources;
  try {
    sources = loadSources(srcFiles);
  } catch (err) {
    throw new UsageError(err.message);
  }
  return checkDraft(matrixText, sources);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return 0; }
  if (opts.error) { console.error(USAGE); return 2; }
  const [matrixPath, decisionsPath] = opts.files;
  let matrixText;
  let decisionsText;
  let instructions = '';
  let sourceCheck = null;
  try {
    matrixText = readUtf8(matrixPath, '대조표');
    decisionsText = readUtf8(decisionsPath, '결정 파일');
    if (opts.skill) {
      instructions = stage3Instructions(readUtf8(opts.skill, 'SKILL.md'));
      if (!instructions) throw new UsageError(`"${opts.skill}" 에서 「### 3단계」 지시를 찾지 못했습니다. evidence-matrix-report/SKILL.md 를 지정하세요.`);
    }
    if (opts.src.length) sourceCheck = await checkMatrixSources(matrixText, opts.src);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`오류: ${err.message}`);
    return 2;
  }

  const { issues, errors } = parseMatrix(matrixText);
  ZERO_WIDTH_RE.lastIndex = 0;
  let hasZeroWidth = ZERO_WIDTH_RE.test(decisionsText);
  let dec = null;
  try {
    dec = JSON.parse(decisionsText);
    for (const key of duplicateJsonKeys(decisionsText)) {
      errors.push(`decisions.json 에 "${key}" 항목이 두 번 이상 있습니다. 하나만 남기세요(뒤의 값만 적용되어 결정이 뒤바뀔 수 있음).`);
    }
  } catch (err) {
    errors.push(`decisions.json 이 JSON 형식이 아님: ${err.message}`);
  }
  if (dec !== null && !hasZeroWidth && hasInvisibleInValue(dec)) hasZeroWidth = true;
  if (hasZeroWidth) {
    errors.push('decisions.json 에 보이지 않는 제어문자(제로폭·양방향 문자 등)가 들어 있습니다.');
  }
  if (dec !== null) errors.push(...checkDecisions(dec, issues));
  if (sourceCheck) {
    errors.push(...sourceCheck.issues.map((msg) => `대조표 원문 대조: ${msg}`));
    if (!sourceCheck.citeCount) errors.push('대조표 원문 대조: 근거 번호가 하나도 없습니다. 칸마다 [신고-S001] 같은 근거 번호를 다세요.');
    for (const msg of sourceCheck.checks || []) console.error(`[확인 필요] 대조표 ${msg}`);
  } else {
    console.error('[참고] 대조표의 근거 번호·인용문은 원문과 대조하지 않았습니다. --src <색인본.md> 를 주면 함께 대조합니다.');
  }
  if (errors.length) {
    for (const msg of errors) console.error(`[차단] ${msg}`);
    console.error('결과: 3단계 입력을 만들지 않았습니다. 조사관이 대조표·decisions.json 을 고친 뒤 다시 실행하세요.');
    return 1;
  }
  process.stdout.write(stage3Input(issues, dec) + (instructions ? `\n${instructions}\n` : ''));
  const mainCount = [...issues.keys()].filter((id) => dec.쟁점[id].처리 === '본안').length;
  console.error(`결과: 통과. 쟁점 ${issues.size}개(본안 ${mainCount}개)의 조사관 확정 사항을 3단계 입력으로 냈습니다.`);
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

if (isDirectRun()) process.exitCode = await main();
