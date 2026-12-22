#!/usr/bin/env node
// 문답조서 질문지 자동 점검 CLI (외부 패키지 없음, Node 18+)
// 사용법: node lint_qa.mjs <파일경로>  또는  cat draft.md | node lint_qa.mjs
import fs from 'node:fs';
import path from 'node:path';
import tty from 'node:tty';
import { fileURLToPath } from 'node:url';

// 잘못·부당함 등 결론을 전제하는 표현은 인정·부인 병기 여부와 무관하게 원문에서 먼저 차단한다
const PREMISE_LEADING_RE = /(잘못(?:을)?\s*인정|잘못(?:했|한\s*것)|부당하(?:게|지\s*않)|심각한\s*문제|당연히|명백히|부적절하지\s*않|갑질|가해(?:자|\s*행위)|비위\s*(?:행위|사실)|일삼(?:은|았|으셨|고|는)|저지른|저질렀)/;
// 종결 어미 기반 유도 표현은 중립적 인정·부인 병기 구간을 제외한 뒤 검사한다
const ENDING_LEADING_RE = /(인정하(?:시|십니)?(?:죠|지요|나요|잖아요)|(?:맞|않|아니)(?:죠|지요|잖아요)|(?:셨|었|았|했|였)잖아요|(?:한|하신|던진|보낸|말한)\s*(?:것이|것|거)\s*맞(?:습니까|나요|죠)|지\s*않(?:았|으셨|으시)?(?:습니까|나요|죠)|아니(?:었|겠)?습니까|아니겠(?:나요|죠)|아닙니까|아닌가요)/;
// 부인할 길을 함께 묻지 않은 「인정합니까?」, 부인·거짓말을 이미 정해 놓고 묻는 말, 사실이 아니라 생각을 묻는 말
const ADMIT_ONLY_RE = /인정(?:합니까|하십니까|하세요|하시겠습니까)/;
const PRESSING_RE = /(?:왜|계속(?:해서)?)\s*(?:그렇게\s*)?부인(?:만\s*)?(?:합니까|하(?:십니까|시나요|나요|세요|는|시는))|거짓말을?\s*(?:한|하신|하는|하시는)\s*(?:것(?!이?라)|이유|까닭|경위)/;
const OPINION_RE = /어떻게\s*생각(?:합니까|하(?:십니까|시나요|나요|세요|시는지|는지))/;
// 발언 인용부호(큰따옴표·작은따옴표·겹낫표·홑낫표) 단일 정의: 마스킹·출처·1문장 전제·2문장 전제가 같은 집합을 본다
const ANY_QUOTE_PAT = String.raw`(?:["“][^"“”\n]{2,}["”]|['‘][^'‘’\n]{2,}['’]|『[^『』\n]{2,}』|「[^「」\n]{2,}」)`;
const CLOSE_EMPH_PAT = '(?:(?:\\*+|_+|~~|`)[ \\t]*){0,4}';
const CLOSE_EMPH_PREFIX_RE = /^(?:(?:\*+|_+|~~|`)[ \t]*){1,4}/;
const PREMISE_ACT_NOUN = String.raw`(?:말(?:씀)?|발언|표현|행동|행위|태도|지시|요구|연락|메시지|문자)`;
const PREMISE_WHY_VERB = String.raw`(?:했|하였|하셨|하십|보냈|보내셨|보내|전송|적었|적으셨|말했|말하였|말씀하|지시했|지시하|소리쳤|소리치|외쳤|외치|지른|질렀|지르셨|지르신)`;
const PREMISE_REASON_VERB = String.raw`(?:하게\s*된|한|했던|하신|하셨던|보내게\s*된|보낸|보내신|적은|적으신|소리친|소리치신|외친|외치신|지른|지르신|말한|말씀하신)`;
// 인용한 말을 실제로 했다고 정해 놓고 이유를 묻는 질문: 「"나가라"라고 말하게 된 이유는?」·「왜 "나가라"라고 말하였습니까?」. 들은 말·진술 내용·본인 요청 경위는 제외
const QUOTE_PREMISE_RE = new RegExp(
  `${ANY_QUOTE_PAT}${CLOSE_EMPH_PAT}\\s*(?:이?라고|이?라는|고|는)\\s*(?:(?!들[은었]|진술|주장|신고|기재|답변|적[은힌]|요청|문의|질문|항의)[^.?？!\\n"“”『』「」]){0,20}?${PREMISE_REASON_VERB}\\s*(?:특별한\\s*|구체적인\\s*)?(?:이유|경위|까닭|목적|의도)`
);
const QUOTE_WHY_PREMISE_RE = new RegExp(
  `(?:왜\\s*[^.?？!\\n]{0,40}${ANY_QUOTE_PAT}${CLOSE_EMPH_PAT}\\s*(?:이?라고|이?라는|고|는)\\s*(?:(?!들[은었]|진술|주장|신고|기재|답변|적[은힌]|요청|문의|질문|항의)[^.?？!\\n"“”『』「」]){0,20}?${PREMISE_WHY_VERB}`
  + `|${ANY_QUOTE_PAT}${CLOSE_EMPH_PAT}\\s*(?:이?라고|이?라는|고|는)\\s*(?:(?!들[은었]|진술|주장|신고|기재|답변|적[은힌]|요청|문의|질문|항의)[^.?？!\\n"“”『』「」]){0,20}?왜\\s*[^.?？!\\n]{0,20}?${PREMISE_WHY_VERB})`
);
// 인용부호 없이도 혐의 행위(폭언·고성·심부름·투척)를 사실로 전제한 채 「왜 …했습니까?」로 추궁하는 질문
const UNQUOTED_PREMISE_WHY_RE = /왜\s*(?:[^.?？!\n]{0,40}?)(?:소리(?:쳤|치셨)|고성[을를]?\s*(?:질렀|지르셨)|폭언(?:[을를](?:\s*일삼)?)?\s*(?:했|하였|하셨)|욕설[을를]?\s*(?:했|하였|하셨)|사적\s*(?:심부름|업무)[을를]?\s*(?:시켰|시키셨|지시)|심부름[을를]?\s*(?:시켰|시키셨|지시)|집어\s*(?:던졌|던지셨)|내(?:던졌|던지셨)|(?:[을를]\s*)(?:던졌|던지셨))/;
// 두 문장으로 나뉘었으나 일방 진술·신고서만으로 발언·지시·메시지를 전제해 이유를 추궁하는 질문
const TWO_SENT_PREMISE_RE = new RegExp(
  `(?:신고서|진술서|참고인|진술)[^.?？!\\n]{0,60}${ANY_QUOTE_PAT}[^.?？!\\n]{0,60}[.?？!]\\s*`
  + `(?:왜\\s*(?:그런|그러한|해당|그)\\s*${PREMISE_ACT_NOUN}[을를]?\\s*${PREMISE_WHY_VERB}`
  + `|(?:그런|그러한|해당|그)\\s*${PREMISE_ACT_NOUN}[을를]?\\s*${PREMISE_REASON_VERB}\\s*(?:특별한\\s*|구체적인\\s*)?(?:이유|경위|까닭|목적|의도))`
);
const KO_DATE_DOT_RE = /(?<!\d)(\d{1,4})\.[ \t]*(\d{1,2})\.(?:[ \t]*(\d{1,2})\.)?/g;
// 날짜 점(.)을 슬래시(/)로 1:1 치환해 문자열 길이를 보존함으로써 인덱스 오프셋 드리프트를 원천 차단한다
const maskKoDateDots = (s) => s.replace(KO_DATE_DOT_RE, (m) => m.replace(/\./g, '/'));
// 보이지 않는 제어문자(Unicode Cf)·한글 채움문자·변이 선택자(VS)·결합문자(CGJ) (갑\u200b질 우회 차단)
const ZERO_WIDTH_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\p{Cf}\u034F\u115F\u1160\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;
const UNICODE_HSPACE_RE = /[\p{Zs}]/gu;
// 의문사가 없는 예·아니요 질문을 「~죠?」「~지요?」「~아니에요?」로 맺으면 확인을 구하는 유도로 본다
// (「참석하셨는지요?」「괜찮으신지요?」 같은 간접 의문은 제외)
const TAG_ENDING_RE = /[가-힣]{0,2}(?:죠|(?<![는은인던신])지요|잖아요|아니에요|아녜요|아니야|아닌가요)(?=\s*(?:[?？.!]|$))/;
// 의문사가 둘 이상이면 한 문항에 사실 여러 개를 묻는 묶음 질문으로 본다(물음표가 하나여도).
// 「왜곡」「무엇보다」「누구나」「언제든」처럼 의문사가 아닌 낱말 속 글자는 세지 않는다
const INTERROGATIVE_RE = /언제(?![나든])|어디(?!까지나|든)|누구(?![나든])|(?<![가-힣])누가(?![가-힣])|무엇(?!보다|이든|이나)|(?<![가-힣])왜(?:(?![가-힣])|(?=요|인지|냐고))|어떻게(?!든)|몇\s*(?:시|명|번|회)/g;
// 「~죠?」 유도 판정에서 열린 질문(어디에 계셨죠?)을 빼기 위한 넓은 의문사 목록
const OPEN_QUESTION_RE = /언제(?![나든])|어디(?!까지나|든)|누구(?![나든])|(?<![가-힣])누가(?![가-힣])|무엇(?!보다|이든|이나)|(?<![가-힣])왜(?:(?![가-힣])|(?=요|인지|냐고))|어떻게(?!든)|어떤|어느|무슨|얼마|몇/;
// 줄바꿈: CRLF·CR 과 유니코드 줄 구분 문자(U+2028·U+2029·U+0085, 워드·PDF 복사본에 섞임)를 모두 한 줄 끝으로 본다
const LINE_BREAK_RE = /\r\n?|[\u2028\u2029\u0085]/g;
const FW_NUM_RE = /[０-９．（）]/g;
const FORMAT_PREFIX_RE = /^[ \t]*(?:[-*][ \t]+|#{1,6}[ \t]+|\*\*)/;
const ANSWER_LINE_PAT = String.raw`[ \t]*(?:[-*][ \t]+)?(?:\*\*|__)?(?:답변|답|A)(?:\*\*|__)?\s*[：:]`;
const ANSWER_LINE_RE = new RegExp(`(?:^|\\n)${ANSWER_LINE_PAT}`, 'i');
const ANSWER_LINE_START_RE = new RegExp(`^${ANSWER_LINE_PAT}`, 'i');
// 인정·부인, 맞음·아님 등 양쪽 선택지를 나란히 묻는 중립 구간
const ASK_END = String.raw`(?:합니까|하(?:십니까|시나요|나요|세요|시겠습니까|시|십니|십)?)`;
const ASK_OR = String.raw`[\s,，·/]+(?:(?:또는|아니면|혹은)\s*)?`;
const DENY_FACT = String.raw`(?:아닙니까|없습니까|그렇지\s*않(?:습니까|으십니까|으시나요|나요|은가요)|인정하지\s*않(?:습니까|으십니까|으시나요|나요|은가요)|사실이\s*아닙니까|사실과\s*다(?:릅니까|르십니까|르나요|른가요|르세요))`;
const NEUTRAL_ADMIT_DENY_SPAN_RE = new RegExp(
  `인정${ASK_END}${ASK_OR}(?:부인${ASK_END}|${DENY_FACT})`
  + `|부인${ASK_END}${ASK_OR}인정${ASK_END}`
  + `|(?:맞습니까|사실입니까|있습니까)${ASK_OR}${DENY_FACT}`
  + `|${DENY_FACT}${ASK_OR}(?:맞습니까|사실입니까|있습니까|인정${ASK_END})`,
  'g'
);
const EMOTION_RE = /(기분이\s*어땠|심정이\s*어땠|생생하게\s*묘사|표정이\s*얼마나|얼마나\s*화|마음이\s*어땠|느낌을\s*자세히|(?:기분|심정|감정|느낌|마음)\s*(?:은|는|이|가)?\s*(?:어떠|어땠|어떻)|얼마나\s*(?:무서|두려|힘들|괴로|억울|불쾌|수치))/;
const DOUBLE_QUOTE_SPAN_RE = /"(?=[^"\n]{2,}")([^"“”\n]*(?:“[^“”\n]*”[^"“”\n]*)*)"|“([^“”\n]{2,})”|"([^"“”\n]{2,})”|“([^"“”\n]{2,})"/g;
// 약식 연도('26. 9. 18. / ‘26. 9. 18.)와 영문 축약(don't)의 아포스트로피는 작은따옴표 짝짓기에서 제외한다
const APOSTROPHE_RE = /(?<![A-Za-z0-9가-힣])['‘’](?=\d{2}[ \t]*[.년/-])|(?<=[A-Za-z])['‘’](?=[A-Za-z])/g;
// 작은따옴표(혼합 포함)·겹낫표·홑낫표 인용 발언은 조직명('운영지원팀')·법령명(「근로기준법」)과 구분해 발언 동사·인용 조사가 뒤따를 때 검사한다
const SINGLE_QUOTE_SPAN_RE = /['‘]([^'‘’\n]{2,})['’]|『([^『』\n]{2,})』|「([^「」\n]{2,})」/g;
const DOC_LAW_NAME_RE = /(?:규정|규칙|법률?|시행령|시행규칙|조례|지침|내규|세칙|요강|준칙|강령|예규|훈령|고시|매뉴얼|지침서|보고서|계획서|신고서|진술서|확인서|조서|소명서|의견서|경위서|결과서|통지서|요구서|요청서|결정서|처분서|계약서|협약서|각서|서약서|공문|회의록|녹취록|대조표|편람|안내서|기준)$/;
const NON_SPEECH_PRED_RE = /^[ \t]*(?:판단|규정|정의|분류|평가|해석|볼[ \t]*수|보[았인]|본다|여[겨기]|불[리려]|칭[하해]|명명|일컫|간주|인식|지칭)/;
const NON_SPEECH_NOUN_RE = /^[ \t]*(?:쟁점|요건|개념|유형|사유|항목|제목|명칭|기준|원칙|행위|용어|표현은|분류|범주|정의|규정|조항|혐의|의혹|문제|사안|사건|단어)/;
const SPEECH_VERB_RE = /(?:말|발언|소리|고성|폭언|지시|외치|외쳤|외치신|외치셨|욕(?:했|한|하|설)|따졌|따진|따지|다그쳤|다그친|다그치|윽박질렀|윽박지른|윽박지르|꾸짖었|꾸짖은|꾸짖으|답변|답했|답하|진술|주장|적시|전했|전한|전하|물었|물은|물으|요구|언급|표현|보냈|보낸|보내신|보내셨|적었|적은|적으신|적으셨|협박|비난|모욕|질책|호통|통보|기재|적혀|적힌|반박|해명|부인|인정|확인|들었|들은|들으|질렀|지른|지르신|지르셨|문자|메시지|연락|했|하였|하신|하셨|하십|하세요|하시|함|한다(?=[ \t,.]|$))/;
const SPEECH_NOUN_RE = /^[ \t]*(?:말|발언|소리|고성|폭언|지시|요구|연락|메시지|문자|표현|문구|내용|진술|답변|주장|취지|협박|언급|통보)/;
const SEPARATE_CLAUSE_RE = /(?:[.?!。]\s*|\n|(?:^|[\s,])(?:또|또한|별도로|그\s*밖에도|추가로|한편|이어서|그리고\s*(?:다른|별도|이후)))/;
const ALL_QUOTES_RE = /"(?:[^"“”\n]*(?:“[^“”\n]*”[^"“”\n]*)*)"|“[^“”\n]*”|"[^"“”\n]*”|“[^"“”\n]*"|['‘][^'‘’\n]*['’]|『[^『』\n]*』|「([^「」\n]*)」/g;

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

function findTagLeading(text) {
  const masked = maskKoDateDots(text);
  for (const sent of masked.split(/[.?!？。\n]+/)) {
    const s = sent.trim();
    if (!s || OPEN_QUESTION_RE.test(s)) continue;
    const hit = s.match(TAG_ENDING_RE);
    if (hit) return hit;
  }
  return null;
}

function maskNonDocQuotes(text, replacement) {
  return text.replace(ALL_QUOTES_RE, (m, gCorner) => (
    gCorner !== undefined && DOC_LAW_NAME_RE.test(gCorner.trim()) ? m : replacement
  ));
}

function findSpeechQuoteSpans(text) {
  const spans = [];
  const maskedDbl = text.replace(DOUBLE_QUOTE_SPAN_RE, (m, g1, g2, g3, g4, offset) => {
    spans.push({ inner: g1 ?? g2 ?? g3 ?? g4, start: offset, end: offset + m.length });
    return ' '.repeat(m.length);
  });
  for (const m of maskedDbl.matchAll(SINGLE_QUOTE_SPAN_RE)) {
    const inner = m[1] ?? m[2] ?? m[3];
    if (m[3] !== undefined && DOC_LAW_NAME_RE.test(inner.trim())) continue;
    const end = m.index + m[0].length;
    const after = maskedDbl.slice(end, end + 44).split(/[.?!。\n]/)[0].replace(CLOSE_EMPH_PREFIX_RE, '');
    const p = after.match(/^[ \t]*(이?라고|이?라(?:며|면서)|이?라는|이?라(?=[ \t,])|(?:며|면서)(?=[ \t,.]|$)|하고(?=[ \t,])|고(?=[ \t,])|는(?=[ \t]))/);
    if (!p) continue;
    const particle = p[1];
    const restTrim = after.slice(p[0].length).replace(/^[ \t,]+/, '');
    let ok = false;
    if (/^이?라(?:며|면서)$|^(?:며|면서)$/.test(particle)) {
      ok = true;
    } else if (/^이?라고$/.test(particle)) {
      ok = !NON_SPEECH_PRED_RE.test(restTrim);
    } else if (/^이?라는$/.test(particle)) {
      ok = !NON_SPEECH_NOUN_RE.test(restTrim);
    } else if (/^(?:이?라|하고|고)$/.test(particle)) {
      ok = !NON_SPEECH_PRED_RE.test(restTrim) && SPEECH_VERB_RE.test(restTrim);
    } else if (particle === '는') {
      ok = SPEECH_NOUN_RE.test(restTrim);
    }
    if (ok) spans.push({ inner, start: m.index, end });
  }
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

function hasMissingQuoteSource(qBodyNoApos, unquoted) {
  const spans = findSpeechQuoteSpans(qBodyNoApos);
  if (!spans.length) return false;
  if (!SOURCE_RE.test(unquoted)) return true;
  if (spans.length < 2) return false;
  for (let i = 1; i < spans.length; i += 1) {
    const prev = spans[i - 1];
    const cur = spans[i];
    const betweenRaw = qBodyNoApos.slice(prev.end, cur.start);
    const betweenNoDate = maskKoDateDots(betweenRaw);
    if (!SEPARATE_CLAUSE_RE.test(betweenNoDate)) continue;
    if (spans.slice(0, i).some((s) => s.inner.trim() === cur.inner.trim())) continue;
    const sepMatches = [...betweenNoDate.matchAll(new RegExp(SEPARATE_CLAUSE_RE.source, 'g'))];
    const lastSep = sepMatches[sepMatches.length - 1];
    const afterClauseStart = prev.end + (lastSep ? lastSep.index + lastSep[0].length : 0);
    const nextStop = maskKoDateDots(qBodyNoApos.slice(cur.end)).search(/[.?!。\n]/);
    const clauseEnd = nextStop >= 0 ? cur.end + nextStop : qBodyNoApos.length;
    const clauseUnquoted = maskNonDocQuotes(qBodyNoApos.slice(afterClauseStart, clauseEnd), ' ');
    if (!SOURCE_RE.test(clauseUnquoted)) return true;
  }
  return false;
}
// 출처 표현: 자료 이름만 있으면 출처로 보지 않는다("메신저로 보낸"은 수단이지 출처가 아님).
// - 문서형 자료(신고서·녹취록·캡처 등): 「녹취록에」「신고서에는」「회의록에서는」「녹취록의 내용」처럼 자료 안의 내용을 가리키는 표현이면 출처
// - 수단형 자료(메신저·문자 등): 「메신저에 "…"라고 보냈습니까」는 행위 수단일 수 있어 「~에 따르면」「~에는」 같은 표현이 있어야 출처
const DOC_SRC = String.raw`(?:신고서|진술서|소명서|확인서|경위서|문답조서|조서|녹취록?|회의록|캡처|공문|첨부\s*\d*|조사\s*자료|관련\s*기록|기록|자료|진술)`;
const MEDIA_SRC = String.raw`(?:메신저|문자(?:\s*메시지)?|카카오톡|이메일|영상|사진)`;
const DOC_SRC_TAIL = String.raw`(?:에(?:는|서는|서|도)?|상(?:\s|으로)|[을를]\s*보면|의\s*(?:내용|발언|기재|진술))`;
const MEDIA_SRC_TAIL = String.raw`(?:에\s*(?:따르면|의하면|기재된|기재되어|적힌|나온|첨부된)|에(?:는|서는)|에서\s*(?:확인|보면|나온)|[을를]\s*보면|상(?:\s|으로))`;
const SUBMITTED_SRC = String.raw`제출된\s*(?:신고서|진술서|소명서|확인서|경위서|문답조서|조서|녹취록?|회의록|캡처|공문|첨부\s*\d*|조사\s*자료|관련\s*기록|기록|자료|증거|메신저|문자|카카오톡|이메일|영상|사진)`;
const SRC_CLOSE = '(?:[」』"\'”’]|\\*{1,2}|_{1,2}|`){0,2}';
const SOURCE_RE = new RegExp(`${DOC_SRC}${SRC_CLOSE}\\s*${DOC_SRC_TAIL}|${MEDIA_SRC}${SRC_CLOSE}\\s*${MEDIA_SRC_TAIL}|${SUBMITTED_SRC}`);
// 2문장 전제 질문 예외: 객관 증거 출처일 때만 허용("메신저로 보냈다" 같은 행위 수단은 제외)
const OBJ_EVIDENCE_RE = new RegExp(`(?:녹취록?|캡처|영상|공문|제출된\\s*메신저|메신저\\s*(?:캡처|대화|내역|기록|자료)|메신저${SRC_CLOSE}\\s*${MEDIA_SRC_TAIL})`);
const Q_NUM_PAT = String.raw`\d+(?:\s*[-–의]\s*\d+)?`;
const Q_SPLIT_RE = new RegExp(`\\n(?=[ \\t]*(?:[-*][ \\t]+|#{1,6}[ \\t]+)?(?:\\*\\*)?(?:문|질문|Q)\\s*${Q_NUM_PAT}\\s*[.)：:])`, 'i');
const Q_HEAD_RE = new RegExp(`^[ \\t]*(?:[-*][ \\t]+|#{1,6}[ \\t]+)?(?:\\*\\*)?(?:문|질문|Q)\\s*(${Q_NUM_PAT})\\s*[.)：:](?:\\*\\*)?[ \\t]*([\\s\\S]*)`, 'i');
const Q_LINE_RE = new RegExp(`^[ \\t]*(?:[-*][ \\t]+|#{1,6}[ \\t]+)?(?:\\*\\*)?(?:문|질문|Q)\\s*${Q_NUM_PAT}\\s*[.)：:]`, 'i');
// 문항처럼 썼지만 「문 N.」 형식이 아닌 줄(「문 2 귀하는…」「문항 2.」「문: …」「(문 2)」「추가 질문: …」).
// 본문의 언급(「문 1에서 말한」「문 3의 답변」)은 번호 바로 뒤에 조사가 붙으므로 걸리지 않는다
const Q_SUSPECT_RE = /^[ \t]*(?:[-*][ \t]+|#{1,6}[ \t]+)?(?:\*\*|__)?[(（[【〔]?[ \t]*(?:(?:추가[ \t]*|보충[ \t]*)?(?:문항|질문|문)[ \t]*\d+(?=[ \t]*(?:[)）\]】〕,，、·]|[ \t]\S|\*\*|__|$))|(?:추가[ \t]*|보충[ \t]*)?(?:질문|문)[ \t]*[:：]|(?:추가|보충)[ \t]*(?:질문|문항)[ \t]*[:：]?[ \t]*\S|문항[ \t]*\d+[ \t]*[.:：])/;
const MAX_Q_LEN = 180;
const MIN_Q_PER_ISSUE = 3;
const MAX_Q_PER_ISSUE = 6;

// 문항으로 읽지 못해 점검에서 빠지는 질문 줄. 이런 줄은 앞 문항의 답란에 묻혀 [OK] 로 보이므로 반드시 알린다
//  - 문항처럼 쓴 줄(Q_SUSPECT_RE)
//  - 답란(「답 :」)이 있는데 그 앞에 문항 머리가 없는 줄: 번호 목록(「2) …」「② …」)으로 쓴 질문
function findUnreadQuestions(text) {
  const found = new Map();
  const add = (idx, line) => found.set(idx, line.trim().slice(0, 30));
  let open = false; // 문항 머리를 읽었고 아직 답란이 나오지 않음
  let last = null; // 답란 바로 앞의 본문 줄
  text.split('\n').forEach((line, idx) => {
    if (!line.trim()) return;
    if (Q_LINE_RE.test(line)) { open = true; last = null; return; }
    if (ANSWER_LINE_START_RE.test(line)) {
      if (!open && last && !/^[ \t]*#{1,6}[ \t]/.test(last.line)) add(last.idx, last.line);
      open = false;
      last = null;
      return;
    }
    if (Q_SUSPECT_RE.test(line)) { add(idx, line); open = true; last = null; return; }
    last = { idx, line };
  });
  return [...found].sort((a, b) => a[0] - b[0]).map(([idx, found30]) => ({ line: idx + 1, text: found30 }));
}

export function lintQA(text) {
  const rawClean = String(text || '').replace(/^\uFEFF/, '').replace(LINE_BREAK_RE, '\n').normalize('NFC');
  const issues = [];
  ZERO_WIDTH_RE.lastIndex = 0;
  if (ZERO_WIDTH_RE.test(rawClean)) {
    issues.push('문서에 보이지 않는 제어문자(제로폭·양방향 문자·제어문자 등)가 들어 있습니다 — 복사·붙여넣기 혼입이나 점검 우회 여부를 확인하세요.');
  }
  const clean = rawClean.replace(ZERO_WIDTH_RE, '').replace(UNICODE_HSPACE_RE, ' ')
    .replace(FW_NUM_RE, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  for (const { line, text: found } of findUnreadQuestions(clean)) {
    issues.push(`${line}번째 줄: 문항으로 읽지 못한 질문("${found}") — 점검하지 못했습니다. 줄 맨 앞을 "문 N." 형식으로 고치세요.`);
  }
  const blocks = clean.split(Q_SPLIT_RE).filter(Boolean);
  let qCount = 0;
  const seenNums = new Set();

  for (const raw of blocks) {
    const m = raw.match(Q_HEAD_RE);
    if (!m) continue;
    qCount += 1;
    const num = m[1].replace(/\s+/g, '');
    if (seenNums.has(num)) issues.push(`문 ${num}: 문항 번호 중복. 번호를 다시 매기세요.`);
    seenNums.add(num);
    if (FORMAT_PREFIX_RE.test(raw.replace(/^\n+/, ''))) {
      issues.push(`문 ${num}: 문항 앞 서식(굵게·글머리·제목). 줄 맨 앞은 "문 ${num}." 으로 시작하세요.`);
    }
    // 다음 섹션 제목('#') 이전까지만 이 문항 블록으로 본다(다음 섹션의 '답변:'이 앞 문항 답란 누락을 가리지 않게)
    const itemBlock = m[2].split(/(?:^|\n)[ \t]*#{1,6}[ \t]+/)[0];
    if (!ANSWER_LINE_RE.test(itemBlock)) {
      issues.push(`문 ${num}: 다음 줄에 "답 :" 이 없음. 문항마다 답란을 두세요.`);
    }
    // '답 :' 이전의 질문 본문만 추출
    const qBody = itemBlock
      .split(ANSWER_LINE_RE)[0]
      .trim();
    const label = `문 ${num}`;
    if (!qBody) {
      issues.push(`${label}: 질문 본문이 비어 있습니다 — 구체적인 질문 내용을 작성하세요.`);
      continue;
    }
    // 인라인 마크다운 강조(**갑**질 등)를 벗겨 유도·감정·전제 우회를 차단하고, 따옴표 안 인용 원문은 마스킹한다
    const qBodyNoApos = stripInlineMd(qBody).replace(APOSTROPHE_RE, '');
    const unquoted = maskNonDocQuotes(qBodyNoApos, ' "" ');

    // 1. 묶음 질문 검사 (반각 ? 및 전각 ？ 합산 2개 이상 또는 의문사 2종 이상)
    const qMarks = (unquoted.match(/[?？]/g) || []).length;
    const asks = new Set((unquoted.match(INTERROGATIVE_RE) || []).map((w) => w.replace(/\s+/g, '').replace(/^누가$/, '누구')));
    if (qMarks >= 2) {
      issues.push(`${label}: 묶음 질문 의심 (물음표 ${qMarks}개) — 한 문항에 하나의 사실만 묻도록 분리하세요.`);
    } else if (asks.size >= 2) {
      issues.push(`${label}: 묶음 질문 의심 (의문사 ${[...asks].join('·')}). 한 문항에 하나의 사실만 묻도록 분리하세요.`);
    }
    // 2. 유도·평가형 질문 검사 (전제형은 원문 우선 검사, 종결형은 중립 인정·부인 구간 제외 후 검사,
    //    「~죠?」 같은 확인형 종결은 문장 단위로 의문사가 없는 예·아니요 문장일 때만)
    const premiseLead = unquoted.match(PREMISE_LEADING_RE);
    const neutralized = unquoted.replace(NEUTRAL_ADMIT_DENY_SPAN_RE, ' ');
    const endingLead = premiseLead ? null : [ENDING_LEADING_RE, ADMIT_ONLY_RE, PRESSING_RE, OPINION_RE].map((re) => neutralized.match(re)).find(Boolean);
    const tagLead = premiseLead || endingLead ? null : findTagLeading(neutralized);
    const lead = premiseLead || endingLead || tagLead;
    if (lead) {
      issues.push(`${label}: 유도·평가형 표현("${lead[0]}") — 결론을 전제하지 말고 사실·경위를 중립적으로 물으세요.`);
    }
    const qBodyForTwoSent = maskKoDateDots(qBodyNoApos);
    const quotePremise = qBodyNoApos.match(QUOTE_PREMISE_RE)
      || (!OBJ_EVIDENCE_RE.test(unquoted) && (qBodyNoApos.match(QUOTE_WHY_PREMISE_RE) || qBodyForTwoSent.match(TWO_SENT_PREMISE_RE)));
    const unquotedPremise = !quotePremise && !OBJ_EVIDENCE_RE.test(unquoted) && unquoted.match(UNQUOTED_PREMISE_WHY_RE);
    if (quotePremise) {
      issues.push(`${label}: 인용한 말을 했다고 전제한 질문. 그 말을 한 사실이 있는지 먼저 묻고, 이유·경위는 다음 문항으로 나누세요.`);
    } else if (unquotedPremise) {
      issues.push(`${label}: 혐의 행위를 사실로 전제한 질문("${unquotedPremise[0]}"). 행위 사실 여부를 먼저 묻고, 이유·경위는 다음 문항으로 나누세요.`);
    }
    // 3. 감정·묘사 강요 검사
    const emo = unquoted.match(EMOTION_RE);
    if (emo) {
      issues.push(`${label}: 주관적 감정·묘사 유도("${emo[0]}") — 객관적 행위·발언·후속 영향 위주로 고치세요.`);
    }
    // 4. 인용 발언에 출처 누락 검사 (반드시 인용문 바깥에서 출처 확인, 분리 절의 추가 인용도 개별 출처 점검)
    if (hasMissingQuoteSource(qBodyNoApos, unquoted)) {
      issues.push(`${label}: 따옴표 인용 발언에 출처 자료명이 빠져 있음 — "신고서에 따르면", "녹취록에 따르면" 등 출처를 명시하세요.`);
    }
    // 5. 과도한 문항 길이 검사 (qa-rules.md 기준 180자)
    if (qBody.length > MAX_Q_LEN) {
      issues.push(`${label}: 문항이 너무 김 (${qBody.length}자, 권장 ${MAX_Q_LEN}자 이내) — 사실 제시와 질문을 짧게 나누세요.`);
    }
  }

  if (qCount === 0) {
    issues.push('문항 형식("문 1.", "질문 1." 등)을 찾지 못했습니다.');
  } else if (qCount > 30) {
    issues.push(`전체 문항 수가 많음 (${qCount}개) — 핵심 쟁점 중심으로 12~25개 내외로 압축을 권장합니다.`);
  }

  // 6. 쟁점당 문항 수 (qa-rules.md 기준 3~6개): 「#### [I1] …」 제목부터 다음 제목 전까지의 문항을 센다.
  //    6개 초과는 지적, 3개 미만은 참고만 표시(참고인·서면 문답처럼 확인할 사실이 적으면 줄어들 수 있음)
  const notes = [];
  for (const [id, n] of countPerIssue(clean)) {
    if (n > MAX_Q_PER_ISSUE) {
      issues.push(`[${id}] 쟁점 문항 ${n}개 — 권장 ${MIN_Q_PER_ISSUE}~${MAX_Q_PER_ISSUE}개. 핵심 사실 위주로 줄이세요.`);
    } else if (n < MIN_Q_PER_ISSUE) {
      notes.push(`[${id}] 쟁점 문항 ${n}개 — 권장 ${MIN_Q_PER_ISSUE}~${MAX_Q_PER_ISSUE}개. 빠진 확인 사항이 없는지 보세요.`);
    }
  }
  return { count: qCount, issues, notes };
}

function countPerIssue(text) {
  const counts = new Map();
  let current = null;
  for (const line of text.split('\n')) {
    if (Q_LINE_RE.test(line)) {
      if (current) counts.set(current, counts.get(current) + 1);
      continue;
    }
    const heading = line.match(/^[ \t]*#{1,6}[ \t]+(.*)$/);
    if (heading) {
      const id = heading[1].match(/\[(I\d+)\]/);
      current = id ? id[1] : null;
      if (current && !counts.has(current)) counts.set(current, 0);
    }
  }
  return counts;
}

// UTF-8이 아닌 입력(CP949 등)을 「문항 형식 없음」으로 오진하지 않도록 엄격하게 디코딩한다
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
  if (process.argv.length > 3) {
    console.error('오류: 파일 경로는 최대 1개만 지정할 수 있습니다. 사용법: node lint_qa.mjs [질문지_파일.md]');
    process.exit(2);
  }
  const arg = process.argv[2];
  if (arg === '-h' || arg === '--help') {
    console.log('사용법: node lint_qa.mjs <질문지_파일.md>  또는  cat draft.md | node lint_qa.mjs');
    process.exit(0);
  }
  if (!arg && tty.isatty(0)) {
    console.error('질문지 파일 경로를 지정하거나 표준 입력(파이프)으로 텍스트를 전달해 주세요.');
    process.exit(2);
  }
  let input;
  try {
    input = readUtf8(arg);
  } catch (err) {
    console.error(err.code === 'KRINV_NOT_UTF8' ? `오류: ${err.message}` : `파일을 읽지 못했습니다: ${err.message}`);
    process.exit(2);
  }
  const res = lintQA(input);
  console.log(`점검 완료: 총 ${res.count}개 문항, 지적 ${res.issues.length}건`);
  if (res.issues.length) {
    for (const item of res.issues) console.log(`- ${item}`);
    process.exitCode = 1;
  } else {
    console.log('[OK] 5대 문항 품질 기준을 모두 통과했습니다.');
  }
  for (const note of res.notes) console.log(`- [참고] ${note}`);
}
