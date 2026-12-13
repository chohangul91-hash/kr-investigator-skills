#!/usr/bin/env node
// 보고서 초안·대조표 원문 대조 CLI (외부 패키지 없음, Node 18+)
// 사용법: node check_draft.mjs --src <색인본.md> [--src <색인본.md> ...] [--decisions decisions.json] <초안.md>
// 점검: 근거 번호 실존 · 큰따옴표 인용문이 근거 줄(없으면 원문 전체)에 있는지 · 연월일 날짜가 원문에 있는지(표기가 달라도 같은 날로 봄)
//       · Ⅲ 확인된 사실 줄의 근거 번호 · 판단 전 구간(사건 개요·대조표·확인된 사실)의 단정 표현
//       · --decisions: 쟁점별 「최종 판정:」·「조치 방향:」·제도개선 권고가 조사관 결정과 같은지
// 종료 코드: 0 통과 · 1 지적 있음 · 2 사용법·파일·인코딩 오류(색인본이 아님, 자료 간 접두어 겹침 포함)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { citationTokens, expandCitation, lineKinds, readIndexedLines } from './index_sentences.mjs';

// 허용값: evidence-matrix-report/scripts/gate.mjs 와 같아야 한다(tests/run_tests.sh 가 대조)
export const TREATMENTS = ['본안', '부수 사항', '제외'];
export const VERDICTS = ['AI 잠정 의견(조사관 확정 필요)', '인정', '일부 인정', '불인정', '판단유보'];
export const ACTIONS = [
  '쟁점 결론에 따른 잠정안', '중징계 요구', '경징계 요구', '징계·시정 요구', '기각(종결)', '일부 요구 · 일부 기각', '판단유보',
];
const MISMATCH_TAG = '[보강 확인 필요: 지정 방향과 자료 불일치]';
const HOLD = '보류';

// 연월일 날짜: 2026. 3. 4. · 2026.03.04 · 2026년 3월 4일 · 2026-03-04 · 2026/3/4. 문서번호(제2026-7-21호, 감사실-2026-7-21)는 날짜가 아니다
const DATE_RE = new RegExp([
  String.raw`(?<!\d)(\d{4})(?:`,
  String.raw`[ \t]*년[ \t]*(\d{1,2})[ \t]*월[ \t]*(\d{1,2})[ \t]*일`,
  String.raw`|\.[ \t]*(\d{1,2})\.[ \t]*(\d{1,2})(?!\d)\.?`,
  String.raw`|([-/])(\d{1,2})\6(\d{1,2})(?![\d\-/]|[ \t]*호)`,
  ')',
].join(''), 'g');
// 날짜 바로 뒤의 기간 끝: 「11월 3일부터 5일까지」「4. 10.~4. 12.」
const DATE_RANGE_END_RE = /^[ \t]*(?:\([^()\n]{1,5}\))?[ \t]*(?:부터|[~∼～–])[ \t]*(?:(\d{1,2})[ \t]*(?:월|\.)[ \t]*)?(\d{1,2})[ \t]*(?:일(?!간|차|[ \t]*(?:동안|이내|후|뒤|전))|\.(?![ \t]*\d))/;
// 원문에 연도 없이 적힌 날짜: 「5. 15.」「5월 15일」
const MONTH_DAY_RE = /(?<![\d.\-/])(\d{1,2})(?:\.[ \t]*(\d{1,2})\.(?![ \t]*\d)|[ \t]*월[ \t]*(\d{1,2})[ \t]*일)/g;
const QUOTE_RE = /["“]([^"“”\n]{2,})["”]/g;
const UNSURE_RE = /\[(?:확인 필요|보강 확인 필요|적용 조항 확인 필요)/;
// 판단 전 구간에서 혐의를 단정하는 표현(예시 수준. 사람 확인을 대신하지 못함)
const ASSERT_RE = /(저질렀|일삼|갑질을?[ \t]*(?:했|하였)|가해자|명백히|틀림없)/;
const HEADING_RE = /^(#{1,6})[ \t]+(.*)$/;
const BOLD_LABEL_RE = /^(?:[-*+][ \t]+)?(?:\*\*[^*]+\*\*|__[^_]+__)[ \t]*[:：]?[ \t]*$/;
const THEMATIC_BREAK_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const VERDICT_LINE_RE = /^최종[ \t]*판정[ \t]*[:：][ \t]*(.*?)[ \t]*$/;
const ACTION_LINE_RE = /^조치[ \t]*방향[ \t]*[:：][ \t]*(.*?)[ \t]*$/;

const USAGE = [
  '사용법: node check_draft.mjs --src <색인본.md> [--src <색인본.md> ...] [--decisions decisions.json] <초안.md>',
  '  --src        index_sentences.mjs index 로 색인한 원문. 자료가 여럿이면 자료마다 다른 --prefix 로 색인한 파일',
  '  --decisions  gate.mjs 를 통과한 조사관 결정 파일. 주면 최종 판정·조치 방향·제도개선 권고도 대조',
  '  초안.md      보고서 초안 또는 1단계 대조표',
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
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '').replace(/\r\n?/g, '\n').normalize('NFC');
  } catch {
    throw new UsageError(`"${file}" 이(가) UTF-8 인코딩이 아닙니다. CP949(EUC-KR) 등으로 저장된 파일이면 UTF-8로 다시 저장해 주세요.`);
  }
}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const isDay = (m, d) => m >= 1 && m <= 12 && d >= 1 && d <= 31;

// 글 속 연월일 날짜(기간의 끝 날짜 포함) → [{ key: '2026-3-4', md: '3-4', raw, from, to }]
function findDates(text) {
  const out = [];
  for (const hit of text.matchAll(DATE_RE)) {
    if (hit[6] && ['-', '/'].includes(text[hit.index - 1])) continue;
    const add = (y, m, d, raw) => {
      if (isDay(m, d)) out.push({ key: `${y}-${m}-${d}`, md: `${m}-${d}`, raw: norm(raw), from: hit.index, to: hit.index + raw.length });
    };
    const [y, m, d] = [hit[1], hit[2] ?? hit[4] ?? hit[7], hit[3] ?? hit[5] ?? hit[8]].map(Number);
    add(y, m, d, hit[0]);
    const end = text.slice(hit.index + hit[0].length).match(DATE_RANGE_END_RE);
    if (end) add(y, Number(end[1] ?? m), Number(end[2]), hit[0] + end[0]);
  }
  return out;
}

// 인용 조각이 원문 줄에 있는지. 숫자로 시작하거나 끝나면 숫자가 잘리지 않은 자리만 본다(「5억」은 「3.5억」에 없다)
function hasSegment(text, seg) {
  for (let at = text.indexOf(seg); at >= 0; at = text.indexOf(seg, at + 1)) {
    const before = text.slice(0, at);
    const after = text.slice(at + seg.length);
    const cutHead = /^\d/.test(seg) && /\d[.,]?$/.test(before) && !/(?:^|\D)\d{4}\.(?:\d{1,2}\.)?$/.test(before);
    const cutTail = /\d$/.test(seg) && /^[.,]?\d/.test(after);
    if (!cutHead && !cutTail) return true;
  }
  return false;
}
const label = (prefix, num) => `[${prefix ? `${prefix}-` : ''}S${String(num).padStart(3, '0')}]`;
const prefixName = (prefix) => prefix || '접두어 없음';
const withoutCode = (line) => line.replace(/`[^`]*`/g, ' ');
const withoutQuotes = (line) => line.replace(QUOTE_RE, ' ');
const cleanFixedLine = (line) => line.replace(/[*`]/g, '').replace(/^[ \t]*(?:(?:[-+][ \t]+)|(?:>[ \t]*))*/, '').trim();

// 원문 색인본 → 접두어별 { 번호 → 원문 줄 }. 색인본이 아니거나 번호가 겹치면 UsageError
export function loadSources(files) {
  const sources = new Map();
  const dates = new Set();
  const monthDays = new Set();
  for (const file of files) {
    const text = readUtf8(file, '원문 색인본');
    const entries = readIndexedLines(text);
    if (!entries.length) {
      throw new UsageError(`"${file}" 은(는) 색인본이 아닙니다. index_sentences.mjs index 로 색인한 파일을 --src 로 지정하세요.`);
    }
    const prefixes = [...new Set(entries.map((e) => e.prefix))];
    if (prefixes.length > 1) {
      throw new UsageError(`"${file}" 에 접두어가 다른 번호가 섞여 있습니다(${prefixes.map(prefixName).join(', ')}). 자료 하나씩 따로 색인한 파일을 지정하세요.`);
    }
    const prefix = prefixes[0];
    if (sources.has(prefix)) {
      throw new UsageError(`"${sources.get(prefix).file}" 과(와) "${file}" 의 접두어가 같습니다(${prefixName(prefix)}). `
        + '자료마다 다른 접두어로 색인하세요(예: index --prefix 신고, index --prefix 진술).');
    }
    const lines = new Map();
    const dup = [];
    for (const e of entries) {
      if (lines.has(e.num)) dup.push(label(prefix, e.num));
      lines.set(e.num, norm(e.text));
    }
    if (dup.length) {
      throw new UsageError(`"${file}" 에 같은 번호가 여러 줄에 있습니다(${[...new Set(dup)].join(', ')}). 위조되었거나 손으로 고친 색인본일 수 있습니다.`);
    }
    // 연도까지 적힌 날짜를 뺀 나머지 글에서만 연도 없는 날짜를 찾는다
    let rest = '';
    let pos = 0;
    for (const d of findDates(text)) {
      dates.add(d.key);
      if (d.from >= pos) rest += `${text.slice(pos, d.from)} `;
      pos = Math.max(pos, d.to);
    }
    rest += text.slice(pos);
    for (const d of rest.matchAll(MONTH_DAY_RE)) monthDays.add(`${Number(d[1])}-${Number(d[2] ?? d[3])}`);
    sources.set(prefix, { file, lines });
  }
  return { sources, dates, monthDays };
}

function quoteSegments(quote) {
  return norm(quote).split(/…|\.{3}/).map((seg) => seg.replace(/^[\s.,!?·]+|[\s.,!?·]+$/g, '')).filter((seg) => seg.length >= 2);
}

export function checkDraft(draftText, { sources, dates, monthDays = new Set() }, decisions = null) {
  const issues = [];
  const notes = [];
  const lines = draftText.split('\n');
  const kinds = lineKinds(draftText);
  const allTexts = [...sources.values()].flatMap((s) => [...s.lines.values()]);
  const knownPrefixes = [...sources.keys()].map(prefixName).join(', ');
  let section = '';
  let issueId = '';
  let citeCount = 0;
  let quoteCount = 0;
  let dateCount = 0;
  const verdicts = new Map();
  const orphanVerdicts = [];
  const held = new Set();
  const actions = [];
  let improvement = false;

  lines.forEach((raw, idx) => {
    if (kinds[idx] !== 'body') return;
    const at = `${idx + 1}번째 줄`;
    const heading = raw.match(HEADING_RE);
    if (heading) {
      const hasIssue = heading[2].match(/\[(I\d+)\]/);
      if (heading[1].length <= 3 && !hasIssue) { section = heading[2]; issueId = ''; }
      if (hasIssue) issueId = hasIssue[1];
      return;
    }
    const line = withoutCode(raw);
    const unsure = UNSURE_RE.test(raw);

    // 1. 근거 번호 실존
    const cited = [];
    const tokens = citationTokens(line);
    for (const { token } of tokens) {
      const { ids, error } = expandCitation(token);
      if (error) { issues.push(`${at}: ${token} ${error}`); continue; }
      for (const { prefix, num } of ids) {
        citeCount += 1;
        const src = sources.get(prefix);
        if (!src) {
          issues.push(prefix
            ? `${at}: ${label(prefix, num)} 접두어 "${prefix}"로 색인한 원문이 없음(--src 확인, 지정된 원문: ${knownPrefixes})`
            : `${at}: ${label(prefix, num)} 접두어가 없음. 원문은 접두어(${knownPrefixes})로 색인되어 있음`);
        } else if (!src.lines.has(num)) {
          issues.push(`${at}: ${label(prefix, num)} 없는 근거 번호`);
        } else {
          cited.push(src.lines.get(num));
        }
      }
    }

    // 2. 인용문: 근거 번호가 있으면 그 줄들에서, 없으면 원문 전체에서 찾는다(말줄임표로 나눈 조각마다)
    for (const q of line.matchAll(QUOTE_RE)) {
      quoteCount += 1;
      const pool = cited.length ? cited : allTexts;
      const missing = quoteSegments(q[1]).filter((seg) => !pool.some((t) => hasSegment(t, seg)));
      if (missing.length) {
        issues.push(`${at}: 인용 "${norm(q[1])}" ${cited.length ? '이(가) 근거 번호 원문에 없음' : '이(가) 어느 원문에도 없음'}`);
      }
    }

    // 3. 날짜: [확인 필요] 등을 붙인 줄은 건너뜀
    if (!unsure) {
      for (const d of findDates(line)) {
        dateCount += 1;
        if (dates.has(d.key)) continue;
        if (monthDays.has(d.md)) notes.push(`${at}: 날짜 ${d.raw} 은(는) 원문에 연도 없이 적혀 있음. 연도가 맞는지 확인하세요.`);
        else issues.push(`${at}: 날짜 ${d.raw} 이(가) 원문에 없음`);
      }
    }

    // 4. Ⅲ 확인된 사실: 문장 줄마다 근거 번호(또는 확인 필요 표시)
    const body = raw.trim();
    const isProse = body && !body.startsWith('|') && !BOLD_LABEL_RE.test(body) && !THEMATIC_BREAK_RE.test(body);
    if (/확인된 사실/.test(section) && isProse && !tokens.length && !unsure) {
      issues.push(`${at}: 확인된 사실인데 근거 번호가 없음`);
    }

    // 5. 판단 전 구간의 단정 표현(인용문 안은 제외)
    if (/사건 개요|대조표|확인된 사실/.test(section)) {
      const hit = withoutQuotes(line).match(ASSERT_RE);
      if (hit) issues.push(`${at}: 판단 전 구간에 단정 표현 "${hit[0]}"`);
    }

    // 6. 고정 줄: 최종 판정 · 조치 방향 · 불일치 표시 · 제도개선 권고
    const fixed = cleanFixedLine(raw);
    const verdict = fixed.match(VERDICT_LINE_RE);
    if (verdict) {
      if (issueId) {
        if (!verdicts.has(issueId)) verdicts.set(issueId, []);
        verdicts.get(issueId).push({ value: verdict[1], line: idx + 1 });
      } else {
        orphanVerdicts.push(idx + 1);
      }
    }
    if (issueId && raw.includes(MISMATCH_TAG)) held.add(issueId);
    const action = fixed.match(ACTION_LINE_RE);
    if (action) actions.push({ value: action[1], line: idx + 1 });
    if (/조치/.test(section) && raw.includes('제도개선')) improvement = true;
  });

  if (decisions) {
    for (const [id, d] of Object.entries(decisions.쟁점)) {
      const found = verdicts.get(id) || [];
      if (d.처리 !== '본안') {
        if (found.length) issues.push(`[${id}] 처리가 "${d.처리}"인 쟁점에 「최종 판정」 줄이 있음(${found.map((v) => v.line).join(', ')}번째 줄)`);
        continue;
      }
      if (!found.length) { issues.push(`[${id}] 「최종 판정: …」 줄이 없음(Ⅳ의 [${id}] 끝에 쓰세요)`); continue; }
      if (found.length > 1) { issues.push(`[${id}] 「최종 판정: …」 줄이 ${found.length}개(${found.map((v) => v.line).join(', ')}번째 줄)`); continue; }
      const { value, line } = found[0];
      if (value === HOLD) {
        if (held.has(id)) notes.push(`[${id}] 지정 방향과 자료 불일치로 판정을 보류함(${line}번째 줄). 조사관이 확인한 뒤 결정을 고치거나 보강하세요.`);
        else issues.push(`[${id}] 최종 판정 "보류"는 「${MISMATCH_TAG}」를 표시한 쟁점에만 씀(${line}번째 줄)`);
      } else if (!VERDICTS.includes(value)) {
        issues.push(`[${id}] 최종 판정 "${value}" 은(는) 정해진 값이 아님(${line}번째 줄, ${VERDICTS.join(' / ')} / 보류)`);
      } else if (held.has(id)) {
        issues.push(`[${id}] 지정 방향과 자료 불일치를 표시했는데 판정 "${value}"를 냄(${line}번째 줄). 「최종 판정: 보류」로 쓰세요`);
      } else if (value !== d.결론) {
        issues.push(`[${id}] 최종 판정 "${value}" 이(가) 조사관 지정 "${d.결론}" 과(와) 다름(${line}번째 줄)`);
      }
    }
    for (const [id, found] of verdicts) {
      if (!(id in decisions.쟁점)) issues.push(`[${id}] 결정 파일에 없는 쟁점의 최종 판정(${found.map((v) => v.line).join(', ')}번째 줄)`);
    }
    for (const line of orphanVerdicts) issues.push(`${line}번째 줄: 어느 쟁점의 「최종 판정」인지 알 수 없음(#### [I1] 제목 아래에 쓰세요)`);
    if (!actions.length) issues.push(`「조치 방향: …」 줄이 없음(Ⅴ 첫 줄에 「조치 방향: ${decisions.전체_조치}」)`);
    for (const { value, line } of actions) {
      if (value !== decisions.전체_조치) issues.push(`조치 방향 "${value}" 이(가) 조사관 지정 "${decisions.전체_조치}" 과(와) 다름(${line}번째 줄)`);
    }
    if (decisions.제도개선_권고 === true && !improvement) issues.push('제도개선 권고 병행으로 지정했는데 Ⅴ. 조치사항에 제도개선 권고가 없음');
  }
  if (!citeCount) notes.push('초안에서 근거 번호 인용([S001], [신고-S001] 등)을 찾지 못했습니다.');
  return { issues, notes, lines: lines.length, citeCount, quoteCount, dateCount };
}

function loadDecisions(file) {
  const text = readUtf8(file, '결정 파일');
  let dec;
  try {
    dec = JSON.parse(text);
  } catch (err) {
    throw new UsageError(`"${file}" 이 JSON 형식이 아닙니다(${err.message}). gate.mjs 로 먼저 검사하세요.`);
  }
  const ok = dec && typeof dec === 'object' && dec.쟁점 && typeof dec.쟁점 === 'object' && !Array.isArray(dec.쟁점)
    && Object.values(dec.쟁점).every((d) => d && typeof d === 'object');
  if (!ok) throw new UsageError(`"${file}" 의 형식이 결정 파일과 다릅니다. gate.mjs 로 먼저 검사하세요.`);
  return dec;
}

function parseArgs(argv) {
  const opts = { src: [], decisions: '', files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--src' || arg === '--decisions') {
      if (i + 1 >= argv.length) return { error: true };
      if (arg === '--src') opts.src.push(argv[++i]);
      else opts.decisions = argv[++i];
    } else if (arg.startsWith('-')) return { error: true };
    else opts.files.push(arg);
  }
  if (!opts.help && (!opts.src.length || opts.files.length !== 1)) return { error: true };
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); return 0; }
  if (opts.error) { console.error(USAGE); return 2; }
  let loaded;
  let decisions = null;
  let draft;
  try {
    loaded = loadSources(opts.src);
    if (opts.decisions) decisions = loadDecisions(opts.decisions);
    draft = readUtf8(opts.files[0], '초안');
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`오류: ${err.message}`);
    return 2;
  }
  const result = checkDraft(draft, loaded, decisions);
  const srcInfo = [...loaded.sources].map(([prefix, s]) => `${prefixName(prefix)} ${s.lines.size}줄`).join(', ');
  console.log(`대조 완료: 원문 ${loaded.sources.size}건(${srcInfo}), 초안 ${result.lines}줄, 인용 ${result.citeCount}개, 지적 ${result.issues.length}건`);
  for (const msg of result.issues) console.log(`- ${msg}`);
  for (const msg of result.notes) console.log(`[참고] ${msg}`);
  console.log('[참고] 인원·금액·횟수·시각·이름과 문장의 뜻(부인을 인정으로 쓴 것 등)은 대조하지 않습니다. 사람이 확인하세요.');
  if (result.issues.length) return 1;
  console.log(`[OK] 근거 번호 ${result.citeCount}개 · 큰따옴표 인용문 ${result.quoteCount}개 · 연월일 날짜 ${result.dateCount}개를 원문에서 찾음`
    + (decisions ? ' · 최종 판정과 조치 방향이 조사관 결정과 같음' : ''));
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
