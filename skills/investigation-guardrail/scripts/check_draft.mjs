#!/usr/bin/env node
// 보고서 초안·대조표 원문 대조 CLI (외부 패키지 없음, Node 18+)
// 사용법: node check_draft.mjs --src <색인본.md> [--src <색인본.md> ...] [--reg <규정.md> ...] [--decisions decisions.json] [--strict] <초안.md>
// 점검: 근거 번호 실존 · 큰따옴표/작은따옴표 발언 인용문이 근거 줄(없으면 원문 전체·--reg 규정)에 있는지 · 연월일 날짜가 원문에 있는지
//       · Ⅲ 확인된 사실 줄(굵은 문장·표 데이터 행 포함)의 근거 번호 · 판단 전 구간의 단정 표현 · 보이지 않는 제어문자
//       · --decisions: 쟁점별 「최종 판정:」·「조치 방향:」·제도개선 권고가 조사관 결정과 같은지
//       · [확인 필요](종료 코드에 영향 없음, --strict 이면 1): 수치·시각·연도 없는 날짜·부인↔인정·말한 사람이 근거 줄과 다른 듯한 곳(fact_checks.mjs)
// 종료 코드: 0 통과 · 1 지적 있음(--strict: [확인 필요] 포함) · 2 사용법·파일·인코딩 오류(색인본이 아님, 자료 간 접두어 겹침, 미승인 잠정안 결정 파일 포함)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ZERO_WIDTH_RE, citationTokens, expandCitation, findLookalikeMarkers, lineKinds, normalizeHorizSpace, normalizeText, readIndexedLines, stripZeroWidth, unclosedFenceLine } from './index_sentences.mjs';
import { compareStatement, compareValues, extractValues, lineSpeakers, mergeValues, rolesIn } from './fact_checks.mjs';

// 허용값: evidence-matrix-report/scripts/gate.mjs 와 같아야 한다(tests/run_tests.sh 가 대조)
export const TREATMENTS = ['본안', '부수 사항', '제외'];
export const VERDICTS = ['AI 잠정 의견(조사관 확정 필요)', '인정', '일부 인정', '불인정', '판단유보'];
export const ACTIONS = [
  '쟁점 결론에 따른 잠정안', '중징계 요구', '경징계 요구', '징계·시정 요구', '기각(종결)', '일부 요구 · 일부 기각', '판단유보',
];
const DISCIPLINE_ACTIONS = ['중징계 요구', '경징계 요구', '징계·시정 요구', '일부 요구 · 일부 기각'];
const TOP_KEYS = ['잠정안_허용', '쟁점', '전체_조치', '제도개선_권고'];
const ISSUE_KEYS = ['처리', '결론', '논거'];
const MISMATCH_TAG = '[보강 확인 필요: 지정 방향과 자료 불일치]';
const HOLD = '보류';

// 연월일 날짜: 2026. 3. 4. · 2026.03.04 · 2026년 3월 4일 · 2026-03-04 · 2026/3/4 · 26. 9. 27. / 26.09.27 / 26-09-27 / 26/09/27 / 26년 9월 27일
// 문서번호(제2026-7-21호, 감사실-2026-7-21, 2026-01-02-001)는 날짜가 아니다
const SEP_DATE_END_GUARD = String.raw`(?![\d/]|[ \t]*호|-(?!\d{1,2}(?![\d\-/]|[ \t]*호|년|월|시|분|초|명|원|건|회|개|차|간)|(?:0?[1-9]|1[0-2])(?:-\d{1,2}|\/\d{1,2})(?![\d\-/]|[ \t]*호)|(?:19|20)?\d{2}(?:-\d{1,2}-\d{1,2}|\/\d{1,2}\/\d{1,2})(?![\d\-/]|[ \t]*호)))`;
const DATE_RE = new RegExp([
  String.raw`(?<!\d)(\d{4})(?:`,
  String.raw`[ \t]*년[ \t]*(\d{1,2})[ \t]*월[ \t]*(\d{1,2})[ \t]*일`,
  String.raw`|\.[ \t]*(\d{1,2})\.[ \t]*(\d{1,2})(?!\d)\.?`,
  String.raw`|([-/])(\d{1,2})\6(\d{1,2})${SEP_DATE_END_GUARD}`,
  ')',
].join(''), 'g');
// 2자리 연도 표기: 점·년월일·하이픈·슬래시 (2000년대·70 이상은 1900년대로 보정)
const SHORT_DATE_DOT_RE = /(?<![\d.])(['‘’])?(\d{2})\.[ \t]*(\d{1,2})\.[ \t]*(\d{1,2})(\.)?(?![\d.]|[ \t]*호)/g;
const SHORT_DATE_KO_RE = /(?<!\d)(['‘’])?(\d{2})[ \t]*년[ \t]*(\d{1,2})[ \t]*월[ \t]*(\d{1,2})[ \t]*일(?!간|차)/g;
const SHORT_DATE_SEP_RE = new RegExp(String.raw`(?<![\dA-Za-z가-힣])(['‘’])?(\d{2})([-/])(\d{1,2})\3(\d{1,2})${SEP_DATE_END_GUARD}`, 'g');
const SHORT_DATE_PARTICLE_RE = /^(?:에|부터|까지|경|쯤|자로|경에|에는|에도|부터는|[(\s]*[월화수목금토일](?:\)|요일))/;
const VERSION_PREFIX_RE = /(?:v|ver\.?|version|node|python|ios|macos|os|chrome|edge|safari|firefox|windows|ubuntu)[ \t]*$/i;
// 하이픈 연접 기간(2026-09-18-2026-09-27, 26-09-18-26-09-27)에서 뒤 날짜 앞이 문서번호 접두가 아닌 날짜인지 판별
const PREV_DATE_TAIL_RE = /(?:\d{2,4}[-/]\d{1,2}[-/]\d{1,2}|\d{2,4}\.[ \t]*\d{1,2}\.[ \t]*\d{1,2}\.?)$/;
// 날짜 바로 뒤의 기간 끝: 「11월 3일부터 5일까지」「4. 10.~4. 12.」「9. 18.~9. 27」「2026-09-27-29」「4. 10. - 4. 12.」
// 시각(10:00)·천 단위 금액(2,000원)·금액/수량(3.5억·1.5시간)·단위 동반 중첩 범위(3~4층·3-1팀)·영문 단위(10km)·한글 단위(3층·2팀·1매)는 날짜 기간이 아니다
const RANGE_UNIT_WORDS = String.raw`(?:년|월|시간|시|분|초|주|개월|명|원|억|만|천|건|회|개|차|호|간|층|팀|매|쪽|부|실|동|호실|페이지|교시|동안|이내|후|뒤|전|%|배|번)`;
const RANGE_UNIT_GUARD = String.raw`(?![\d./\-%A-Za-z]|:\d|,\d|[~∼～\-–]\d+(?:[ \t]*(?:${RANGE_UNIT_WORDS}(?![가-힣])|일(?:간|차|[ \t]*(?:동안|이내|후|뒤|전)))|[A-Za-z]|:\d|,\d)|(?!(?:까지|부터|에|의|은|는|이|가|을|를|경|쯤)(?![가-힣]))[가-힣]|[ \t]+(?:${RANGE_UNIT_WORDS}(?![가-힣])|일(?:간|차|[ \t]*(?:동안|이내|후|뒤|전))))`;
const DATE_RANGE_END_RE = new RegExp([
  String.raw`^[ \t]*(?:\([^()\n]{1,5}\))?[ \t]*(?:`,
  String.raw`(?:부터|[~∼～–-])[ \t]*(\d{1,2})(?:`,
  String.raw`[ \t]*월[ \t]*(\d{1,2})[ \t]*일(?!간|차|[ \t]*(?:동안|이내|후|뒤|전))`,
  String.raw`|\.[ \t]*(\d{1,2})(?!\d)(?:\.(?![ \t]*\d)|[ \t]*일(?!간|차|[ \t]*(?:동안|이내|후|뒤|전))|${RANGE_UNIT_GUARD})`,
  String.raw`|([-/])(\d{1,2})${RANGE_UNIT_GUARD}`,
  String.raw`)`,
  String.raw`|(?:부터|[~∼～–-])[ \t]*(\d{1,2})[ \t]*(?:일(?!간|차|[ \t]*(?:동안|이내|후|뒤|전))|\.(?![ \t]*\d))`,
  String.raw`|[~∼～–-][ \t]*(\d{1,2})${RANGE_UNIT_GUARD}`,
  ')',
].join(''));
// 원문에 연도 없이 적힌 날짜: 「5. 15.」「5월 15일」
const MONTH_DAY_RE = /(?<![\d.\-/])(\d{1,2})(?:\.[ \t]*(\d{1,2})\.(?![ \t]*\d)|[ \t]*월[ \t]*(\d{1,2})[ \t]*일)/g;
// 큰따옴표: 중첩 둥근 큰따옴표("앞 “속” 뒤")와 직선·둥근 혼합("…”, “...")을 모두 선형 시간으로 추출한다
const QUOTE_RE = /"(?=[^"\n]{2,}")([^"“”\n]*(?:“[^“”\n]*”[^"“”\n]*)*)"|“([^“”\n]{2,})”|"([^"“”\n]{2,})”|“([^"“”\n]{2,})"/g;
// 약식 연도('26. 9. 18.)와 영문 축약(don't)의 아포스트로피는 작은따옴표 짝짓기에서 제외한다
const APOSTROPHE_RE = /(?<![A-Za-z0-9가-힣])['‘’](?=\d{2}[ \t]*[.년/-])|(?<=[A-Za-z])['‘’](?=[A-Za-z])/g;
// 작은따옴표(직선·둥근 혼합 포함)·겹낫표·홑낫표 발언 인용: 조사(이라고/이라며/이라는/이라/며/하고/고/는) 뒤 절 문맥을 구조적으로 판별해
// 부사·목적어가 낀 발언('…'고 수차례 고성을 질렀다 / 직접 지시하였다 / 문자를 보냈다)까지 포괄하고 비발언 개념·법령명 서술은 제외한다
const SINGLE_QUOTE_SPAN_RE = /['‘]([^'‘’\n]{2,})['’]|『([^『』\n]{2,})』|「([^「」\n]{2,})」/g;
const DOC_LAW_NAME_RE = /(?:규정|규칙|법률?|시행령|시행규칙|조례|지침|내규|세칙|요강|준칙|강령|예규|훈령|고시|매뉴얼|지침서|보고서|계획서|신고서|진술서|확인서|조서|소명서|의견서|경위서|결과서|통지서|요구서|요청서|결정서|처분서|계약서|협약서|각서|서약서|공문|회의록|녹취록|대조표|편람|안내서|기준)$/;
const NON_SPEECH_PRED_RE = /^[ \t]*(?:판단|규정|정의|분류|평가|해석|볼[ \t]*수|보[았인]|본다|여[겨기]|불[리려]|칭[하해]|명명|일컫|간주|인식|지칭)/;
const NON_SPEECH_NOUN_RE = /^[ \t]*(?:쟁점|요건|개념|유형|사유|항목|제목|명칭|기준|원칙|행위|용어|표현은|분류|범주|정의|규정|조항|혐의|의혹|문제|사안|사건|단어)/;
const SPEECH_VERB_RE = /(?:말|발언|소리|고성|폭언|지시|외치|외쳤|외치신|외치셨|욕(?:했|한|하|설)|따졌|따진|따지|다그쳤|다그친|다그치|윽박질렀|윽박지른|윽박지르|꾸짖었|꾸짖은|꾸짖으|답변|답했|답하|진술|주장|적시|전했|전한|전하|물었|물은|물으|요구|언급|표현|보냈|보낸|보내신|보내셨|적었|적은|적으신|적으셨|협박|비난|모욕|질책|호통|통보|기재|적혀|적힌|반박|해명|부인|인정|확인|들었|들은|들으|질렀|지른|지르신|지르셨|문자|메시지|연락|했|하였|하신|하셨|하십|하세요|하시|함|한다(?=[ \t,.]|$))/;
const SPEECH_NOUN_RE = /^[ \t]*(?:말|발언|소리|고성|폭언|지시|요구|연락|메시지|문자|표현|문구|내용|진술|답변|주장|취지|협박|언급|통보)/;
const CLOSE_EMPH_PREFIX_RE = /^(?:(?:\*+|_+|~~|`)[ \t]*){1,4}/;
// 법령·규정 약칭 정의(괄호 내부·문장부호 제외): 「… 규정」(이하 "조사규정"이라 한다 / 이라 함 / 이라고 한다)
const ALIAS_QUOTE_RE = /[(（][ \t]*(?:이하[ \t]*(?:["“][^"“”\n.?!。]{1,30}["”]|['‘][^'‘’\n.?!。]{1,30}['’])[ \t]*이?라고?[ \t]*(?:한다|함)|약칭[ \t]*[:：]?[ \t]*(?:["“][^"“”\n.?!。]{1,30}["”]|['‘][^'‘’\n.?!。]{1,30}['’])(?:[ \t]*이?라고?[ \t]*(?:한다|함))?)[ \t]*[)）]/g;
// SKILL.md가 제시한 표준 고정 문구(사건 원문 직접 인용이 아님)
const BOILERPLATE_QUOTES = new Set(['확인되지 않음', '해당 없음', '미확인·다툼 사항', '자료상 특이사항 없음', '미제출']);
const UNSURE_RE = /\[(?:확인 필요|보강 확인 필요|적용 조항 확인 필요)/;
// 날짜 확인 면제는 사실·날짜 미확인 태그에만 적용([적용 조항 확인 필요]는 날짜 검사를 건너뛰지 않음)
const UNSURE_DATE_RE = /\[(?:확인 필요|보강 확인 필요)/;
const SECTION_TITLE_PAT = String.raw`(?:사건\s*개요|진술\s*대조(?:표)?|대조표|확인된\s*사실|쟁점별(?:\s*판단|\s*정리|\s*검토)?|판단(?:[ \t]*(?:및|과)[ \t]*결론)?|결론|조치(?:[ \t]*(?:사항|의견|방향|계획))?)`;
const MAJOR_SECTION_END = String.raw`(?=$|[ \t]*(?:[(（:：]|(?:및|과|·)[ \t]))`;
const MAJOR_SECTION_RE = new RegExp(`^(?:[ⅠⅡⅢⅣⅤ]\\.|(?:I{1,3}|IV|V)\\.|(?:[1-5]\\.[ \\t]*)?${SECTION_TITLE_PAT}${MAJOR_SECTION_END})`);
// Ⅲ 구간: 「확인된 사실」이 표준이고 「Ⅲ. 사실관계」「Ⅲ. 인정된 사실」도 같은 구간으로 본다
const FACT_SECTION_RE = /확인된\s*사실|(?:^|\s)(?:Ⅲ|III|3)\.[ \t]*(?:인정(?:된|되는)?[ \t]*)?사실(?:[ \t]*관계)?/;
const isConfirmedFactSection = (s) => FACT_SECTION_RE.test(s);
const isMatrixSection = (s) => /대조표|진술\s*대조/.test(s);
const isPreJudgmentSection = (s) => /사건\s*개요/.test(s) || isMatrixSection(s) || isConfirmedFactSection(s);
// 「#」 없이 쓴 대단원 제목(**Ⅲ. 확인된 사실**, Ⅲ. 확인된 사실): 로마 숫자와 표준 제목이 함께 있는 짧은 줄만 제목으로 본다
const PLAIN_MAJOR_RE = new RegExp(`^(?:[ⅠⅡⅢⅣⅤ]|I{1,3}|IV|V)\\.[ \\t]*(?:${SECTION_TITLE_PAT}|(?:인정(?:된|되는)?[ \\t]*)?사실(?:[ \\t]*관계)?)${MAJOR_SECTION_END}[^\\n.|]{0,30}$`);
function plainMajorTitle(line) {
  const bare = line.replace(/^[ ]{0,3}(\*\*|__)(.*)\1[ \t]*$/, '$2').trim();
  return /^(?: {4}|\t)/.test(line) || !PLAIN_MAJOR_RE.test(bare) ? '' : bare;
}
const isActionSection = (s) => /(?:^|[.\s])(?:Ⅴ|V|5)\.[^(\n]*조치|(?:^|[.\s])조치(?:[ \t]*(?:사항|의견|방향|계획))?(?:$|[ \t]*(?:[(（:：]|(?:및|과|·)[ \t]))/.test(s);
const IMP_KEYWORD_RE = /제도[ \t]*개선/;
const NEG_ADNOM_TAIL = String.raw`[ \t]*(?:것(?:으로|이|임|이라(?=[ \t,.]|$)|$)|바(?:로|임)?(?=[ \t,.]|$)|점(?:을|이|에서)?(?=[ \t,.]|$)|취지|편(?:이|임)|듯)`;
const NEG_EOP_END = String.raw`(?:음(?![가-힣])|다|습니다|으며|고|는${NEG_ADNOM_TAIL}|\.(?!\d)|$)`;
const NEG_ANH_END = String.raw`(?:음(?![가-힣])|는?다|습니다|으며|고|기로|은${NEG_ADNOM_TAIL}|\.(?!\d)|$)`;
const NEG_ANI_END = String.raw`(?:함(?![가-힣])|한?다|합니다|하며|하고|하기로|한${NEG_ADNOM_TAIL}|\.(?!\d)|$)`;
const IMP_NEGATE_RE = new RegExp([
  String.raw`해당\s*(?:사항\s*)?없${NEG_EOP_END}`,
  String.raw`(?:별도(?:의)?[ \t]*)?(?:자료상[ \t]*)?특이[ \t]*사항(?:[은는이가])?[ \t]*없${NEG_EOP_END}`,
  String.raw`별도(?:의|로)?[ \t]*(?:제도[ \t]*개선[ \t]*)?(?:(?:권고|사항|조치|의견|내용|방안)[ \t]*){0,2}(?:은|는|이|가)?[ \t]*없${NEG_EOP_END}`,
  String.raw`생략(?:함|한다|합니다)?(?![가-힣])`,
  String.raw`권고\s*없${NEG_EOP_END}`,
  String.raw`(?:권고|병행|실시|시행|해당|검토|마련|제시|제안|수립|추진|포함|부과)하지\s*(?:않${NEG_ANH_END}|아니${NEG_ANI_END})`,
  String.raw`(?:제도[ \t]*개선|권고|별도)[^\n:：]{0,24}(?:두|하|내|내리|남기)지\s*(?:않${NEG_ANH_END}|아니${NEG_ANI_END})`,
  String.raw`필요(?:성)?(?:[이은는도]|가)?\s*없${NEG_EOP_END}`,
  String.raw`(?:필요(?:하지|치)|요하지)\s*(?:않${NEG_ANH_END}|아니${NEG_ANI_END})`,
  String.raw`아니[요오](?![가-힣])`,
  String.raw`(?:미병행|미실시|미시행)(?:함|임|이다|입니다)?(?![가-힣])`,
  String.raw`불필요(?:(?:함|하(?:다|ㅂ니다|며|고)|합니다)?(?![가-힣])|한${NEG_ADNOM_TAIL})`,
  String.raw`대상(?:[이은는])?\s*(?:아니(?:ㅁ(?![가-힣])|다|ㅂ니다|며|고|므로|라(?=[ \t,.]|$)|$)|아님(?![가-힣]))`,
  String.raw`(?:제도[ \t]*개선(?:[ \t]*권고(?:[ \t]*(?:사항|안))?)?)[ \t]*(?:[:：]|은|는|이|가)?[ \t]*없${NEG_EOP_END}`,
].join('|'));
const IMP_BARE_NEG_RE = /^(?:없(?:음|다|습니다)?|해당\s*(?:사항\s*)?없(?:음|다|습니다)?|(?:별도(?:의)?[ \t]*)?(?:자료상[ \t]*)?특이[ \t]*사항[ \t]*없(?:음|다|습니다)?|생략|아니[요오]|미병행|미실시|미시행|불필요|n\/a|none|-+)[ \t.]*$/i;
const BARE_IMP_LABEL_RE = /^[-*• \t*]*(?:제도[ \t]*개선(?:[ \t]*권고(?:[ \t]*사항)?)?)[ \t*]*[:：]?[ \t]*$/;
// Ⅴ. 조치사항에서 '제도개선' 어휘를 생략하고 지침 신설·예방 교육 의무화 등을 권고하는 실질적 제도개선 문장 판별
const IMP_EDU_TARGET_PAT = String.raw`(?:예방[ \t]*교육|정기[ \t]*교육|관리자[ \t]*교육|전[ \t]*직원[ \t]*교육|교육[ \t]*(?:과정|프로그램|의무화|정례화|강화|확대))`;
const IMP_SYS_TARGET_PAT = String.raw`(?:지침|내규|매뉴얼|가이드라인|프로세스|운영[ \t]*기준|업무[ \t]*연락[ \t]*기준|연락[ \t]*기준|제도[ \t]*(?:개선|정비|보완|마련|신설|개정)|시스템|관리[ \t]*체계|예방[ \t]*체계|대응[ \t]*체계|재발[ \t]*방지[ \t]*(?:대책|방안|체계|기준|지침)|사각지대)`;
const IMP_EDU_TARGET_RE = new RegExp(IMP_EDU_TARGET_PAT);
const IMP_EDU_ACT_RE = /(?:실시|의무화|강화|정례화|확대|권고|제안|추진|개선)/;
const IMP_SYS_TARGET_RE = new RegExp(IMP_SYS_TARGET_PAT);
const IMP_SYS_ACT_RE = /(?:권고|제안|신설|제정|개정|정비|보완|마련|도입|구축|의무화|강화|정례화|개선|확대)/;
// 기존 지침·매뉴얼 위반 또는 기존 예방 교육 이수처럼 비위·경과 설명에 쓰인 대상 어구와 징계 처분 권고는 제도개선에서 제외한다
const IMP_EDU_NON_REFORM_RE = new RegExp(`${IMP_EDU_TARGET_PAT}(?:[ \\t]*(?:및|과|와)[ \\t]*[가-힣A-Za-z0-9·ㆍ \\t]{1,20})?[ \\t]*(?:[을를이가은는에])?[ \\t]*(?:이수|수료|수강|참석|참여|받[았은]|미이수|불참)`, 'g');
const IMP_SYS_NON_REFORM_RE = new RegExp(`${IMP_SYS_TARGET_PAT}(?:[ \\t]*(?:및|과|와)[ \\t]*[가-힣A-Za-z0-9·ㆍ \\t]{1,20})?[ \\t]*(?:(?:[을를이가은는에])?[ \\t]*(?:위반|미준수|불이행|어[겨긴]|준수하지[ \\t]*않|따르지[ \\t]*않)|에[ \\t]*(?:따라|따른|의거|의한|반하|위배))`, 'g');
const DISC_SANCTION_ACT_RE = /(?:중징계|경징계|징계|견책|감봉|정직|강등|해임|파면|주의|경고|훈계|문책|시정|처분|인사[ \t]*조치|분리[ \t]*조치|보호[ \t]*조치|징계[ \t]*처분|징계[ \t]*조치)(?:[ \t]*(?:처분|조치|요구|의결))?[ \t]*(?:[을를이가은는])?[ \t]*(?:권고|제안|추진)/g;
const FENCE_DELIM_RE = /^[ ]{0,3}(?:`{3,}|~{3,})[ \t]*[A-Za-z0-9_+-]*[ \t]*$/;
// 판단 전 구간에서 혐의를 단정하는 표현(예시 수준. 사람 확인을 대신하지 못함)
const ASSERT_RE = /(저질렀|일삼|갑질을?[ \t]*(?:했|하였)|가해자|명백히|틀림없)/;
// CommonMark 규격에 맞춰 0~3칸 들여쓴 ATX 제목을 인식한다(4칸 이상은 들여쓰기 코드 블록)
const HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.*)$/;
// 짧은 독립 소제목 라벨(**미확인·다툼 사항**, **제도개선 권고:** 등). 글머리 굵은 문장(- **…다.**)은 본문 문장으로 본다
const BOLD_LABEL_RE = /^(?:\*\*([^*]{1,30})\*\*|__([^_]{1,30})__)[ \t]*[:：]?[ \t]*$/;
const TABLE_SEP_RE = /^\|[ \t:|\-]+\|?$/;
const REG_CITE_HINT_RE = /제[ \t]*\d+[ \t]*조/;
const THEMATIC_BREAK_RE = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const VERDICT_LINE_RE = /^최종[ \t]*판정[ \t]*[:：][ \t]*(.*?)[ \t]*$/;
const ACTION_LINE_RE = /^조치[ \t]*방향[ \t]*[:：][ \t]*(.*?)[ \t]*$/;

const USAGE = [
  '사용법: node check_draft.mjs --src <색인본.md> [--src <색인본.md> ...] [--reg <규정.md> ...] [--decisions decisions.json] [--strict] <초안.md>',
  '  --src        index_sentences.mjs index 로 색인한 원문. 자료가 여럿이면 자료마다 다른 --prefix 로 색인한 파일',
  '  --reg        규정 원문 파일(선택, 여러 개 가능). 주면 초안의 규정 문구 인용도 원문과 대조',
  '  --decisions  gate.mjs 를 통과한 조사관 결정 파일. 주면 최종 판정·조치 방향·제도개선 권고도 대조',
  '  --strict     [확인 필요](수치·시각·연도 없는 날짜·부인↔인정·말한 사람)가 남아 있어도 종료 코드 1로 끝낸다',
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
    return normalizeText(new TextDecoder('utf-8', { fatal: true }).decode(buf));
  } catch {
    throw new UsageError(`"${file}" 이(가) UTF-8 인코딩이 아닙니다. CP949(EUC-KR) 등으로 저장된 파일이면 UTF-8로 다시 저장해 주세요.`);
  }
}

const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
const unifyQuotes = (s) => String(s).replace(/["“”'‘’]/g, '"');
function isValidDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const FW_DATE_CHARS_RE = /[０-９．－／～]/g;
const normalizeDateChars = (s) => normalizeHorizSpace(s).replace(FW_DATE_CHARS_RE, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));

// 글 속 연월일 날짜(기간의 끝 날짜·2자리 연도·전각 숫자/구분자 포함, 연도 경계 보정 및 달력상 불가능한 날짜 감지) → [{ key, md, raw, from, to, invalid }]
function findDates(text) {
  const srcText = normalizeDateChars(text);
  const out = [];
  const covered = [];
  const pushDate = (y, m, d, raw, from, allowInvalid) => {
    const to = from + raw.length;
    if (isValidDate(y, m, d)) {
      out.push({ key: `${y}-${m}-${d}`, md: `${m}-${d}`, raw: norm(raw), from, to, invalid: false });
      return true;
    }
    if (allowInvalid && y >= 1900 && y <= 2100) {
      out.push({ key: `${y}-${m}-${d}`, md: `${m}-${d}`, raw: norm(raw), from, to, invalid: true });
    }
    return false;
  };
  const checkRangeEnd = (y, m, startD, baseRaw, from, allowInvalid) => {
    let curY = y;
    let curM = m;
    let curD = startD;
    let curEnd = from + baseRaw.length;
    let accRaw = baseRaw;
    while (curEnd < srcText.length) {
      const tail = srcText.slice(curEnd);
      const end = tail.match(DATE_RANGE_END_RE);
      if (!end || !end[0].length) break;
      // 공백 하이픈 뒤 단위 없는 번호 목록("2026. 9. 18. - 1) 안건")은 괄호 안 기간("(2026. 9. 18.~27)")과 구분해 제외
      if (end[7] !== undefined && /^[ \t]+-[ \t]+/.test(end[0]) && tail[end[0].length] === ')') {
        const lineStart = srcText.lastIndexOf('\n', from) + 1;
        const before = srcText.slice(lineStart, from);
        if (before.lastIndexOf('(') <= before.lastIndexOf(')')) break;
      }
      // 공백 하이픈 뒤 점 번호 목록("2026. 9. 18. - 1. 주간업무회의")은 날짜 기간에서 제외
      if (end[6] !== undefined && /^[ \t]+-[ \t]+/.test(end[0]) && end[0].trimEnd().endsWith('.')) {
        const candD = Number(end[6]);
        const afterEnd = tail.slice(end[0].length);
        if (candD < curD || (candD === 1 && /^[ \t]+[가-힣A-Za-z]/.test(afterEnd))) break;
      }
      const endM = Number(end[1] ?? curM);
      const endD = Number(end[2] ?? end[3] ?? end[5] ?? end[6] ?? end[7]);
      const endY = end[1] && endM < curM ? curY + 1 : curY;
      accRaw += end[0];
      pushDate(endY, endM, endD, accRaw, from, allowInvalid);
      curY = endY;
      curM = endM;
      curD = endD;
      curEnd += end[0].length;
    }
    return curEnd;
  };
  for (const hit of srcText.matchAll(DATE_RE)) {
    const prevCh = srcText[hit.index - 1];
    if (hit[6] && (prevCh === '/' || (prevCh === '-' && !PREV_DATE_TAIL_RE.test(srcText.slice(0, hit.index - 1))))) continue;
    const [y, m, d] = [hit[1], hit[2] ?? hit[4] ?? hit[7], hit[3] ?? hit[5] ?? hit[8]].map(Number);
    pushDate(y, m, d, hit[0], hit.index, true);
    const spanEnd = checkRangeEnd(y, m, d, hit[0], hit.index, true);
    covered.push([hit.index, spanEnd]);
  }
  const addShort = (from, raw, hasQuote, yyStr, mStr, dStr) => {
    const to = from + raw.length;
    if (covered.some(([s, e]) => from < e && to > s)) return;
    const yy = Number(yyStr);
    const y = yy >= 70 ? 1900 + yy : 2000 + yy;
    const m = Number(mStr);
    const d = Number(dStr);
    const allowInvalid = hasQuote || (m >= 1 && m <= 12 && d >= 1 && d <= 31);
    const ok = pushDate(y, m, d, raw, from, allowInvalid);
    const spanEnd = ok ? checkRangeEnd(y, m, d, raw, from, true) : to;
    covered.push([from, spanEnd]);
  };
  for (const hit of srcText.matchAll(SHORT_DATE_DOT_RE)) {
    const hasQuote = Boolean(hit[1]);
    const hasTrailingDot = Boolean(hit[5]);
    if (!hasTrailingDot) {
      if (VERSION_PREFIX_RE.test(srcText.slice(Math.max(0, hit.index - 16), hit.index))) continue;
      const tailAfter = srcText.slice(hit.index + hit[0].length);
      if (!hasQuote && !/\.[ \t]+/.test(hit[0]) && !(hit[3].length === 2 && hit[4].length === 2) && !SHORT_DATE_PARTICLE_RE.test(tailAfter)) continue;
    }
    addShort(hit.index, hit[0], hasQuote, hit[2], hit[3], hit[4]);
  }
  for (const hit of srcText.matchAll(SHORT_DATE_KO_RE)) {
    addShort(hit.index, hit[0], Boolean(hit[1]), hit[2], hit[3], hit[4]);
  }
  for (const hit of srcText.matchAll(SHORT_DATE_SEP_RE)) {
    const prevCh = srcText[hit.index - 1];
    if (prevCh === '/' || (prevCh === '-' && !PREV_DATE_TAIL_RE.test(srcText.slice(0, hit.index - 1)))) continue;
    addShort(hit.index, hit[0], Boolean(hit[1]), hit[2], hit[4], hit[5]);
  }
  out.sort((a, b) => a.from - b.from);
  return out;
}

const REG_PRED_RE = /^[ \t]*(?:규정|정의|명시|정하|정해|정함|정한다|열거|예시)/;
const DIRECT_SPEECH_ACT_RE = /^[ \t]*(?:말|발언|소리|고성|폭언|욕설|지시|요구|연락|메시지|문자|표현|문구|협박|비난|모욕|질책|호통|언급|통보)(?:[ \t]*(?:등)?(?:을|를|이|가|으로|로|까지|도))?[ \t]+(.+)$/;
const DIRECT_SPEECH_EXTRA_VERB_RE = /(?:내뱉|전송|썼|쓴|쓰(?:고|며|시|셨)|반복|되풀이|사용)/;
function isSpeechQuoteTail(afterRaw, excludeRegPred = false) {
  const after = afterRaw.slice(0, 44).split(/[.?!。\n]/)[0].replace(CLOSE_EMPH_PREFIX_RE, '');
  const p = after.match(/^[ \t]*(이?라고|이?라(?:며|면서)|이?라는|이?라(?=[ \t,])|(?:며|면서)(?=[ \t,.]|$)|하고(?=[ \t,])|고(?=[ \t,])|는(?=[ \t,]))/);
  if (!p) {
    const direct = after.match(DIRECT_SPEECH_ACT_RE);
    if (!direct) return false;
    const rest = direct[1].replace(/^[ \t,]+/, '');
    if (excludeRegPred && REG_PRED_RE.test(rest)) return false;
    if (NON_SPEECH_PRED_RE.test(rest)) return false;
    return SPEECH_VERB_RE.test(rest) || DIRECT_SPEECH_EXTRA_VERB_RE.test(rest);
  }
  const particle = p[1];
  const rest = after.slice(p[0].length).replace(/^[ \t,]+/, '');
  if (excludeRegPred && REG_PRED_RE.test(rest)) return false;
  if (/^이?라(?:며|면서)$|^(?:며|면서)$/.test(particle)) return true;
  if (/^이?라고$/.test(particle)) return !NON_SPEECH_PRED_RE.test(rest);
  if (/^이?라는$/.test(particle)) return !NON_SPEECH_NOUN_RE.test(rest);
  if (/^(?:이?라|하고|고)$/.test(particle)) return !NON_SPEECH_PRED_RE.test(rest) && SPEECH_VERB_RE.test(rest);
  if (particle === '는') return SPEECH_NOUN_RE.test(rest);
  return false;
}

// 작은따옴표·겹낫표·홑낫표 발언 인용 추출: 약식 연도('26.) 아포스트로피를 가리고 인용부호 뒤 조사·절 문맥을 판정한다
function extractSpeechSingleQuotes(line) {
  const out = [];
  const masked = line.replace(APOSTROPHE_RE, ' ');
  for (const m of masked.matchAll(SINGLE_QUOTE_SPAN_RE)) {
    const inner = m[1] ?? m[2] ?? m[3];
    if (m[3] !== undefined && DOC_LAW_NAME_RE.test(inner.trim())) continue;
    const end = m.index + m[0].length;
    if (isSpeechQuoteTail(masked.slice(end), false)) out.push({ inner, start: m.index, end });
  }
  return out;
}

// 제도개선 권고 부정/미병행 문구 판별(true/false 양방향 대칭)
function isNegatedImprovement(line, underImpHeading = false) {
  const s = String(line || '').replace(/^[-*• \t*]+/, '').replace(/\*+/g, '').trim();
  if (!s) return false;
  if (IMP_NEGATE_RE.test(s)) return true;
  if (underImpHeading && IMP_BARE_NEG_RE.test(s)) return true;
  const colonIdx = s.search(/[:：]/);
  if (colonIdx >= 0 && IMP_KEYWORD_RE.test(s.slice(0, colonIdx))) {
    const val = s.slice(colonIdx + 1).trim();
    if (IMP_BARE_NEG_RE.test(val)) return true;
  }
  return false;
}

function hasSubstantiveImprovement(line) {
  const s = String(line || '').replace(/^[-*• \t*]+/, '').replace(/\*+/g, '').trim();
  if (!s) return false;
  for (const sent of s.split(/(?<=[.?!。])[ \t]+/)) {
    const t = sent.trim();
    if (!t || isNegatedImprovement(t, false)) continue;
    const cleaned = t
      .replace(IMP_EDU_NON_REFORM_RE, ' ')
      .replace(IMP_SYS_NON_REFORM_RE, ' ')
      .replace(DISC_SANCTION_ACT_RE, ' ');
    if (IMP_EDU_TARGET_RE.test(cleaned) && IMP_EDU_ACT_RE.test(cleaned)) return true;
    if (IMP_SYS_TARGET_RE.test(cleaned) && IMP_SYS_ACT_RE.test(cleaned)) return true;
  }
  return false;
}

// 인용 조각이 원문 줄에 있는지. 큰따옴표 안 작은따옴표 변환("나가라" ↔ '나가라')은 동치로 보고, 숫자·부호 경계가 잘린 인용은 거른다
function hasSegment(text, seg) {
  const hay = unifyQuotes(text);
  const needle = unifyQuotes(seg);
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    const before = hay.slice(0, at);
    const after = hay.slice(at + needle.length);
    const afterYearDot = /(?:^|\D)(?:19|20)\d{2}\.$/.test(before) && /^(?:0?[1-9]|1[0-2])\.[ \t]*\d{1,2}(?!\d)/.test(needle);
    const afterYearMonthDot = /(?:^|\D)(?:19|20)\d{2}\.(?:0?[1-9]|1[0-2])\.$/.test(before) && /^(?:0?[1-9]|[12]\d|3[01])(?:\.|[ \t]*일)/.test(needle);
    const cutHead = /^\d/.test(needle) && /\d[.,]?$/.test(before) && !afterYearDot && !afterYearMonthDot;
    const cutSign = /^\d/.test(needle) && /(?:^|[\s:("])[-−±]$/.test(before);
    const cutTail = /\d$/.test(needle) && /^[.,]?\d/.test(after);
    if (!cutHead && !cutSign && !cutTail) return true;
  }
  return false;
}
const label = (prefix, num) => `[${prefix ? `${prefix}-` : ''}S${String(num).padStart(3, '0')}]`;
const prefixName = (prefix) => prefix || '접두어 없음';
const unwrapCode = (line) => line.replace(/`([^`\n]*)`/g, '$1');
function stripEmphasisForAssert(line) {
  return line
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/\*/g, '')
    .replace(/(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '');
}
function withoutAllQuotes(line) {
  const noDbl = line.replace(QUOTE_RE, (m) => ' '.repeat(m.length));
  const spans = extractSpeechSingleQuotes(noDbl);
  if (!spans.length) return noDbl;
  let out = '';
  let pos = 0;
  for (const sp of spans) {
    if (sp.start >= pos) out += `${noDbl.slice(pos, sp.start)} `;
    pos = Math.max(pos, sp.end);
  }
  return out + noDbl.slice(pos);
}
const cleanFixedLine = (line) => line.replace(/[*`]/g, '').replace(/^[ \t]*(?:(?:[-+][ \t]+)|(?:>[ \t]*))*/, '').trim();
// 큰따옴표·낫표 인용문을 같은 길이의 빈칸으로(인용문은 따로 대조한다)
const blankQuotes = (line) => line.replace(QUOTE_RE, (m) => ' '.repeat(m.length)).replace(SINGLE_QUOTE_SPAN_RE, (m) => ' '.repeat(m.length));
// 닫는 대괄호가 있는지 먼저 본다. 없으면 S숫자마다 줄 끝까지 다시 훑어 길이의 제곱으로 느려진다
const CITE_TEXT_RE = /\[(?=[^\[\]\n]*\])[^\[\]\n]*S\d+[^\[\]\n]*\]/g;
const splitCells = (row) => row.trim().replace(/^\|/, '').replace(/\|[ \t]*$/, '').split('|');
function isBoldLabel(body) {
  const m = body.match(BOLD_LABEL_RE);
  if (!m) return false;
  const inner = (m[1] ?? m[2]).trim();
  return !/[.?!。]$/.test(inner) && !/(?:다|음|임|함|됨)$/.test(inner);
}

// 원문 색인본 → 접두어별 { 번호 → 원문 줄 }. 색인본이 아니거나 번호가 겹치면 UsageError
// 수치·시각을 찾을 글: 날짜(연월일·월일)를 빈칸으로 바꾼다. 월일은 따로 모아 돌려준다
function splitDates(text) {
  const dateText = normalizeDateChars(text);
  const found = findDates(dateText);
  let rest = '';
  let pos = 0;
  for (const d of found) {
    if (d.from >= pos) rest += `${dateText.slice(pos, d.from)} `;
    pos = Math.max(pos, d.to);
  }
  rest += dateText.slice(pos);
  const monthDays = [];
  rest = rest.replace(MONTH_DAY_RE, (m, month, dot, ko) => {
    monthDays.push({ raw: norm(m), md: `${Number(month)}-${Number(dot ?? ko)}`, valid: isValidDate(2024, Number(month), Number(dot ?? ko)) });
    return ' ';
  });
  return { found, monthDays, rest };
}

export function loadSources(files) {
  const sources = new Map();
  const dates = new Set();
  const monthDays = new Set();
  for (const file of files) {
    const text = normalizeHorizSpace(stripZeroWidth(readUtf8(file, '원문 색인본')));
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
    const split = splitDates(text);
    for (const d of split.found) if (!d.invalid) dates.add(d.key);
    for (const d of split.monthDays) monthDays.add(d.md);
    const values = new Map([...lines].map(([num, t]) => [num, extractValues(splitDates(t).rest, { source: true })]));
    sources.set(prefix, { file, lines, values, speakers: lineSpeakers(text, entries) });
  }
  return { sources, dates, monthDays };
}

export function loadRegulations(files) {
  return files.map((file) => norm(normalizeHorizSpace(stripZeroWidth(readUtf8(file, '규정 파일')))));
}

// 한 글자 인용("응"): QUOTE_RE 는 두 글자부터 잡으므로 따로 찾아 사람 확인을 안내한다
const ONE_CHAR_QUOTE_RE = /["“]([가-힣A-Za-z0-9])["”]/g;
// 짝이 맞지 않는 큰따옴표: 같은 줄에서 닫히지 않은 마지막 여는 따옴표의 위치(없으면 -1)
function openQuoteAt(line) {
  const rest = line.replace(QUOTE_RE, (m) => ' '.repeat(m.length)).replace(ONE_CHAR_QUOTE_RE, (m) => ' '.repeat(m.length));
  const marks = [...rest.matchAll(/["“”]/g)].filter((m) => !(m[0] === '"' && /\d$/.test(rest.slice(0, m.index))));
  return marks.length % 2 === 1 && marks[marks.length - 1][0] !== '”' ? marks[marks.length - 1].index : -1;
}
const MAX_QUOTE_LINES = 4;

// 줄을 「앞 문장 + 이어 붙은 근거 번호 묶음」으로 나눈다. 근거 번호를 문장 앞에 쓴 줄은 뒤 문장을 짝짓는다
const LEAD_ONLY_RE = /^[\s\-*•·]*(?:\d{1,2}[.)])?[\s\-*•·]*$/;
function citeSegments(line, tokens) {
  const groups = [];
  for (const { token, index } of tokens) {
    const prev = groups[groups.length - 1];
    if (prev && /^[\s,·]*$/.test(line.slice(prev.to, index))) { prev.tokens.push(token); prev.to = index + token.length; }
    else groups.push({ tokens: [token], from: index, to: index + token.length });
  }
  const leading = groups.length > 0 && LEAD_ONLY_RE.test(line.slice(0, groups[0].from));
  return groups.map((g, i) => ({
    tokens: g.tokens,
    from: g.from,
    text: leading ? line.slice(g.to, i + 1 < groups.length ? groups[i + 1].from : undefined) : line.slice(i ? groups[i - 1].to : 0, g.from),
  }));
}

function quoteSegments(quote) {
  return norm(quote).split(/…|\.{3}/).map((seg) => seg.replace(/^[\s.,!?·]+|[\s.,!?·]+$/g, '')).filter((seg) => seg.length >= 2);
}

export function checkDraft(draftText, { sources, dates, monthDays = new Set(), regTexts = [] }, decisions = null) {
  const issues = [];
  const checks = []; // 표현만 보고 견준 결과: 틀렸다고 단정하지 않고 사람 확인을 요청한다
  const notes = [];
  const lines = normalizeText(draftText).split('\n');
  const kinds = lineKinds(draftText);
  const openFence = unclosedFenceLine(draftText);
  if (openFence) {
    issues.push(`${openFence}번째 줄: 닫히지 않은 코드 블록(\`\`\`/~~~)이 있음`);
  }
  const allTexts = [...sources.values()].flatMap((s) => [...s.lines.values()]);
  const knownPrefixes = [...sources.keys()].map(prefixName).join(', ');
  const allValues = mergeValues([...sources.values()].flatMap((s) => [...s.values.values()]));
  const allMonthDays = new Set([...monthDays, ...[...dates].map((key) => key.split('-').slice(1).map(Number).join('-'))]);
  const regValues = mergeValues(regTexts.map((t) => extractValues(splitDates(t).rest, { source: true })));
  const uncompared = []; // 수치·시각이 있지만 근거 번호가 없어 견주지 못한 줄
  let headerRoles = []; // 표 머리글이 정한 칸별 진술자(「피신고인 진술」)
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
  let pendingImprovementHead = false;
  let impHeadLevel = 0;
  let fencedCite = false;
  let sawFacts = false;
  let sawMatrix = false;
  let quoteTail = null; // 앞 줄에서 열린 큰따옴표를 이어 받는 중(줄바꿈된 인용문)

  const reportOpenQuote = () => {
    notes.push(`${quoteTail.idx + 1}번째 줄: 큰따옴표가 닫히지 않아 인용문을 대조하지 못했습니다. 따옴표를 닫고 다시 실행하세요.`);
    quoteTail = null;
  };
  lines.forEach((raw, idx) => {
    const at = `${idx + 1}번째 줄`;
    ZERO_WIDTH_RE.lastIndex = 0;
    if (ZERO_WIDTH_RE.test(raw)) {
      issues.push(`${at}: 보이지 않는 제어문자(제로폭·양방향 문자·제어문자 등)가 들어 있음`);
    }
    const cleanRaw = stripZeroWidth(raw);
    const normRaw = normalizeHorizSpace(cleanRaw);
    if (kinds[idx] === 'front'
      && !citationTokens(unwrapCode(normRaw)).length
      && !HEADING_RE.test(normRaw)
      && !VERDICT_LINE_RE.test(cleanFixedLine(normRaw))
      && !ACTION_LINE_RE.test(cleanFixedLine(normRaw))) return;
    if (kinds[idx] === 'fence' && FENCE_DELIM_RE.test(normRaw)) return;
    const plainMajor = kinds[idx] === 'body' ? plainMajorTitle(normRaw) : '';
    const heading = plainMajor ? [normRaw, '##', plainMajor] : normRaw.match(HEADING_RE);
    const isHeading = Boolean(heading);
    if (heading) {
      const hLevel = heading[1].length;
      const headTitle = heading[2].trim().replace(/^(?:\*\*|__|[*_])+|(?:\*\*|__|[*_])+$/g, '').trim();
      const hasIssue = headTitle.match(/\[(I\d+)\]/);
      const isMajor = hLevel <= 2 || (hLevel === 3 && MAJOR_SECTION_RE.test(headTitle));
      if (isMajor && !hasIssue) {
        section = headTitle;
        if (isConfirmedFactSection(section)) sawFacts = true;
        if (isMatrixSection(section)) sawMatrix = true;
        issueId = '';
        pendingImprovementHead = false;
        impHeadLevel = 0;
      } else if (impHeadLevel && hLevel <= impHeadLevel) {
        pendingImprovementHead = false;
        impHeadLevel = 0;
      } else if (!impHeadLevel) {
        pendingImprovementHead = false;
      }
      if (hasIssue) issueId = hasIssue[1];
      if (isActionSection(section) && IMP_KEYWORD_RE.test(headTitle) && !isNegatedImprovement(headTitle)) {
        pendingImprovementHead = true;
        impHeadLevel = hLevel;
      }
    }
    const rawTextLine = unwrapCode(cleanRaw);
    const textLine = unwrapCode(normRaw);
    const unsure = UNSURE_RE.test(normRaw);
    const unsureDate = UNSURE_DATE_RE.test(normRaw);

    // 1. 근거 번호 실존(인라인 백틱으로 감싼 위조 번호·비표준 유사 표기 포함, 제목 줄도 점검)
    const cited = [];
    const refs = new Map(); // 표식 → [{ label, text, speaker, values }]
    const tokens = citationTokens(textLine);
    if (kinds[idx] === 'fence' && tokens.length) fencedCite = true;
    for (const badTok of findLookalikeMarkers(rawTextLine)) {
      issues.push(`${at}: ${badTok} 근거 번호와 비슷한 비표준 표기(전각 괄호·기호·띄어쓰기 등) — 표준 근거 번호([S001], [신고-S001])로 고치세요`);
    }
    for (const { token } of tokens) {
      const { ids, error } = expandCitation(token);
      if (error) { issues.push(`${at}: ${token} ${error}`); continue; }
      const firstSeen = !refs.has(token);
      if (firstSeen) refs.set(token, []);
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
          if (firstSeen) refs.get(token).push({ label: label(prefix, num), text: src.lines.get(num), speaker: src.speakers.get(num) || '', values: src.values.get(num) });
        }
      }
    }

    // 2. 인용문: 근거 번호가 있으면 그 줄들에서, 없으면 원문 전체에서 찾는다(--reg 보강은 근거 번호가 없거나 비발언 조문 인용일 때만 허용)
    let lineForQuotes = textLine.replace(ALIAS_QUOTE_RE, ' ');
    const hasRegHint = !regTexts.length && REG_CITE_HINT_RE.test(textLine);
    const hasRegCiteOnLine = REG_CITE_HINT_RE.test(textLine);
    const checkQuote = (rawInner, isSpeechContext = false, pool = cited.length ? cited : allTexts) => {
      const textQ = norm(rawInner);
      if (BOILERPLATE_QUOTES.has(textQ)) return;
      const segs = quoteSegments(rawInner);
      if (!segs.length) {
        notes.push(`${at}: 짧은 인용 "${textQ}" 은(는) 2글자 미만이라 자동 대조하지 않았습니다. 원문을 직접 확인하세요.`);
        return;
      }
      quoteCount += 1;
      const canUseReg = !isSpeechContext && (!cited.length || hasRegCiteOnLine);
      const missing = segs.filter((seg) => !pool.some((t) => hasSegment(t, seg)) && !(canUseReg && regTexts.some((t) => hasSegment(t, seg))));
      if (missing.length) {
        const hint = hasRegHint && !isSpeechContext ? ' (규정 원문 인용이면 --reg <규정.md>를 함께 지정하세요)' : '';
        issues.push(`${at}: 인용 "${textQ}" ${cited.length ? '이(가) 근거 번호 원문에 없음' : '이(가) 어느 원문에도 없음'}${hint}`);
      }
    };
    // 줄바꿈으로 나뉜 인용문: 열린 줄부터 닫히는 줄까지 이어 붙여 한 인용문으로 대조하고, 이 줄의 나머지에서 다른 인용문을 찾는다
    if (quoteTail) {
      const closeAt = lineForQuotes.search(/["”]/);
      quoteTail.cited.push(...cited);
      if (closeAt >= 0) {
        const joined = `${quoteTail.text} ${lineForQuotes.slice(0, closeAt)}`.replace(CITE_TEXT_RE, ' ');
        checkQuote(joined, true, quoteTail.cited.length ? quoteTail.cited : allTexts);
        lineForQuotes = ' '.repeat(closeAt + 1) + lineForQuotes.slice(closeAt + 1);
        quoteTail = null;
      } else if (!lineForQuotes.trim() || isHeading || idx - quoteTail.idx >= MAX_QUOTE_LINES) {
        reportOpenQuote();
      } else quoteTail.text += ` ${lineForQuotes}`;
    }
    if (!quoteTail) {
      const openAt = openQuoteAt(lineForQuotes);
      if (openAt >= 0) quoteTail = { idx, text: lineForQuotes.slice(openAt + 1), cited: [...cited] };
    }
    for (const q of lineForQuotes.matchAll(QUOTE_RE)) {
      checkQuote(q[1] ?? q[2] ?? q[3] ?? q[4], isSpeechQuoteTail(lineForQuotes.slice(q.index + q[0].length), true));
    }
    for (const q of lineForQuotes.matchAll(ONE_CHAR_QUOTE_RE)) checkQuote(q[1]);
    const lineForSingle = lineForQuotes.replace(QUOTE_RE, (m) => ' '.repeat(m.length));
    for (const sq of extractSpeechSingleQuotes(lineForSingle)) {
      checkQuote(sq.inner, isSpeechQuoteTail(lineForSingle.slice(sq.end), true));
    }

    // 3. 날짜: [확인 필요]·[보강 확인 필요]를 붙인 줄은 건너뜀([적용 조항 확인 필요]는 날짜 검사를 유지)
    if (!unsureDate) {
      for (const d of findDates(textLine)) {
        dateCount += 1;
        if (d.invalid) { issues.push(`${at}: 날짜 ${d.raw} 은(는) 달력에 없는 날짜임`); continue; }
        if (dates.has(d.key)) continue;
        if (monthDays.has(d.md)) notes.push(`${at}: 날짜 ${d.raw} 은(는) 원문에 연도 없이 적혀 있음. 연도가 맞는지 확인하세요.`);
        else issues.push(`${at}: 날짜 ${d.raw} 이(가) 원문에 없음`);
      }
    }

    // 4. Ⅲ 확인된 사실: 본문 문장·굵은 문장·표 데이터 행마다 근거 번호(또는 확인 필요 표시)
    const body = normRaw.trim();
    const isTableSep = body.startsWith('|') && TABLE_SEP_RE.test(body);
    const isTableHeader = body.startsWith('|') && !isTableSep && TABLE_SEP_RE.test(normalizeHorizSpace(stripZeroWidth(lines[idx + 1] || '')).trim());
    const isFactLine = !isHeading && body && !isTableSep && !isTableHeader && !isBoldLabel(body) && !THEMATIC_BREAK_RE.test(body);
    if (isConfirmedFactSection(section) && isFactLine && !tokens.length && !unsure) {
      issues.push(`${at}: 확인된 사실인데 근거 번호가 없음`);
    }

    // 4-1. 수치·시각·연도 없는 날짜, 부인↔인정, 말한 사람: 근거 줄과 견줘 다른 듯하면 [확인 필요]
    if (isTableHeader) {
      headerRoles = splitCells(body).map((cell) => (/진술|주장|소명|답변/.test(cell) ? rolesIn(cell) : new Set()));
    } else if (!body.startsWith('|')) headerRoles = [];
    if (!isHeading && !isTableSep && !isTableHeader && !unsureDate && !isActionSection(section)) {
      const plain = stripEmphasisForAssert(blankQuotes(textLine));
      const { monthDays: draftDays, rest } = splitDates(plain.replace(CITE_TEXT_RE, (m) => ' '.repeat(m.length)));
      const values = extractValues(rest);
      for (const d of draftDays) {
        if (!allMonthDays.has(d.md)) checks.push(`${at}: 날짜 "${d.raw}" 이(가) ${d.valid ? '원문에 없음. 옮겨 적은 날짜인지' : '달력에 없는 날짜임. 원문을'} 확인하세요`);
      }
      const lineRefs = [...new Map([...refs.values()].flat().map((r) => [r.label, r])).values()];
      const hasValues = values.clocks.length + values.counts.length > 0;
      if (hasValues && (lineRefs.length || (!tokens.length && isPreJudgmentSection(section)))) {
        const withReg = (v) => (hasRegCiteOnLine ? { clocks: [...v.clocks, ...regValues.clocks], keys: new Set([...v.keys, ...regValues.keys]) } : v);
        const near = lineRefs.length ? withReg(mergeValues(lineRefs.map((r) => r.values))) : null;
        const hint = hasRegHint ? ' (규정에 있는 수치이면 --reg <규정.md>를 함께 지정하세요)' : '';
        for (const msg of compareValues(values, near, withReg(allValues), lineRefs.length)) checks.push(`${at}: ${msg}${hint}`);
      } else if (hasValues && !tokens.length) uncompared.push(idx + 1);
      if (refs.size) {
        const cells = body.startsWith('|') ? splitCells(plain) : [plain];
        cells.forEach((cell, c) => {
          const cellTokens = citationTokens(cell);
          for (const seg of citeSegments(cell, cellTokens)) {
            const segRefs = seg.tokens.flatMap((t) => refs.get(t) || []);
            if (!segRefs.length) continue;
            for (const msg of compareStatement(seg.text, segRefs, headerRoles[c] || null)) checks.push(`${at}: ${msg}`);
          }
        });
      }
    }

    // 5. 판단 전 구간의 단정 표현(큰·작은따옴표 발언 인용문 안은 제외, 굵게·기울임·백틱 우회 차단)
    if (isPreJudgmentSection(section)) {
      const hit = withoutAllQuotes(stripEmphasisForAssert(textLine)).match(ASSERT_RE);
      if (hit) issues.push(`${at}: 판단 전 구간에 단정 표현 "${hit[0]}"`);
    }

    if (isHeading) return;

    // 6. 고정 줄: 최종 판정 · 조치 방향 · 불일치 표시 · 제도개선 권고
    const fixed = cleanFixedLine(normRaw);
    const verdict = fixed.match(VERDICT_LINE_RE);
    if (verdict) {
      if (isPreJudgmentSection(section)) {
        issues.push(`${at}: 「최종 판정」 줄은 Ⅳ. 쟁점별 판단 및 결론 아래에 쓰세요`);
      } else if (issueId) {
        if (!verdicts.has(issueId)) verdicts.set(issueId, []);
        verdicts.get(issueId).push({ value: verdict[1], line: idx + 1 });
      } else {
        orphanVerdicts.push(idx + 1);
      }
    }
    if (issueId && !isPreJudgmentSection(section) && normRaw.includes(MISMATCH_TAG)) {
      held.add(issueId);
    }
    const action = fixed.match(ACTION_LINE_RE);
    if (action) {
      if (!isActionSection(section)) {
        issues.push(`${at}: 「조치 방향」 줄은 Ⅴ. 조치사항 아래에 쓰세요`);
      } else {
        actions.push({ value: action[1], line: idx + 1 });
      }
    }
    if (isActionSection(section)) {
      const isImpLabel = isBoldLabel(body) || BARE_IMP_LABEL_RE.test(body);
      if (pendingImprovementHead && body && !THEMATIC_BREAK_RE.test(body)) {
        if (isNegatedImprovement(body, true)) {
          pendingImprovementHead = false;
          impHeadLevel = 0;
        } else if (isImpLabel) {
          if (!impHeadLevel) pendingImprovementHead = IMP_KEYWORD_RE.test(body);
        } else if (!ACTION_LINE_RE.test(fixed)) {
          improvement = true;
          pendingImprovementHead = false;
        }
      }
      if (IMP_KEYWORD_RE.test(normRaw)) {
        if (isNegatedImprovement(normRaw, false)) {
          pendingImprovementHead = false;
          impHeadLevel = 0;
        } else if (isImpLabel) {
          pendingImprovementHead = true;
        } else {
          improvement = true;
          pendingImprovementHead = false;
        }
      }
      if (!isImpLabel && !ACTION_LINE_RE.test(fixed) && hasSubstantiveImprovement(normRaw)) {
        improvement = true;
        pendingImprovementHead = false;
      }
    }
  });

  if (quoteTail) reportOpenQuote();

  if (decisions) {
    const heldMain = new Set();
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
        if (held.has(id)) {
          heldMain.add(id);
          notes.push(`[${id}] 지정 방향과 자료 불일치로 판정을 보류함(${line}번째 줄). 조사관이 확인한 뒤 결정을 고치거나 보강하세요.`);
        } else issues.push(`[${id}] 최종 판정 "보류"는 「${MISMATCH_TAG}」를 표시한 쟁점에만 씀(${line}번째 줄)`);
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
    else if (actions.length > 1) issues.push(`「조치 방향: …」 줄이 ${actions.length}개(${actions.map((a) => a.line).join(', ')}번째 줄)`);
    for (const { value, line } of actions) {
      if (value === HOLD) {
        if (heldMain.size > 0) {
          notes.push(`자료 불일치로 보류된 쟁점(${[...heldMain].map((id) => `[${id}]`).join(', ')})이 있어 조치 방향을 보류함(${line}번째 줄). 조사관이 확인한 뒤 결정을 고치거나 보강하세요.`);
        } else {
          issues.push(`조치 방향 "보류"는 「${MISMATCH_TAG}」로 보류된 본안 쟁점이 있을 때만 씀(${line}번째 줄)`);
        }
      } else if (value !== decisions.전체_조치) {
        issues.push(`조치 방향 "${value}" 이(가) 조사관 지정 "${decisions.전체_조치}" 과(와) 다름(${line}번째 줄)`);
      }
    }
    if (decisions.제도개선_권고 === true && !improvement) issues.push('제도개선 권고 병행으로 지정했는데 Ⅴ. 조치사항에 제도개선 권고가 없음');
    if (decisions.제도개선_권고 === false && improvement) issues.push('제도개선 권고 미병행으로 지정했는데 Ⅴ. 조치사항에 제도개선 권고가 있음');
  }
  if (fencedCite) {
    notes.push('코드 블록(```/~~~) 안의 근거 번호는 index_sentences.mjs strip 에서 제거되지 않습니다. 제출본을 만들기 전에 코드 블록 표시를 빼세요.');
  }
  if (!sawFacts && !sawMatrix) {
    notes.push('「Ⅲ. 확인된 사실」 구간을 찾지 못해 사실 문장마다 근거 번호가 있는지는 점검하지 않았습니다. 보고서 초안이면 제목을 「## Ⅲ. 확인된 사실」로 쓰세요.');
  }
  if (!citeCount) notes.push('초안에서 근거 번호 인용([S001], [신고-S001] 등)을 찾지 못했습니다.');
  if (uncompared.length) {
    notes.push(`수치·시각이 있지만 근거 번호가 없어 원문과 견주지 못한 줄: ${uncompared.slice(0, 10).join(', ')}번째 줄${uncompared.length > 10 ? ` 외 ${uncompared.length - 10}줄` : ''}`);
  }
  if (citeCount && ![...sources.values()].some((s) => s.speakers.size)) {
    notes.push('원문에 「## 피신고인 문답 요지」처럼 누구의 진술인지 밝힌 제목이 없어 말한 사람은 견주지 못했습니다.');
  }
  return { issues, checks, notes, lines: lines.length, citeCount, quoteCount, dateCount };
}

function hasInvisibleInValue(val) {
  if (typeof val === 'string') {
    ZERO_WIDTH_RE.lastIndex = 0;
    return ZERO_WIDTH_RE.test(val);
  }
  if (Array.isArray(val)) return val.some(hasInvisibleInValue);
  if (val && typeof val === 'object') {
    return Object.entries(val).some(([k, v]) => hasInvisibleInValue(k) || hasInvisibleInValue(v));
  }
  return false;
}

// JSON.parse 는 같은 항목이 두 번 있으면 뒤의 값만 조용히 남긴다. 조사관 결정이 뒤바뀌지 않게 겹친 항목 이름을 찾는다
function duplicateJsonKeys(text) {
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

function loadDecisions(file) {
  const text = readUtf8(file, '결정 파일');
  ZERO_WIDTH_RE.lastIndex = 0;
  if (ZERO_WIDTH_RE.test(text)) {
    throw new UsageError(`"${file}" 에 보이지 않는 제어문자(제로폭·양방향 문자 등)가 들어 있습니다. gate.mjs 로 먼저 검사하세요.`);
  }
  let dec;
  try {
    dec = JSON.parse(text);
  } catch (err) {
    throw new UsageError(`"${file}" 이 JSON 형식이 아닙니다(${err.message}). gate.mjs 로 먼저 검사하세요.`);
  }
  const dupKeys = duplicateJsonKeys(text);
  if (dupKeys.length) {
    throw new UsageError(`"${file}" 에 같은 항목이 두 번 이상 있습니다(${dupKeys.join(', ')}). gate.mjs 로 먼저 검사하세요.`);
  }
  if (hasInvisibleInValue(dec)) {
    throw new UsageError(`"${file}" 에 보이지 않는 제어문자(제로폭·양방향 문자 등)가 들어 있습니다. gate.mjs 로 먼저 검사하세요.`);
  }
  const allowDraft = dec && dec.잠정안_허용 === true;
  const validAllowField = !dec || typeof dec !== 'object' || !('잠정안_허용' in dec) || typeof dec.잠정안_허용 === 'boolean';
  const issueEntries = dec && dec.쟁점 && typeof dec.쟁점 === 'object' && !Array.isArray(dec.쟁점)
    ? Object.values(dec.쟁점)
    : [];
  const ok = dec && typeof dec === 'object' && !Array.isArray(dec) && validAllowField
    && Object.keys(dec).every((k) => TOP_KEYS.includes(k))
    && issueEntries.length > 0
    && issueEntries.every((d) => d && typeof d === 'object' && !Array.isArray(d)
      && Object.keys(d).every((k) => ISSUE_KEYS.includes(k))
      && TREATMENTS.includes(d.처리)
      && (d.처리 === '본안' ? VERDICTS.includes(d.결론) : (d.결론 === undefined || d.결론 === ''))
      && (d.논거 === undefined || typeof d.논거 === 'string'))
    && ACTIONS.includes(dec.전체_조치)
    && typeof dec.제도개선_권고 === 'boolean';
  if (!ok) throw new UsageError(`"${file}" 의 형식이 결정 파일과 다릅니다. gate.mjs 로 먼저 검사하세요.`);
  const usesProvisional = dec.전체_조치 === ACTIONS[0]
    || issueEntries.some((d) => d.처리 === '본안' && d.결론 === VERDICTS[0]);
  if (usesProvisional && !allowDraft) {
    throw new UsageError(`"${file}" 에 AI 잠정 의견·잠정안이 들어 있으나 "잠정안_허용": true 가 아닙니다. gate.mjs 로 먼저 검사하세요.`);
  }
  const mainVerdicts = issueEntries.filter((d) => d.처리 === '본안').map((d) => d.결론);
  const hasAdmitted = mainVerdicts.some((v) => v === '인정' || v === '일부 인정');
  const hasUnfounded = mainVerdicts.includes('불인정');
  const hasDeferred = mainVerdicts.includes('판단유보');
  const allAdmitted = mainVerdicts.length > 0 && mainVerdicts.every((v) => v === '인정');
  const hasAllowableBasis = hasAdmitted || mainVerdicts.includes(VERDICTS[0]);
  if (DISCIPLINE_ACTIONS.includes(dec.전체_조치) && !hasAllowableBasis) {
    throw new UsageError(`"${file}" 에 모순된 결정이 있습니다(인정·일부 인정된 본안 쟁점이 없는데 전체_조치가 "${dec.전체_조치}"). gate.mjs 로 먼저 검사하세요.`);
  }
  if (dec.전체_조치 === '기각(종결)' && hasAdmitted) {
    throw new UsageError(`"${file}" 에 모순된 결정이 있습니다(인정·일부 인정된 본안 쟁점이 있는데 전체_조치가 "기각(종결)"). gate.mjs 로 먼저 검사하세요.`);
  }
  if (dec.전체_조치 === '일부 요구 · 일부 기각' && allAdmitted) {
    throw new UsageError(`"${file}" 에 모순된 결정이 있습니다(본안 쟁점이 모두 "인정"인데 전체_조치가 "일부 요구 · 일부 기각"). gate.mjs 로 먼저 검사하세요.`);
  }
  if (dec.전체_조치 === '기각(종결)' && !hasAdmitted && !hasUnfounded && hasDeferred) {
    throw new UsageError(`"${file}" 에 모순된 결정이 있습니다(본안 쟁점에 불인정 없이 판단유보만 있는데 전체_조치가 "기각(종결)"). gate.mjs 로 먼저 검사하세요.`);
  }
  return dec;
}

function parseArgs(argv) {
  const opts = { src: [], reg: [], decisions: '', strict: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--src' || arg === '--reg' || arg === '--decisions') {
      if (i + 1 >= argv.length) return { error: true };
      if (arg === '--src') opts.src.push(argv[++i]);
      else if (arg === '--reg') opts.reg.push(argv[++i]);
      else opts.decisions = argv[++i];
    } else if (arg.startsWith('--src=')) {
      const v = arg.slice('--src='.length);
      if (!v) return { error: true };
      opts.src.push(v);
    } else if (arg.startsWith('--reg=')) {
      const v = arg.slice('--reg='.length);
      if (!v) return { error: true };
      opts.reg.push(v);
    } else if (arg.startsWith('--decisions=')) {
      const v = arg.slice('--decisions='.length);
      if (!v) return { error: true };
      opts.decisions = v;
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
    loaded.regTexts = loadRegulations(opts.reg);
    if (opts.decisions) decisions = loadDecisions(opts.decisions);
    draft = readUtf8(opts.files[0], '초안');
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`오류: ${err.message}`);
    return 2;
  }
  const result = checkDraft(draft, loaded, decisions);
  const srcInfo = [...loaded.sources].map(([prefix, s]) => `${prefixName(prefix)} ${s.lines.size}줄`).join(', ');
  console.log(`대조 완료: 원문 ${loaded.sources.size}건(${srcInfo}), 초안 ${result.lines}줄, 인용 ${result.citeCount}개, 지적 ${result.issues.length}건, 확인 필요 ${result.checks.length}건`);
  for (const msg of result.issues) console.log(`- ${msg}`);
  for (const msg of result.checks) console.log(`[확인 필요] ${msg}`);
  for (const msg of result.notes) console.log(`[참고] ${msg}`);
  console.log('[참고] 인원·금액·횟수·시각과 부인↔인정·말한 사람은 표현만 보고 견줘 놓치는 오류가 있고, 이름·장소·행위와 문장의 뜻은 대조하지 않습니다. 사람이 확인하세요.');
  if (result.issues.length) return 1;
  if (opts.strict && result.checks.length) return 1;
  console.log(`[OK] 근거 번호 ${result.citeCount}개 · 큰따옴표 인용문 ${result.quoteCount}개 · 연월일 날짜 ${result.dateCount}개를 원문에서 찾음`
    + (decisions ? ' · 최종 판정과 조치 방향이 조사관 결정과 같음' : '')
    + (result.checks.length ? ` · 위 [확인 필요] ${result.checks.length}건은 원문을 보고 판단하세요` : ''));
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
