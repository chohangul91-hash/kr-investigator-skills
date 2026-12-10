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

export function indexSentences(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // 단일·목록·범위([S001-S003]) 표기 모두에서 최대 번호를 읽어 다음 번호부터 이어서 부여한다
  let n = 0;
  for (const blk of clean.matchAll(ANY_CITE_BLOCK_RE)) {
    for (const numMatch of blk[0].matchAll(/\d+/g)) {
      const val = Number(numMatch[0]);
      if (val > n) n = val;
    }
  }

  const lines = clean.split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inFrontmatter = lines[0]?.trim() === '---';

  return lines.map((line, idx) => {
    const trimmed = line.trim();
    if (inFrontmatter) {
      if (idx > 0 && trimmed === '---') inFrontmatter = false;
      return line;
    }
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && /^(`{3,}|~{3,})[ \t]*$/.test(trimmed)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      return line;
    }
    if (
      inFence ||
      !trimmed ||
      /^#{1,6}\s/.test(trimmed) ||
      /^\|/.test(trimmed) ||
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
  const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = clean.split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let inFrontmatter = lines[0]?.trim() === '---';

  return lines.map((line, idx) => {
    const trimmed = line.trim();
    if (inFrontmatter) {
      if (idx > 0 && trimmed === '---') inFrontmatter = false;
      return line;
    }
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
        fenceLen = fenceMatch[1].length;
      } else if (fenceMatch[1][0] === fenceChar && fenceMatch[1].length >= fenceLen && /^(`{3,}|~{3,})[ \t]*$/.test(trimmed)) {
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
      return line;
    }
    if (inFence) return line;
    return line.replace(LINE_CITE_RE, '$1').replace(INLINE_CITE_RE, '');
  }).join('\n');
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
    input = file ? fs.readFileSync(file, 'utf8') : fs.readFileSync(0, 'utf8');
  } catch (err) {
    console.error(`파일을 읽지 못했습니다: ${err.message}`);
    process.exit(2);
  }
  process.stdout.write(mode === 'index' ? indexSentences(input) : stripSentenceIds(input));
}
