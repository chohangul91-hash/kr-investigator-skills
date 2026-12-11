#!/usr/bin/env node
// 원문 줄 단위 색인([S001]) 부여 및 최종 출력본 색인 제거 CLI (외부 패키지 없음, Node 18+)
// 사용법:
//   node index_sentences.mjs index [파일]
//   node index_sentences.mjs strip [파일]
import fs from 'node:fs';
import path from 'node:path';
import tty from 'node:tty';
import { fileURLToPath } from 'node:url';

const CITE_TOKEN = String.raw`\[S\d+(?:[ \t]*[,~\-–][ \t]*S?\d+)*\]`;
const EXISTING_LINE_CITE_RE = new RegExp(`^[ \\t]*${CITE_TOKEN}`);
const LINE_CITE_RE = new RegExp(`^([ \\t]*)${CITE_TOKEN}[ \\t]?`, 'gm');
const INLINE_CITE_RE = new RegExp(`[ \\t]*${CITE_TOKEN}`, 'g');
const ANY_CITE_BLOCK_RE = new RegExp(CITE_TOKEN, 'g');

// 구분선(---, ***, ___) 줄은 근거 문장이 아니므로 색인하지 않는다
const THEMATIC_BREAK_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
// YAML 머리말 안에 올 수 있는 줄: 빈 줄, 들여쓴 줄, 목록, 주석, "키: 값"
const YAML_LINE_RE = /^(?:\s*|\s+\S.*|-(?:\s.*)?|#.*|[\w가-힣][\w가-힣 .-]*:(?:\s.*)?)$/;

function normalize(text) {
  return String(text || '').replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

// 첫 줄 '---' 뒤에 "키: 값" 형태 줄만 이어지다 '---'로 닫힐 때만 YAML 머리말로 본다.
// 닫는 줄이 없거나 사이에 일반 문장이 있으면 머리말이 아니다(문서 전체가 색인에서 빠지지 않게)
function frontmatterEnd(lines) {
  if (lines[0]?.trim() !== '---') return -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') return i;
    if (!YAML_LINE_RE.test(lines[i])) return -1;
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
    const trimmed = lines[i].trim();
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
        fenceStart = i + 1;
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && /^(`{3,}|~{3,})[ \t]*$/.test(trimmed)) {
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

export function indexSentences(text) {
  const clean = normalize(text);
  // 단일·목록·범위([S001-S003]) 표기 모두에서 최대 번호를 읽어 다음 번호부터 이어서 부여한다
  let n = 0;
  for (const blk of clean.matchAll(ANY_CITE_BLOCK_RE)) {
    for (const numMatch of blk[0].matchAll(/\d+/g)) {
      const val = Number(numMatch[0]);
      if (val > n) n = val;
    }
  }

  const lines = clean.split('\n');
  const { kinds } = classifyLines(lines);
  return lines.map((line, idx) => {
    if (kinds[idx] !== 'body') return line;
    const trimmed = line.trim();
    if (
      !trimmed ||
      /^#{1,6}\s/.test(trimmed) ||
      /^\|/.test(trimmed) ||
      THEMATIC_BREAK_RE.test(trimmed) ||
      EXISTING_LINE_CITE_RE.test(line)
    ) {
      return line;
    }
    n += 1;
    const tag = `[S${String(n).padStart(3, '0')}]`;
    const lead = line.match(/^[ \t]*/)[0];
    return `${lead}${tag} ${line.slice(lead.length)}`;
  }).join('\n');
}

export function stripSentenceIds(text) {
  const lines = normalize(text).split('\n');
  const { kinds } = classifyLines(lines);
  return lines.map((line, idx) => (
    kinds[idx] === 'body' ? line.replace(LINE_CITE_RE, '$1').replace(INLINE_CITE_RE, '') : line
  )).join('\n');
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

if (isDirectRun()) {
  const mode = process.argv[2];
  const file = process.argv[3];
  if (mode === '-h' || mode === '--help') {
    console.log('사용법: node index_sentences.mjs <index|strip> [파일경로]');
    process.exit(0);
  }
  if (process.argv.length > 4 || !mode || !['index', 'strip'].includes(mode)) {
    console.error('사용법: node index_sentences.mjs <index|strip> [파일경로]');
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
  process.stdout.write(mode === 'index' ? indexSentences(input) : stripSentenceIds(input));
  const fenceLine = unclosedFenceLine(input);
  if (fenceLine) {
    const what = mode === 'index' ? '색인을 붙이지 않았습니다' : '색인을 지우지 않았습니다';
    console.error(`경고: ${fenceLine}번째 줄에서 시작한 코드 블록(\`\`\`)이 닫히지 않아 그 뒤 줄에는 ${what}. 원문을 확인하세요.`);
  }
}
