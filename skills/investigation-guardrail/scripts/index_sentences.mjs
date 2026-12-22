#!/usr/bin/env node
// 원문 줄 단위 색인([S001]) 부여 및 최종 출력본 색인 제거 CLI (외부 패키지 없음, Node 18+)
// 사용법:
//   node index_sentences.mjs index [--prefix 접두어] [--tables] [--append] [파일]
//   node index_sentences.mjs strip [파일]
// index 는 원본에 [S…] 표식이 이미 있으면 색인하지 않고 멈춘다(근거 번호 위조 차단).
// --append 는 이 도구로 색인한 파일에 줄을 더 붙일 때만 쓴다. --prefix 신고 → [신고-S001]
// --tables 는 표 행에도 번호를 붙인다(첫 칸 맨 앞: | [신고-S003] 신고인 | …). 표로 된 신고서·문답서에 쓴다
// 종료 코드: 0 성공 · 1 원본에 표식이 있음(색인하지 않음) · 2 사용법·파일·인코딩 오류
import fs from 'node:fs';
import path from 'node:path';
import tty from 'node:tty';
import { fileURLToPath } from 'node:url';

// 자료별 접두어: 영문·숫자·한글 1~10자. 숫자나 "S+숫자"로 시작할 수 없다(범위 표기 [S001-S003]과 구분)
const PREFIX_PAT = String.raw`(?!S\d)[A-Za-z가-힣][A-Za-z0-9가-힣]{0,9}`;
const PREFIX_RE = new RegExp(`^${PREFIX_PAT}$`);
// [S001], [신고-S001], 목록 [S001, S003], 범위 [S001-S003] · [신고-S001~S003] · [신고-S001～S003] · [신고-S003, 진술-S010]
const CITE_TOKEN = String.raw`\[(?:${PREFIX_PAT}-)?S\d+(?:[ \t]*[,~∼～\-–][ \t]*(?:${PREFIX_PAT}-)?S?\d+)*\]`;
const ID_ELEMENT_RE = new RegExp(String.raw`(?:(${PREFIX_PAT})-)?S?(\d+)`, 'g');
const EXISTING_LINE_CITE_RE = new RegExp(`^[ \\t]*${CITE_TOKEN}`);
const LINE_CITE_RE = new RegExp(`^([ \\t\\p{Zs}]*)${CITE_TOKEN}[ \\t\\p{Zs}]?`, 'gmu');
// 앞이 공백이 아닌 자리에서만 시작한다(긴 공백마다 다시 훑어 느려지지 않게). 지우는 범위는 같다
const INLINE_CITE_RE = new RegExp(`(?<![ \\t\\p{Zs}])[ \\t\\p{Zs}]*${CITE_TOKEN}`, 'gu');
const ANY_CITE_BLOCK_RE = new RegExp(CITE_TOKEN, 'g');
const HAS_CITE_BLOCK_RE = new RegExp(CITE_TOKEN);
const EXACT_CITE_TOKEN_RE = new RegExp(`^${CITE_TOKEN}$`);
// 색인 표식과 비슷하지만 형식이 다른 표기(전각 괄호·영문·숫자·구분자, 비ASCII 공백, 세미콜론·슬래시, 숫자·밑줄 접두어, 엠대시·가운뎃점, 소문자 s):
// 도구는 표준 표식으로 처리하지 않지만 사람·모델은 근거 번호로 읽을 수 있으므로 preflight·check_draft 가 공통으로 탐지한다.
// 접두어 경로는 S+숫자·순수숫자와 서로소로 두고(부정 전방탐색 + 비숫자 1자 이상 + 접두어 뒤 S 필수) 지수적 ReDoS 를 원천 차단한다.
const HS_PAT = String.raw`[ \t\p{Zs}]`;
const LOOKALIKE_PREFIX_PAT = String.raw`(?![SsＳｓ]${HS_PAT}*[\d０-９]+(?![A-Za-zＡ-Ｚａ-ｚ가-힣_]))[\d０-９]{0,4}[A-Za-zＡ-Ｚａ-ｚ가-힣_][A-Za-z0-9Ａ-Ｚａ-ｚ０-９가-힣_]{0,11}${HS_PAT}*[-–—－]${HS_PAT}*`;
const LOOKALIKE_BODY_PAT = String.raw`[[［【〔〖]${HS_PAT}*(?:${LOOKALIKE_PREFIX_PAT})?[SsＳｓ]${HS_PAT}*[\d０-９]{1,5}(?:${HS_PAT}*[,，;；/／·ㆍ~∼～\-–—－]${HS_PAT}*(?:${LOOKALIKE_PREFIX_PAT}[SsＳｓ]|[SsＳｓ]?)${HS_PAT}*[\d０-９]{1,5})*${HS_PAT}*[\]］】〕〗]`;
export const LOOKALIKE_CITE_RE = new RegExp(LOOKALIKE_BODY_PAT, 'gu');
const LOOKALIKE_CITE_EXACT_RE = new RegExp(`^${LOOKALIKE_BODY_PAT}$`, 'u');
const BRACKET_CAND_RE = /[[［【〔〖][^\[\]［］【】〔〕〖〗\n]{1,200}[\]］】〕〗]/gu;

// 구분선(---, ***, ___) 줄은 근거 문장이 아니므로 색인하지 않는다
const THEMATIC_BREAK_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
// YAML 머리말: 식별자 키("key: value")·블록 스칼라(|/>)·컬렉션(중첩 키·목록) 구조만 허용한다.
// 숫자 목록("1. 사건 개요:")·공백 포함 문장·스칼라 뒤 들여쓴 산문·한글 키 아래 산문 글머리·제목(#)·근거 표식·고정 판정 줄은 머리말이 아니다
const YAML_KEY_RE = /^([A-Za-z가-힣_][A-Za-z0-9가-힣_-]*)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const YAML_NESTED_KEY_RE = /^[ \t]+([A-Za-z가-힣_][A-Za-z0-9가-힣_-]*)[ \t]*:(?:[ \t].*|[ \t]*)$/;
const YAML_LIST_ITEM_RE = /^[ \t]*-(?:[ \t].*)?$/;
const YAML_PROSE_LIST_RE = /(?:\d{4}[.\-/년][ \t]*\d{1,2}|["“”'‘’]|(?:다|요|함|임|음|됨)\.[ \t]*$)/;
const YAML_BLOCK_SCALAR_RE = /^[|>][+-]?\d?[ \t]*(?:#.*)?$/;
const YAML_NON_FRONT_RE = /^(?:#{1,6}[ \t]|최종[ \t]*판정[ \t]*[:：]|조치[ \t]*방향[ \t]*[:：])/;

// 자모가 풀린 한글(NFD, 맥에서 온 글·일부 PDF 추출 글)은 합친다(NFC). 풀린 채로 두면 「[신고-S002]」 같은 위조 표식을 못 찾는다
// 줄바꿈: CRLF·CR 과 유니코드 줄 구분 문자(U+2028·U+2029·U+0085, 워드·PDF 복사본에 섞임)를 모두 한 줄 끝으로 본다.
// 그대로 두면 정규식 「.」이 이 문자에서 멈춰 색인본의 그 줄을 읽지 못한다
const LINE_BREAK_RE = /\r\n?|[\u2028\u2029\u0085]/g;
export function normalizeText(text) {
  return String(text || '').replace(/^\uFEFF/, '').replace(LINE_BREAK_RE, '\n').normalize('NFC');
}
const normalize = normalizeText;

// 첫 줄 '---' 뒤에 유효한 YAML "키: 값" 구조만 이어지다 '---'로 닫힐 때만 YAML 머리말로 본다.
// 마크다운 제목(#), 근거 번호 표식([S…]), 고정 줄(최종 판정:/조치 방향:), 번호 제목("1. 사건 개요:"),
// 스칼라 값 뒤의 들여쓴 산문, 키 없는 목록(- …), 키 없는 빈 블록은 머리말이 아니다
function frontmatterEnd(lines) {
  if (lines[0]?.trim() !== '---') return -1;
  let hasKey = false;
  let indentMode = 'none'; // 'none' | 'collection' | 'block_scalar'
  let keyIsKorean = false;
  for (let i = 1; i < lines.length; i++) {
    const plain = normalizeHorizSpace(stripZeroWidth(lines[i]));
    if (plain.trim() === '---' || plain.trim() === '...') return hasKey ? i : -1;
    if (YAML_NON_FRONT_RE.test(plain.trimStart()) || HAS_CITE_BLOCK_RE.test(plain)) return -1;
    if (/^[ \t]*$/.test(plain)) continue;
    if (/^[ \t]+\S/.test(plain)) {
      if (indentMode === 'block_scalar') continue;
      if (indentMode === 'collection') {
        if (YAML_LIST_ITEM_RE.test(plain)) {
          if (keyIsKorean && YAML_PROSE_LIST_RE.test(plain)) return -1;
          continue;
        }
        if (YAML_NESTED_KEY_RE.test(plain)) continue;
      }
      return -1;
    }
    if (/^-(?:[ \t].*)?$/.test(plain)) {
      if (indentMode !== 'collection') return -1;
      if (keyIsKorean && YAML_PROSE_LIST_RE.test(plain)) return -1;
      continue;
    }
    const km = plain.match(YAML_KEY_RE);
    if (km) {
      hasKey = true;
      keyIsKorean = /[가-힣]/.test(km[1]);
      const val = (km[2] ?? '').trim();
      if (!val) indentMode = 'collection';
      else if (YAML_BLOCK_SCALAR_RE.test(val)) indentMode = 'block_scalar';
      else indentMode = 'none';
      continue;
    }
    return -1;
  }
  return -1;
}

// 줄마다 'front'(머리말) · 'fence'(코드 블록) · 'body'(본문)를 정한다
function classifyLines(lines) {
  const kinds = new Array(lines.length).fill('body');
  const fmEnd = frontmatterEnd(lines);
  for (let i = 0; i <= fmEnd; i++) kinds[i] = 'front';
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let fenceStart = 0;
  for (let i = fmEnd + 1; i < lines.length; i++) {
    // CommonMark 규격: 0~3칸 들여쓰기만 코드 펜스(4칸 이상은 들여쓰기 본문/코드)
    const fenceMatch = lines[i].match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const rest = fenceMatch[2].trimEnd();
      if (!inFence) {
        // CommonMark: 백틱 코드 펜스의 정보 문자열에는 백틱이 올 수 없다(```inline``` 한 줄 인라인 코드 제외)
        if (fenceMatch[1][0] === '`' && rest.includes('`')) continue;
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        fenceStart = i + 1;
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && /^[ \t]*$/.test(rest)) {
        inFence = false;
      }
      kinds[i] = 'fence';
    } else if (inFence) {
      kinds[i] = 'fence';
    }
  }
  return { kinds, unclosedFenceLine: inFence ? fenceStart : 0 };
}

// 닫히지 않은 코드 블록 시작 줄 번호(1부터, 없으면 0)
export function unclosedFenceLine(text) {
  return classifyLines(normalize(text).split('\n')).unclosedFenceLine;
}

export function isValidPrefix(prefix) {
  return PREFIX_RE.test(String(prefix || ''));
}

// 표 행 첫 칸 맨 앞의 표식(--tables 색인본): 「| [신고-S003] 신고인 | …」
const TABLE_LEAD_RE = /^[ \t]*\|[ \t]*$/;
// 번호를 붙일 표 행: 구분 줄(| :--- | --- |)과 모든 칸이 빈 행은 근거가 될 내용이 없다
const isTableContentRow = (line) => /^[ \t]*\|/.test(line) && /[^\s|:\-–—]/.test(line);
// 본문 줄의 종류: 'blank' · 'heading' · 'table' · 'break'(구분선) · 'cited'(줄 맨 앞에 표식) · 'text'(색인 대상)
function bodyLineType(line) {
  const trimmed = line.trim();
  if (!trimmed) return 'blank';
  if (/^[ ]{0,3}#{1,6}\s/.test(line)) return 'heading';
  if (/^\|/.test(trimmed)) return 'table';
  if (THEMATIC_BREAK_RE.test(trimmed)) return 'break';
  if (EXISTING_LINE_CITE_RE.test(line)) return 'cited';
  return 'text';
}

// 표식 하나에 든 번호들: [신고-S001~S003] → 신고 1, 신고 3 (접두어가 생략된 번호는 앞 번호의 접두어를 따른다)
function tokenIds(token) {
  const ids = [];
  let prefix = '';
  for (const m of token.slice(1, -1).matchAll(ID_ELEMENT_RE)) {
    if (m[1] !== undefined) prefix = m[1];
    ids.push({ prefix, num: Number(m[2]) });
  }
  return ids;
}

// 보이지 않는 제어문자(Unicode Cf)·한글 채움문자·변이 선택자(VS)·결합문자(CGJ) ([S\u200b002], [S\u200e002], [S\ufe0e002] 우회 탐지용)
export const ZERO_WIDTH_RE = /[\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
export const UNICODE_HSPACE_RE = /[\p{Zs}]/gu;
export function stripZeroWidth(s) {
  return String(s || '').replace(ZERO_WIDTH_RE, '');
}
// 비ASCII 수평 공백(NBSP·전각 공백·좁은 공백 등)을 ASCII 공백으로 정규화한다(검증용 복사본에만 사용, 원문 출력 무변경)
export function normalizeHorizSpace(s) {
  return String(s || '').replace(UNICODE_HSPACE_RE, ' ');
}

// 줄마다 들어 있는 [S…] 표식(코드 블록·머리말 포함, 제로폭·C0 제어문자·비ASCII 수평 공백 우회 포함). line 은 1부터
export function findIdMarkers(text) {
  const lines = normalize(text).split('\n');
  const { kinds } = classifyLines(lines);
  const found = [];
  lines.forEach((rawLine, idx) => {
    const line = normalizeHorizSpace(stripZeroWidth(rawLine));
    const lead = line.match(/^[ \t]*/)[0].length;
    for (const m of line.matchAll(ANY_CITE_BLOCK_RE)) {
      found.push({ line: idx + 1, kind: kinds[idx], leading: m.index === lead || TABLE_LEAD_RE.test(line.slice(0, m.index)), token: m[0], ids: tokenIds(m[0]) });
    }
  });
  return found;
}

// 줄마다 'front'(머리말) · 'fence'(코드 블록) · 'body'(본문)
export function lineKinds(text) {
  return classifyLines(normalize(text).split('\n')).kinds;
}

// 한 줄 안의 인용 표식들([S001], [신고-S003, 진술-S010], [S001-S003] …)
export function citationTokens(line) {
  return [...String(line).matchAll(ANY_CITE_BLOCK_RE)].map((m) => ({ token: m[0], index: m.index }));
}

// 한 줄 안의 표준 표식과 비슷한 비표준 표기들(［신고-S999］, [신고-S001，S999], [신고-S001; S999], [1신고-S999] 등)
// 닫힌 괄호 토큰 단위로 먼저 자른 뒤 검사해 닫히지 않은 대괄호 입력에서도 선형 시간을 보장한다
export function findLookalikeMarkers(line) {
  const out = [];
  for (const m of String(line).matchAll(BRACKET_CAND_RE)) {
    const tok = m[0];
    if (LOOKALIKE_CITE_EXACT_RE.test(tok) && !EXACT_CITE_TOKEN_RE.test(normalizeHorizSpace(tok))) out.push(tok);
  }
  return out;
}

// 색인본 읽기: 본문 줄(또는 표 행 첫 칸) 맨 앞의 단일 표식만(index 출력 형식) → { line, prefix, num, text }
const LEADING_SINGLE_RE = new RegExp(String.raw`^[ \t]*(?:\|[ \t]*)?\[(?:(${PREFIX_PAT})-)?S(\d+)\][ \t]?(.*)$`);
export function readIndexedLines(text) {
  const lines = normalize(text).split('\n');
  const { kinds } = classifyLines(lines);
  const entries = [];
  lines.forEach((line, idx) => {
    if (kinds[idx] !== 'body') return;
    const m = line.match(LEADING_SINGLE_RE);
    if (m) entries.push({ line: idx + 1, prefix: m[1] ?? '', num: Number(m[2]), text: m[3] });
  });
  return entries;
}

// 인용 표식 하나를 번호 목록으로 펼친다: [진술-S007~S009] → 진술 7·8·9. 범위는 같은 접두어 안에서만
const FIRST_ID_RE = new RegExp(String.raw`(?:(${PREFIX_PAT})-)?S?(\d+)`, 'y');
const NEXT_ID_RE = new RegExp(String.raw`[ \t]*([,~∼～\-–])[ \t]*(?:(${PREFIX_PAT})-)?S?(\d+)`, 'y');
const MAX_RANGE = 200;
export function expandCitation(token) {
  const inner = String(token).slice(1, -1);
  const ids = [];
  FIRST_ID_RE.lastIndex = 0;
  let m = FIRST_ID_RE.exec(inner);
  if (!m) return { ids, error: '번호 형식을 읽지 못함' };
  let prefix = m[1] ?? '';
  let prev = Number(m[2]);
  ids.push({ prefix, num: prev });
  let pos = FIRST_ID_RE.lastIndex;
  while (pos < inner.length) {
    NEXT_ID_RE.lastIndex = pos;
    m = NEXT_ID_RE.exec(inner);
    if (!m) return { ids, error: '번호 형식을 읽지 못함' };
    pos = NEXT_ID_RE.lastIndex;
    const nextPrefix = m[2] ?? prefix;
    const num = Number(m[3]);
    if (m[1] === ',') {
      ids.push({ prefix: nextPrefix, num });
    } else {
      if (nextPrefix !== prefix) return { ids, error: '범위 양 끝의 접두어가 다름' };
      if (num < prev) return { ids, error: '범위가 거꾸로임' };
      if (num - prev > MAX_RANGE) return { ids, error: `범위가 ${MAX_RANGE}줄을 넘음` };
      for (let k = prev + 1; k <= num; k++) ids.push({ prefix, num: k });
    }
    prefix = nextPrefix;
    prev = num;
  }
  return { ids, error: '' };
}

function formatLines(nums) {
  const uniq = [...new Set(nums)];
  const head = uniq.slice(0, 10).join(', ');
  return uniq.length > 10 ? `${head}번째 줄 외 ${uniq.length - 10}줄` : `${head}번째 줄`;
}

// 색인 전 점검. 문제가 있으면 사람이 읽을 사유 문자열, 없으면 ''
//  - 기본: 원본에 표식이 하나라도 있으면 멈춘다(당사자가 써 넣은 번호를 근거 번호로 믿지 않게)
//  - append: 본문의 기존 표식이 모두 같은 접두어이고, 줄 맨 앞 번호가 겹치지 않을 때만 이어 붙인다
export function checkExistingIds(text, { prefix = '', append = false } = {}) {
  const markers = findIdMarkers(text);
  if (!append) {
    if (!markers.length) return '';
    return `원본에 색인 표식([S…])이 이미 있습니다: ${formatLines(markers.map((m) => m.line))}. `
      + '당사자가 미리 써 넣었거나 이미 색인한 파일일 수 있어 색인하지 않았습니다. 원본을 확인하세요'
      + '(이 도구로 색인한 파일에 줄을 더 붙일 때만 --append).';
  }
  const body = markers.filter((m) => m.kind === 'body');
  const foreign = body.filter((m) => m.ids.some((id) => id.prefix !== prefix));
  if (foreign.length) {
    const want = prefix ? `접두어 "${prefix}"` : '접두어 없음';
    return `기존 표식의 접두어가 지정한 값(${want})과 다릅니다: ${formatLines(foreign.map((m) => m.line))}. `
      + '다른 자료의 색인본이거나 접두어를 잘못 지정했습니다.';
  }
  const rawLines = normalize(text).split('\n');
  const hiddenMarkerLines = [];
  for (const lineNo of new Set(body.map((m) => m.line))) {
    const rawLine = rawLines[lineNo - 1];
    const rawTokens = [...rawLine.matchAll(ANY_CITE_BLOCK_RE)].map((x) => x[0]);
    const cleanTokens = [...normalizeHorizSpace(stripZeroWidth(rawLine)).matchAll(ANY_CITE_BLOCK_RE)].map((x) => x[0]);
    if (rawTokens.length !== cleanTokens.length || rawTokens.some((t, i) => t !== cleanTokens[i])) {
      hiddenMarkerLines.push(lineNo);
    }
  }
  if (hiddenMarkerLines.length) {
    return `표식 안에 보이지 않는 제어문자·비표준 공백이 들어 있습니다: ${formatLines(hiddenMarkerLines)}. `
      + '위조되었거나 손상된 색인본일 수 있어 색인하지 않았습니다.';
  }
  const seen = new Map();
  const dup = [];
  const multiLead = [];
  for (const m of body) {
    if (!m.leading) continue;
    const expanded = expandCitation(m.token);
    if (expanded.error) {
      return `${m.line}번째 줄의 표식 ${m.token} 을(를) 처리할 수 없습니다(${expanded.error}). `
        + '위조되었거나 손으로 고친 색인본일 수 있어 색인하지 않았습니다.';
    }
    if (expanded.ids.length !== 1) multiLead.push(m);
    for (const { num } of expanded.ids) {
      if (seen.has(num)) dup.push(seen.get(num), m.line);
      else seen.set(num, m.line);
    }
  }
  if (dup.length) {
    return `같은 번호의 표식이 여러 줄에 있습니다: ${formatLines(dup.sort((a, b) => a - b))}. `
      + '위조되었거나 손으로 고친 색인본일 수 있어 색인하지 않았습니다.';
  }
  if (multiLead.length) {
    const first = multiLead[0];
    return `${first.line}번째 줄 맨 앞의 표식 ${first.token} 은(는) 단일 번호가 아닙니다. `
      + '위조되었거나 손으로 고친 색인본일 수 있어 색인하지 않았습니다.';
  }
  return '';
}

// 줄 종류별 개수(투입 전 검사용). lines 는 끝 줄바꿈 뒤 빈 줄을 세지 않는다
export function lineStats(text, { tables = false } = {}) {
  const clean = normalize(text);
  const lines = clean.split('\n');
  if (clean.endsWith('\n')) lines.pop();
  const { kinds, unclosedFenceLine: openFence } = classifyLines(lines);
  const stats = { lines: lines.length, indexable: 0, table: 0, heading: 0, front: 0, fence: 0, unclosedFenceLine: openFence };
  lines.forEach((line, idx) => {
    if (kinds[idx] === 'front') stats.front += 1;
    else if (kinds[idx] === 'fence') stats.fence += 1;
    else {
      const type = bodyLineType(line);
      if (type === 'text' || type === 'cited') stats.indexable += 1;
      else if (type === 'table' && tables && isTableContentRow(line)) stats.indexable += 1;
      else if (type === 'table') stats.table += 1;
      else if (type === 'heading') stats.heading += 1;
    }
  });
  return stats;
}

// prefix: 자료별 접두어. 기존 표식은 그대로 두고 같은 접두어의 가장 큰 번호 다음부터 붙인다(점검은 checkExistingIds)
export function indexSentences(text, { prefix = '', tables = false } = {}) {
  if (prefix && !isValidPrefix(prefix)) throw new Error(`잘못된 접두어: ${prefix}`);
  const lines = normalize(text).split('\n');
  const { kinds } = classifyLines(lines);
  // 본문의 단일·목록·범위([S001-S003]) 표기 모두에서 최대 번호를 읽어 다음 번호부터 이어서 부여한다
  let n = 0;
  lines.forEach((line, idx) => {
    if (kinds[idx] !== 'body') return;
    for (const m of line.matchAll(ANY_CITE_BLOCK_RE)) {
      for (const id of tokenIds(m[0])) {
        if (id.prefix === prefix && id.num > n) n = id.num;
      }
    }
  });
  const label = prefix ? `${prefix}-S` : 'S';
  return lines.map((line, idx) => {
    if (kinds[idx] !== 'body') return line;
    const type = bodyLineType(line);
    const isRow = type === 'table' && tables && isTableContentRow(line) && !HAS_CITE_BLOCK_RE.test(line);
    if (type !== 'text' && !isRow) return line;
    n += 1;
    const tag = `[${label}${String(n).padStart(3, '0')}]`;
    // 표 행은 첫 칸 안에 넣어야 표가 깨지지 않는다. 「|」 바로 뒤에 「 [번호]」만 끼우면 strip 이 원문을 그대로 되돌린다
    if (isRow) return line.replace('|', () => `| ${tag}`);
    const lead = line.match(/^[ \t]*/)[0];
    return `${lead}${tag} ${line.slice(lead.length)}`;
  }).join('\n');
}

export function stripSentenceIds(text) {
  const lines = normalize(text).split('\n');
  const { kinds } = classifyLines(lines);
  return lines.map((line, idx) => {
    if (kinds[idx] !== 'body') return line;
    const cleaned = line.replace(/\[[^\[\]\n]+\]/g, (tok) => {
      const plain = normalizeHorizSpace(stripZeroWidth(tok));
      return plain !== tok && EXACT_CITE_TOKEN_RE.test(plain) ? plain : tok;
    });
    return cleaned.replace(LINE_CITE_RE, '$1').replace(INLINE_CITE_RE, '');
  }).join('\n');
}

// UTF-8이 아닌 입력(CP949 등)을 깨진 글자로 색인하지 않도록 엄격하게 디코딩한다
function readUtf8(file) {
  const buf = file ? fs.readFileSync(file) : fs.readFileSync(0);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    const err = new Error(`"${file || '표준 입력'}" 이(가) UTF-8 인코딩이 아닙니다. CP949(EUC-KR) 등으로 저장된 한글 파일이면 UTF-8로 다시 저장해 주세요.`);
    err.code = 'KRINV_NOT_UTF8';
    throw err;
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

const USAGE = [
  '사용법: node index_sentences.mjs index [--prefix 접두어] [--tables] [--append] [파일경로]',
  '        node index_sentences.mjs strip [파일경로]',
  '  index    본문 줄마다 [S001]… 근거 번호를 붙인다. 원본에 [S…] 표식이 이미 있으면 색인하지 않는다(종료 코드 1)',
  '  --prefix 자료별 접두어(영문·숫자·한글 1~10자). --prefix 신고 → [신고-S001]. 자료가 여러 개면 자료마다 다르게',
  '  --tables 표 행에도 번호를 붙인다. 표로 작성된 신고서·문답서에 쓴다(| [신고-S003] 신고인 | … |)',
  '  --append 이 도구로 색인한 파일에 줄을 더 붙일 때만. 기존 번호는 두고 가장 큰 번호 다음부터 붙인다',
  '  strip    [S…] 근거 번호를 모두 지운다(제출본 만들기)',
].join('\n');

function parseArgs(argv) {
  const [mode, ...rest] = argv;
  const opts = { mode, file: '', prefix: '', append: false, tables: false, help: mode === '-h' || mode === '--help' };
  if (opts.help) return opts;
  if (!['index', 'strip'].includes(mode)) return { ...opts, error: true };
  const files = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--append') opts.append = true;
    else if (arg === '--tables') opts.tables = true;
    else if (arg === '--prefix') {
      if (i + 1 >= rest.length) return { ...opts, error: true };
      opts.prefix = rest[++i].normalize('NFC');
      opts.hasPrefix = true;
    } else if (arg.startsWith('--prefix=')) {
      opts.prefix = arg.slice('--prefix='.length).normalize('NFC');
      opts.hasPrefix = true;
    } else if (arg.startsWith('-') && arg !== '-') return { ...opts, error: true };
    else files.push(arg);
  }
  if (files.length > 1) return { ...opts, error: true };
  if (mode === 'strip' && (opts.append || opts.hasPrefix || opts.tables)) return { ...opts, error: true };
  opts.file = files[0] && files[0] !== '-' ? files[0] : '';
  return opts;
}

if (isDirectRun()) {
  const opts = parseArgs(process.argv.slice(2));
  const { mode, file } = opts;
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (opts.error) {
    console.error(USAGE);
    process.exit(2);
  }
  if (opts.hasPrefix && !isValidPrefix(opts.prefix)) {
    console.error(`오류: 접두어 "${opts.prefix}" 은(는) 쓸 수 없습니다. 영문·숫자·한글 1~10자이고, 숫자나 "S+숫자"로 시작하지 않아야 합니다(예: 신고, 진술, A).`);
    process.exit(2);
  }
  if (!file && tty.isatty(0)) {
    console.error('입력 파일 경로를 지정하거나 표준 입력(파이프)으로 텍스트를 전달해 주세요.');
    process.exit(2);
  }
  let input;
  try {
    input = readUtf8(file);
  } catch (err) {
    console.error(err.code === 'KRINV_NOT_UTF8' ? `오류: ${err.message}` : `파일을 읽지 못했습니다: ${err.message}`);
    process.exit(2);
  }
  if (mode === 'index') {
    const problem = checkExistingIds(input, { prefix: opts.prefix, append: opts.append });
    if (problem) {
      console.error(`오류: ${problem}`);
      process.exit(1);
    }
    const stats = lineStats(input, { tables: opts.tables });
    if (!stats.indexable) {
      console.error('오류: 색인할 본문 줄이 없습니다. 빈 파일이거나 모든 줄이 제목·표·코드 블록입니다.'
        + (stats.table && !opts.tables ? ' 표로 작성된 자료이면 --tables 를 붙여 표 행도 색인하세요.' : ''));
      process.exit(1);
    }
    if (stats.table && !opts.tables) {
      console.error(`[참고] 표 행 ${stats.table}줄에는 번호를 붙이지 않았습니다. 표 내용도 근거로 쓰려면 --tables 를 붙이세요.`);
    }
  }
  process.stdout.write(mode === 'index' ? indexSentences(input, { prefix: opts.prefix, tables: opts.tables }) : stripSentenceIds(input));
  const fenceLine = unclosedFenceLine(input);
  if (fenceLine) {
    const what = mode === 'index' ? '색인을 붙이지 않았습니다' : '색인을 지우지 않았습니다';
    console.error(`경고: ${fenceLine}번째 줄에서 시작한 코드 블록(\`\`\`)이 닫히지 않아 그 뒤 줄에는 ${what}. 원문을 확인하세요.`);
  }
}
