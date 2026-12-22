// 초안 문장의 수치·시각·연도 없는 날짜·부인↔인정·말한 사람을 근거 줄과 견주는 모듈(check_draft.mjs 가 쓴다. 외부 패키지 없음, Node 18+)
// 표현만 보고 견주므로 결과는 「지적」이 아니라 [확인 필요]다. 계산한 값·바꿔 말한 표현은 맞는데도 나올 수 있고, 못 찾는 오류도 있다

const squash = (s) => String(s).replace(/\s+/g, ' ').trim();
const blank = (m) => ' '.repeat(m.length);

// ── 수치 ────────────────────────────────────────────────────────────────────
// 단위 → 같은 뜻의 단위 묶음. 뒤에 다른 말이 붙어 뜻이 달라지는 경우(3건물·3분기·3회사)는 뺀다
const UNITS = [
  ['명', String.raw`명(?!령|칭|단|의[ \t]*신탁)|사람|인(?=$|[^가-힣]|(?:이|은|의|을|가|과|도|만|으로)(?![가-힣]))`],
  ['회', String.raw`회(?![의사원관기복])|차례|번(?!째|호|지)`],
  ['건', String.raw`건(?!물|강|축|설|조)`],
  ['개월', String.raw`개월|달(?!러|리)`],
  ['개', String.raw`개(?!월|인|년|소|국|사|정|선|최|조|팀|과)|가지`],
  ['매', String.raw`매(?!일|월|년|번|출|입|장|체)|장(?!소|기|애|관|비|려|면|차)`],
  ['쪽', String.raw`쪽|페이지|면(?!담|허|접|제|적|책)`],
  ['층', String.raw`층`],
  ['시간', String.raw`시간`],
  ['분', String.raw`분(?!기|야|석|리|의|류|과|쟁|명|할|담)`],
  ['초', String.raw`초(?!등|과|반|안|기|래|본)`],
  ['일간', String.raw`일간|일[ \t]*(?=동안|이내|이상|이하|연속|치(?![가-힣]))`],
  ['주', String.raw`주간|주일|주(?=$|[^가-힣]|(?:의|가|를|는|에|로|동안|이상|이내)(?![가-힣]))`],
  ['년', String.raw`년(?:간)?(?!도|대|생|[ \t]*\d{1,2}[ \t]*월)`],
  ['%', String.raw`%|퍼센트|프로(?!그|젝|세)`],
  ['km', String.raw`km(?![A-Za-z])|㎞|킬로미터`], ['m', String.raw`m(?![A-Za-z²³])|미터`], ['cm', String.raw`cm(?![A-Za-z])|센티미터|센티`],
  ['kg', String.raw`kg(?![A-Za-z])|㎏|킬로그램`],
  ['세', String.raw`세(?!대|기|무|부|션|트|미)|살(?![가-힣])`],
  ['통', String.raw`통(?!계|장|상|신|지|합|로|제)`], ['병', String.raw`병(?!원|가|력|동|실|과)`], ['잔', String.raw`잔(?!액|고|여|업)`],
];
const NUM = String.raw`(?:\d{1,3}(?:,\d{3})+|\d{1,9})(?:\.\d{1,3})?`;
const UNIT_ALT = UNITS.map(([, pat]) => `(${pat})`).join('|');
// 「3~4명」의 앞 숫자에도 단위를 붙인다. 「제3회」 같은 차례, 문서번호·영문 뒤 숫자는 수량이 아니다
const COUNT_RE = new RegExp(String.raw`(?<![\d.,A-Za-z\-/:]|제|제[ \t])(?:(${NUM})[ \t]*[~∼～\-–][ \t]*)?(${NUM})[ \t]*(?:여[ \t]*)?(?:${UNIT_ALT})`, 'g');
const NATIVE_ONES = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉'];
const NATIVE = Object.fromEntries([...NATIVE_ONES.map((w, i) => [w, i + 1]), ...NATIVE_ONES.map((w, i) => [`열${w}`, i + 11]), ['열', 10], ['스무', 20]]);
// 「두세 번」 → 2와 3
const NATIVE_RANGE = { 한두: [1, 2], 두세: [2, 3], 두서너: [2, 4], 서너: [3, 4], 네댓: [4, 5], 너댓: [4, 5], 대여섯: [5, 6], 예닐곱: [6, 7], 일고여덟: [7, 8] };
const NATIVE_RANGE_RE = new RegExp(String.raw`(?<![가-힣])(${Object.keys(NATIVE_RANGE).join('|')})[ \t]?(?:${UNIT_ALT})`, 'g');
const NATIVE_ALT = Object.keys(NATIVE).sort((a, b) => b.length - a.length).join('|');
// 「세 분기」「두 층위」처럼 단위로 오해할 말이 많아, 고유어 수와 실제로 함께 쓰는 단위만 본다. 「두 분」은 사람, 「몇 가지」는 글쓴이가 묶어 센 말이라 뺀다
const NATIVE_UNITS = new Set(['명', '회', '건', '개월', '개', '매', '시간', '주', '세', '통', '병', '잔']);
const NATIVE_RE = new RegExp(String.raw`(?<![가-힣])(${NATIVE_ALT})[ \t]?(?:${UNIT_ALT})`, 'g');
// 「오후 세 시」「열 시쯤」 → 숫자 시각과 같은 값으로 읽는다(「한시적」「필요시」는 해당 없음)
const NATIVE_CLOCK_RE = new RegExp(String.raw`(?<![가-힣])((?:오전|오후|새벽|아침|낮|점심|저녁|밤)[ \t]*)?(열한|열두|${NATIVE_ONES.join('|')}|열)([ \t]*)시(?=$|[^가-힣]|경|쯤|께|에|부터|까지|이후|이전|정각|의|반)`, 'g');
const MONEY_NUM = String.raw`\d[\d,]{0,14}(?:\.\d{1,3})?`;
const MONEY_RE = new RegExp(String.raw`(?<![\d.,A-Za-z\-/:])(${MONEY_NUM}(?:[ \t]?[조억만천백십]{1,2}(?:[ \t]?${MONEY_NUM})?){0,4})[ \t]?원(?!인|칙|본|문|래|고|장|서|형|격|점|천)`, 'g');
// 수량처럼 보이지만 아닌 것: 조문·호증·쟁점 번호·문항 번호
const NOT_COUNT_RE = /제[ \t]*\d+[ \t]*(?:조(?:[ \t]*의[ \t]*\d+)?|항|호|차|회|장|절|편|부)|\[I\d+\]|(?:첨부|별표|별지|증거|붙임)[ \t]*(?:제[ \t]*)?\d+|^[ \t]*(?:[-*][ \t]+)?\d{1,2}[.)][ \t]/g;

const toNumber = (s) => Number(s.replace(/,/g, ''));
// 「1억 2천만」「2천 5백만」「300만」을 원 단위 값으로
function moneyValue(text) {
  const small = { 천: 1e3, 백: 1e2, 십: 10 };
  const big = { 조: 1e12, 억: 1e8, 만: 1e4 };
  let total = 0;
  let group = 0;
  let num = 0;
  for (const [tok] of text.matchAll(/\d[\d,]*(?:\.\d+)?|[조억만천백십]/g)) {
    if (small[tok]) { group += (num || 1) * small[tok]; num = 0; }
    else if (big[tok]) { total += (group + num || 1) * big[tok]; group = 0; num = 0; }
    else num = toNumber(tok);
  }
  return Math.round(total + group + num);
}

// ── 시각 ────────────────────────────────────────────────────────────────────
const HALF = String.raw`(?:(오전|오후|새벽|아침|낮|점심|저녁|밤)[ \t]*)?`;
const CLOCK_KO_RE = new RegExp(String.raw`${HALF}(?<!\d)(\d{1,2})[ \t]*시(?=$|[^가-힣]|[ \t]*\d{1,2}[ \t]*분|경|쯤|께|에|부터|까지|이후|이전|정각|의|로|가|를|은|와|반)(?:[ \t]*(\d{1,2})[ \t]*분|[ \t]*(반)(?![가-힣]))?[ \t]*(경|쯤|께|전후|무렵)?`, 'g');
const CLOCK_COLON_RE = new RegExp(String.raw`${HALF}(?<![\d:])(\d{1,2}):([0-5]\d)(?::[0-5]\d)?(?![\d:])`, 'g');
// 하루 중 몇 분인지 후보. 오전·오후를 쓰지 않은 「3시」는 3시와 15시를 모두 후보로 둔다
function clockCandidates(half, hour, minute) {
  if (hour > 24) return [];
  const h = hour % 24;
  let hours;
  if (h > 12) hours = [h];
  else if (!half) hours = [h % 12, (h % 12) + 12];
  else if (/오후|저녁|점심/.test(half)) hours = [(h % 12) + 12];
  else if (half === '낮') hours = [h >= 10 && h < 12 ? h : (h % 12) + 12];
  else if (half === '밤') hours = [h >= 6 && h < 12 ? h + 12 : h % 12];
  else hours = [h % 12];
  return hours.map((x) => x * 60 + minute);
}
// 분을 쓰지 않았거나 「경」을 붙인 시각은 대략 말한 것이므로 30분 안이면 같은 시각으로 본다
const sameClock = (draft, src) => draft.at.some((a) => src.at.some((b) => (draft.rough ? Math.abs(a - b) <= 30 : a === b)));

// 근거의 개수를 센 표현인지(「참고인 3명」「증거 2건」) 앞뒤 말을 함께 본다
const EVIDENCE_COUNT_RE = /참고인|목격자|진술|증언|증거|자료|녹취/;
// 글에서 수치와 시각을 뽑는다. source: 원문 쪽이면 「한 번」「두 사람」도 센다. 초안에서는 관용 표현·앞서 나온 사람을 가리키는 말이라 보지 않는다
export function extractValues(text, { source = false } = {}) {
  let rest = String(text).replace(NOT_COUNT_RE, blank)
    .replace(NATIVE_CLOCK_RE, (m, half, word) => `${half || ''}${NATIVE[word]}시`);
  const clocks = [];
  const counts = [];
  const addClock = (m, half, hour, minute, rough) => {
    const at = clockCandidates(half, Number(hour), Number(minute || 0));
    if (at.length) clocks.push({ raw: squash(m), at, rough });
    return blank(m);
  };
  rest = rest.replace(CLOCK_COLON_RE, (m, half, h, min) => addClock(m, half, h, min, false));
  rest = rest.replace(CLOCK_KO_RE, (m, half, h, min, ban, rough) => addClock(m, half, h, ban ? 30 : min, Boolean(rough) || !(min || ban)));
  rest = rest.replace(MONEY_RE, (m, amount) => {
    counts.push({ raw: squash(m), key: `원|${moneyValue(amount)}` });
    return blank(m);
  });
  const ofEvidence = (m) => EVIDENCE_COUNT_RE.test(rest.slice(Math.max(0, m.index - 12), m.index + m[0].length + 12));
  const unitOf = (groups) => UNITS[groups.findIndex((g) => g !== undefined)][0];
  for (const m of rest.matchAll(COUNT_RE)) {
    const unit = unitOf(m.slice(3, 3 + UNITS.length));
    for (const num of [m[1], m[2]]) {
      if (num === undefined) continue;
      const value = toNumber(num);
      if (unit === '년' && value >= 1900) continue; // 연도
      counts.push({ raw: squash(m[0]), key: `${unit}|${value}`, unit, value, ofEvidence: ofEvidence(m) });
    }
  }
  for (const m of rest.matchAll(NATIVE_RANGE_RE)) {
    const unit = unitOf(m.slice(2, 2 + UNITS.length));
    if (!NATIVE_UNITS.has(unit) || (!source && /^한두/.test(m[0]))) continue;
    for (const value of NATIVE_RANGE[m[1]]) counts.push({ raw: squash(m[0]), key: `${unit}|${value}`, unit, value });
  }
  for (const m of rest.matchAll(NATIVE_RE)) {
    const value = NATIVE[m[1]];
    const unit = unitOf(m.slice(2, 2 + UNITS.length));
    if (!NATIVE_UNITS.has(unit)) continue;
    if (!source && (value === 1 || /가지$/.test(m[0]) || (value === 2 && /사람$/.test(m[0])))) continue;
    counts.push({ raw: squash(m[0]), key: `${unit}|${value}`, unit, value, ofEvidence: ofEvidence(m) });
  }
  return { clocks, counts };
}

export function mergeValues(list) {
  return { clocks: list.flatMap((v) => v.clocks), keys: new Set(list.flatMap((v) => v.counts.map((c) => c.key))) };
}

// 초안 한 줄의 수치·시각을 근거 줄(near) → 원문 전체(all) 순서로 찾는다. citeCount: 이 줄이 단 근거의 개수(「참고인 3명」처럼 근거 수를 센 값은 인정)
export function compareValues(draft, near, all, citeCount = 0) {
  const out = [];
  const report = (what, raw, inAll) => out.push(`${what} "${raw}" 이(가) ${near ? (inAll ? '근거 줄에는 없고 다른 원문 줄에 있음. 근거 번호가 맞는지' : '원문에 없음. 옮겨 적은 값인지') : '원문에 없음. 옮겨 적은 값인지'} 확인하세요`);
  for (const c of draft.clocks) {
    if ((near || all).clocks.some((s) => sameClock(c, s))) continue;
    report('시각', c.raw, near && all.clocks.some((s) => sameClock(c, s)));
  }
  const seen = new Set();
  for (const c of draft.counts) {
    if (seen.has(c.key) || (near || all).keys.has(c.key)) continue;
    if (['명', '건', '개'].includes(c.unit) && c.ofEvidence && c.value === citeCount) continue;
    seen.add(c.key);
    report('수치', c.raw, near && all.keys.has(c.key));
  }
  return out;
}

// ── 말한 사람 · 부인↔인정 ─────────────────────────────────────────────────────
const ROLE_PAT = '(?:피신고인|피진정인|피조사인|피민원인|신고인|진정인|제보자|민원인|참고인|목격자|증인|피해자)';
const ROLE_RE = new RegExp(ROLE_PAT, 'g');
const roleKey = (r) => {
  if (/^피(?!해)/.test(r)) return '피신고인';
  if (/참고인|목격자|증인/.test(r)) return '참고인';
  return '신고인'; // 신고인과 피해자는 같은 사람인 사건이 많아 구분하지 않는다
};
export const rolesIn = (s) => new Set((String(s).match(ROLE_RE) || []).map(roleKey));
const STATEMENT_HEAD_RE = /진술|문답|소명|답변|면담|확인서|조사[ \t]*(?:내용|요지|결과)/;
const HEADING_RE = /^[ ]{0,3}(#{1,6})[ \t]+(.*)$/;
const LINE_SPEAKER_RE = new RegExp(`^[-*• \\t|]*(?:\\*\\*)?(${ROLE_PAT})(?:[ \\t]*[가-힣○OA-Z]{1,4})?(?:\\*\\*)?[ \\t]*[:：][ \\t]*(.{20,})$`);

// 색인본의 줄마다 누구의 진술인지. 「## 3. 피신고인 … 문답 요지」 제목 아래 줄과 「피신고인: …」로 시작하는 긴 줄만 정한다(모르면 비움)
export function lineSpeakers(text, entries) {
  const byLine = new Map(entries.map((e) => [e.line, e]));
  const speakers = new Map();
  let current = '';
  let level = 0;
  String(text).split('\n').forEach((line, idx) => {
    const h = line.match(HEADING_RE);
    if (h) {
      const roles = rolesIn(h[2]);
      if (roles.size === 1 && STATEMENT_HEAD_RE.test(h[2])) { [current] = roles; level = h[1].length; }
      else if (h[1].length <= level) { current = ''; level = 0; }
      return;
    }
    const e = byLine.get(idx + 1);
    if (!e) return;
    const own = e.text.match(LINE_SPEAKER_RE);
    const who = own ? roleKey(own[1]) : current;
    if (who) speakers.set(e.num, who);
  });
  return speakers;
}

const NAME_OPT = String.raw`(?:[ \t]+[가-힣○]{2,4}?)?`;
const TOPIC_RE = new RegExp(`(${ROLE_PAT})${NAME_OPT}[ \\t]*(?:은|는|도)(?![가-힣])`, 'g');
const VERB_END = String.raw`(?:했|하였|한다|합니다|함|하고|하며|하나|하지만|한(?=[ \t])|하여)`;
const SAY_VERB_RE = new RegExp(String.raw`(?:(?<!불)(인정|시인)|(부인)|진술|주장|답변|소명|말)${VERB_END}`, 'g');
const NOUN_CLAIM_RE = new RegExp(`(${ROLE_PAT})${NAME_OPT}(?:의)?[ \\t]*(?:(인정|시인)|(부인)|진술|주장|답변|소명)(?=$|[ \\t]*$|[ \\t]*(?:과|와|이|은|및|·|,|에서|뿐|에[ \\t]*(?:따르면|의하면)))`, 'g');
const CELL_CLAIM_RE = new RegExp(`(${ROLE_PAT})${NAME_OPT}[ \\t]*[:：]`, 'g');
const last = (it) => { let x = null; for (const m of it) x = m; return x; };

// 근거 번호 바로 앞 문장이 「누가」 「인정/부인」했다고 쓰는지. 분명하지 않으면 비워 둔다
export function readClaim(segment) {
  const sent = segment.trim().split(/(?<=[가-힣][.?!])[ \t]+/).pop();
  const verb = last(sent.matchAll(SAY_VERB_RE));
  const noun = last(sent.matchAll(NOUN_CLAIM_RE));
  if (verb && (!noun || verb.index > noun.index)) {
    const topic = last(sent.slice(0, verb.index).matchAll(TOPIC_RE));
    if (topic) return { who: roleKey(topic[1]), stance: verb[1] ? 'admit' : verb[2] ? 'deny' : '', text: sent.slice(topic.index + topic[0].length) };
    return { who: '', stance: '', text: sent };
  }
  if (noun) return { who: roleKey(noun[1]), stance: noun[2] ? 'admit' : noun[3] ? 'deny' : '', text: sent };
  const cell = last(sent.matchAll(CELL_CLAIM_RE));
  if (cell) return { who: roleKey(cell[1]), stance: '', text: sent };
  return { who: '', stance: '', text: sent };
}

const NEGATIVE_RE = /부인|지(?:는|도|를)?[ \t]*(?:않|못)|없(?:다|었|음|고|으며|으나|습니다|는)|아니(?:다|라|고|었|며|므로|에요)|아닙니다|아님|아닌|안[ \t]*(?:했|하였|함)|사실무근|허위|거짓|모른다|모르|다르(?:다|고|며|므로)|다릅니다|다름|오해|억울|거부|반박/;
const POSITIVE_RE = /인정(?!하지[ \t]*(?:않|못)|할[ \t]*수[ \t]*없|받지)|시인|사실이(?:다|고|며|라고)|맞(?:다|고|습니다)|반성/;
const CLAIM_NEG_RE = /않|못|없|아니|불참|미이행|미제출|미보고/;
const STOP_RE = new RegExp(`${ROLE_PAT}|사실|진술|인정|부인|시인|주장|답변|\\d+`, 'g');
const grams = (s) => {
  const t = String(s).replace(STOP_RE, ' ').replace(/[^가-힣A-Za-z ]/g, ' ');
  const set = new Set();
  for (const w of t.split(/\s+/)) for (let i = 0; i < w.length - 1; i += 1) set.add(w.slice(i, i + 2));
  return set;
};
// 근거 줄에서 초안 문장과 가장 많이 겹치는 문장. 「일부는 인정하고 일부는 부인」한 줄에서 어느 쪽 이야기인지 고른다
function closestSentence(claim, texts) {
  const want = grams(claim);
  let best = { text: '', score: 0 };
  if (!want.size) return best;
  for (const t of texts) {
    for (const s of t.split(/(?<=[가-힣][.?!])[ \t]+/)) {
      const got = grams(s);
      let hit = 0;
      for (const g of want) if (got.has(g)) hit += 1;
      if (hit / want.size > best.score) best = { text: s, score: hit / want.size };
    }
  }
  return best;
}

// 초안의 한 근거 표시(그 앞 문장 + 가리키는 원문 줄들)를 견준다. expected: 표 머리글이 정한 진술자(「피신고인 진술」 칸)
export function compareStatement(segment, cited, expected = null) {
  const out = [];
  const claim = readClaim(segment);
  const known = cited.filter((c) => c.speaker);
  const labels = cited.map((c) => c.label).join(', ');
  const want = claim.who ? new Set([claim.who]) : expected;
  if (want && want.size && known.length && known.every((c) => !want.has(c.speaker))) {
    out.push(`${known.map((c) => c.label).join(', ')} 은(는) ${[...new Set(known.map((c) => c.speaker))].join('·')} 진술인데 초안은 ${[...want].join('·')}의 말로 씀. 말한 사람이 맞는지 확인하세요`);
  }
  if (claim.stance && cited.length) {
    const near = closestSentence(claim.text, cited.map((c) => c.text));
    const neg = NEGATIVE_RE.test(near.text);
    const pos = POSITIVE_RE.test(near.text);
    if (claim.stance === 'admit' && near.score >= 0.2 && neg && !pos && !CLAIM_NEG_RE.test(claim.text)) {
      out.push(`${labels} 은(는) 부인·부정하는 내용으로 보이는데 초안은 "인정"으로 씀. 원문을 확인하세요`);
    }
    if (claim.stance === 'deny' && ((near.score >= 0.2 && pos && !neg) || !cited.some((c) => NEGATIVE_RE.test(c.text)))) {
      out.push(`${labels} 은(는) 부인하는 내용이 보이지 않는데 초안은 "부인"으로 씀. 원문을 확인하세요`);
    }
  }
  return out;
}
