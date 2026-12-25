import { sql, init, kst, parseFeeds, loadFeed, cleanBy } from './lib.mjs';
const G = 'https://generativelanguage.googleapis.com/v1beta/models/';
const call = (m, b) => fetch(G + m + ':generateContent', { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify(b), signal: AbortSignal.timeout(300000) }).then(r => r.json()).then(j => { if (j.error) { const e = new Error(j.error.message); e.code = j.error.code; e.status = j.error.status; throw e; } return j; });
// ---- 무료 한도 보호: 요청 사이에 쉬고(CALL_GAP_SEC, 기본 60초), 한도 오류면 기다렸다 다시, 그래도 안 되면 낮은 버전 모델로 ----
const sleep = ms => new Promise(r => setTimeout(r, ms));
const GAP = () => Math.max(0, +(process.env.CALL_GAP_SEC ?? 60)) * 1000;
const RUN = { last: 0, deadline: 0, fallback: null, note: async () => {} };
const retryable = e => [429, 500, 503, 504].includes(e.code) || /RESOURCE_EXHAUSTED|UNAVAILABLE|DEADLINE/i.test(e.status || '') || /quota|exceeded|overloaded|high demand|rate.?limit|timeout|aborted|fetch failed/i.test(String(e.message) + (e.name || ''));
async function callSafe(body, gapMs) {
  const wait = gapMs - (Date.now() - RUN.last); // 앞선 요청으로부터 간격 확보
  if (RUN.last && wait > 0) { await RUN.note(`다음 요청까지 ${Math.ceil(wait / 1000)}초 쉬어요(무료 한도 보호)`); await sleep(wait); }
  const primary = process.env.TEXT_MODEL;
  const fallbacks = (process.env.TEXT_MODEL_FALLBACK || 'gemini-2.5-flash-lite,gemini-2.5-flash').split(',').map(x => x.trim()).filter(x => x && x !== primary);
  let last;
  const tries = RUN.fallback ? 1 : 3; // 이미 낮은 모델로 넘어간 적이 있으면 기본 모델은 한 번만 가볍게 시도
  for (let n = 0; n < tries; n++) { // 기본 모델: 한도 오류면 65초 기다렸다 최대 3번
    try { RUN.last = Date.now(); return await call(primary, body); }
    catch (e) {
      last = e; if (!retryable(e)) throw e;
      const perDay = /per.?day|daily/i.test(e.message);
      if (n === tries - 1 || perDay || Date.now() + 65000 > RUN.deadline) break; // 하루 한도거나 시간이 부족하면 바로 낮은 버전으로
      await RUN.note(`한도 때문에 65초 기다렸다 다시 해요(${n + 1}/3)`); await sleep(65000);
    }
  }
  for (const m of fallbacks) { // 낮은 버전 모델
    try { await RUN.note(`${primary} 대신 ${m} 모델로 만들어요`); RUN.last = Date.now(); const j = await call(m, body); RUN.fallback = m; return j; }
    catch (e) { last = e; if (!retryable(e)) continue; }
  }
  throw new Error('AI 호출 한도 때문에 만들지 못했어요(' + String(last.message).slice(0, 120) + '). 잠시 뒤 다시 시도해 주세요');
}
const txt = j => (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
async function og(url) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return {};
    const h = await r.text();
    const m = p => (h.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + p + '["\'][^>]*content=["\']([^"\']+)["\']', 'i')) ||
      h.match(new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + p + '["\']', 'i')) || [])[1];
    const img = m('og:image');
    const dec = t => t.replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const region = (h.match(/<article[\s\S]*?<\/article>/i) || [h.replace(/<(script|style|nav|footer|header|aside)[\s\S]*?<\/\1>/gi, ' ')])[0];
    const text = [...region.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(x => dec(x[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
      .filter(t => t.length >= 25 && !/무단\s*전재|재배포|저작권|Copyright|구독|댓글|광고|@[\w.-]+\.|ⓒ|All rights/i.test(t)).join(' ');
    return { url: r.url, text: text.slice(0, 2500), textLen: text.length, img: img && new URL(img, r.url).href, site: m('og:site_name'), author: m('author') || m('article:author') || m('dable:author'), desc: (m('og:description') || m('description') || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'") };
  } catch { return {}; }
}
// Gemini 응답을 JSON으로 읽습니다. JSON 모드로 요청하고, 형식이 깨졌으면 이유를 알려 주며 최대 3번까지 다시 요청합니다.
function parseJson(t) {
  t = String(t).replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '');
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('JSON이 없어요: ' + t.slice(0, 80));
  try { return JSON.parse(m[0]); } catch (e) { return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); }
}
async function askJson(prompt) {
  let last = '';
  for (let n = 0; n < 3; n++) {
    const text = prompt + '\n\n주의: 문자열 안에는 큰따옴표(")를 쓰지 말고 작은따옴표(\')를 쓰세요. 줄바꿈은 \\n으로 쓰고, 마지막 항목 뒤에 쉼표를 붙이지 마세요.' + (n ? `\n(이전 응답이 올바른 JSON이 아니었어요: ${last}. 같은 내용을 올바른 JSON으로 다시 출력하세요.)` : '');
    const t = txt(await callSafe({ contents: [{ parts: [{ text }] }], generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 16000 } }, n ? 5000 : GAP()));
    try { return parseJson(t); } catch (e) { last = e.message.slice(0, 100); console.error('JSON 읽기 실패(' + (n + 1) + '/3):', last); }
  }
  throw new Error('모델이 올바른 JSON을 3번 모두 돌려주지 않았어요(' + last + '). 잠시 뒤 다시 시도해 주세요');
}
// 오늘의 책 후보: 예스24 Open API의 청소년 분야 베스트셀러 + 신상품 (YES24_API_KEY가 있을 때).
// 분야 번호는 분류 목록에서 '청소년'을 자동으로 찾고, 직접 정하려면 YES24_CATEGORY_ID를 넣으세요.
const Y24 = 'https://apis.yes24.com/v1/';
const y24 = path => fetch(Y24 + path, { headers: { 'X-Api-Key': process.env.YES24_API_KEY }, signal: AbortSignal.timeout(20000) }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok || j.success === false) throw new Error(`예스24 ${r.status} ${j.errorCode || ''} ${j.message || ''}`.trim()); return j.data; });
async function y24Category() {
  if (process.env.YES24_CATEGORY_ID) return process.env.YES24_CATEGORY_ID;
  const L = (await y24('category/list')).data || [];
  const hit = L.filter(c => /청소년/.test(c.categoryName) && /^국내도서/.test(c.categoryFullPath || '')).sort((x, y) => String(x.categoryFullPath).length - String(y.categoryFullPath).length)[0];
  if (!hit) throw new Error('예스24 분류 목록에서 청소년 분야를 찾지 못했어요. YES24_CATEGORY_ID를 직접 넣어 주세요');
  return hit.categoryId;
}
async function bookCandidates() {
  if (!process.env.YES24_API_KEY) return null;
  try {
    const cid = await y24Category();
    const map = kind => data => (data.items || [])
      .map(b => ({ title: b.title, author: b.author, publisher: b.publisher, cover: b.cover, link: b.link, adult: b.adultYn === 'Y', description: b.contentDetail?.bookIntroduction || b.contentDetail?.bookSummary || '', kind }))
      .filter(b => b.title && !b.adult && b.description.length > 20);
    const [best, fresh] = await Promise.all([
      y24(`category/bestseller?categoryId=${cid}&pageSize=50`).then(map('청소년 베스트셀러')).catch(e => (console.error(e.message), [])),
      y24(`category/newproduct?categoryId=${cid}&sort=RegDate&pageSize=50`).then(map('청소년 신간')).catch(e => (console.error(e.message), []))
    ]);
    return { best, fresh };
  } catch (e) { console.error('예스24 목록 실패:', e.message); return null; }
}
const cleanTitle = t => String(t).replace(/\s+-\s+.*$/, '').trim();
const cleanAuthor = a => String(a || '').replace(/\s*\([^)]*\)/g, '').replace(/\s+(저|지음|글|그림)$/, '').replace(/\s+/g, ' ').trim();
// AI가 말한 책이 실제로 있는지 예스24 검색(없으면 카카오 책 검색)으로 확인하고, 실제 책 정보(제목·저자·표지·링크·설명)를 돌려줍니다. 못 찾으면 null.
async function verifyBook(title, author) {
  const q = nz(cleanTitle(title));
  if (q.length < 2) return null;
  const a0 = nz(cleanAuthor(author).split(/[,·&]/)[0]);
  const okTitle = t => { const x = nz(cleanTitle(t)); return x.length >= 2 && (x === q || (Math.min(x.length, q.length) >= 4 && (x.startsWith(q) || q.startsWith(x)))); };
  const okAuthor = au => !a0 || nz(cleanAuthor(au)).includes(a0.slice(0, 3));
  if (process.env.YES24_API_KEY) {
    try {
      const items = (await y24(`goods/itemList?query=${encodeURIComponent(title)}&category=BOOK&pageSize=10`)).items || [];
      const b = items.find(x => okTitle(x.title) && okAuthor(x.author) && x.adultYn !== 'Y');
      if (b) return { title: cleanTitle(b.title), author: cleanAuthor(b.author), publisher: b.publisher, cover: b.cover, link: b.link, description: b.contentDetail?.bookIntroduction || b.contentDetail?.bookSummary || '', source: 'yes24' };
    } catch (e) { console.error('예스24 책 검색 실패:', e.message); }
  }
  if (process.env.KAKAO_REST_KEY) {
    const k = await fetch('https://dapi.kakao.com/v3/search/book?target=title&size=10&query=' + encodeURIComponent(title), { headers: { Authorization: 'KakaoAK ' + process.env.KAKAO_REST_KEY } }).then(r => r.json()).catch(() => ({}));
    const b = (k.documents || []).find(x => okTitle(x.title) && okAuthor((x.authors || []).join(', ')));
    if (b) return { title: cleanTitle(b.title), author: (b.authors || []).join(', '), publisher: b.publisher, cover: b.thumbnail, link: b.url, description: b.contents || '', source: 'kakao' };
  }
  return null;
}
// 신문 배치(v2, 4쪽): 1쪽 환경·과학 / 2쪽 경제·사회 / 3쪽 스포츠·문화 / 4쪽 교육·인공지능
const SL2 = ['환경', '과학', '경제', '사회', '스포츠', '문화', '교육', '인공지능'];
const SL1 = ['과학', '경제', '스포츠', '문화', '국제', '사회']; // 예전(3쪽) 신문
const SL = [...new Set([...SL2, ...SL1])];
// 환경·교육·인공지능은 키워드로 모든 신문 기사에서 찾습니다. 다른 섹션은 이 주제 기사를 쓰지 않아 내용이 겹치지 않아요.
const TOPIC = {
  환경: /기후|환경|탄소|온실가스|미세먼지|재활용|플라스틱|쓰레기|폭염|생태|멸종|친환경|녹색|오염|재생에너지|태양광|분리배출|탄소중립|지구온난화|갯벌|습지|산불|가뭄|홍수|야생동물|해양|빙하|해수면/,
  교육: /학교|학생|교육|교사|교원|수능|입시|학급|돌봄|늘봄|초등|중학|고교|방학|급식|교과서|학습|학원|사교육|어린이집|유치원|문해력|대학/,
  인공지능: /인공지능|(?<![A-Za-z])AI(?![A-Za-z])|챗GPT|ChatGPT|생성형|로봇|딥러닝|머신러닝|알고리즘|자율주행|LLM|오픈AI|딥시크|제미나이|클로드/,
};
// 어린이 신문 기사를 분야별로 나누는 키워드(어린이 신문 RSS에는 분야 구분이 없을 때 씁니다)
const KW = {
  과학: /과학|우주|로켓|탐사|연구|실험|발견|공룡|화석|천문|위성|바이러스|뇌|유전자|물리|화학|생물|발명|기술|동물|식물/,
  경제: /경제|돈|물가|금리|저축|예금|투자|주식|환율|무역|수출|소비|용돈|은행|세금|가격|시장|기업|장사|가게/,
  사회: /안전|복지|인구|교통|도시|마을|법|규칙|지역|이웃|봉사|인권|다문화|노인|장애|가족|직업/,
  스포츠: /스포츠|경기|선수|올림픽|월드컵|축구|야구|농구|배구|대회|우승|금메달|리그|체육|운동/,
  문화: /문화|예술|전시|박물관|공연|영화|음악|책|도서|전통|축제|미술|웹툰|한글|유산|동화|놀이/,
};
const HINT = {
  환경: '기후·재활용·생태·에너지 소식. 학생이 할 수 있는 실천을 생각해 보기에 넣으세요.',
  교육: '학교·학습·교육 제도 소식. 무엇이 바뀌는지, 학생에게 어떤 의미인지를 쉽게 쓰세요.',
  인공지능: 'AI가 무엇인지 쉬운 비유로 설명하고, 안전하게 쓰는 방법도 덧붙이세요. 과장이나 공포를 주는 표현은 피하세요.',
};
const BAD = /사망|숨져|숨진|살해|살인|총격|테러|폭격|참사|성폭|성추행|학대|마약|자살|시신|폭행|흉기|도박|음주운전|전사|공습/; // 어린이 신문에 맞지 않는 제목은 건너뜁니다
const DAY = 864e5;
const norm = u => String(u || '').replace(/[?#].*$/, '').replace(/\/$/, '');
// 출처 이름: 어린이 신문과 일반 신문을 구분해서 적어요 (예: 어린이조선일보 / 조선일보)
const SRC = [
  [/(^|\.)kid\.chosun\.com|myhome\.chosun\.com\/kid|kids?\.chosun/, '어린이조선일보'], [/chosun\.com/, '조선일보'],
  [/kids\.donga\.com/, '어린이동아'], [/science\.donga\.com/, '과학동아'], [/donga\.com/, '동아일보'],
  [/econoi\.com/, '어린이경제신문'], [/sonyun|kidshankook/, '소년한국일보'], [/hani\.co\.kr/, '한겨레'], [/yna\.co\.kr|yonhapnews/, '연합뉴스'],
  [/joongang|joins\.com/, '중앙일보'], [/khan\.co\.kr/, '경향신문'], [/hankookilbo/, '한국일보'], [/kbs\.co\.kr/, 'KBS'], [/mbc\.co\.kr|imbc/, 'MBC'], [/sbs\.co\.kr/, 'SBS'],
];
const srcName = (it, o, url) => {
  const u = String(o?.url || url || '');
  const hit = SRC.find(([re]) => re.test(u));
  if (hit) return hit[1];
  const n = o?.site || host(u);
  return it?.kids && !/어린이|키즈|kid|소년/i.test(n) ? n + ' (어린이 기사)' : n;
};
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const tok = t => new Set(String(t).match(/[가-힣A-Za-z0-9]{2,}/g) || []);
const sameStory = (a, b) => { const A = tok(a), B = tok(b); let n = 0; for (const w of A) if (B.has(w)) n++; return n >= 3 && n / Math.min(A.size, B.size) >= 0.6; }; // 같은 소식인지(더 엄격)
const similar = (a, b) => { const A = tok(a), B = tok(b); let n = 0; for (const w of A) if (B.has(w)) n++; return n >= 2 && n / Math.min(A.size, B.size) >= 0.4; };
const nz = s => String(s || '').replace(/[\s·:,.!?'"「」『』()\-]/g, '');
export default async (req) => {
  const body = await req.json().catch(() => ({}));
  const date = body.date || kst();
  const ok = process.env.ADMIN_PASSWORD && (req.headers.get('x-key') || '').trim() === process.env.ADMIN_PASSWORD.trim();
  if (!ok) {
    console.error('x-key 불일치');
    await sql`UPDATE issues SET status='failed', data=COALESCE(data,'{}'::jsonb) || jsonb_build_object('error','x-key 불일치: ADMIN_PASSWORD 값(앞뒤 공백 등)을 확인하세요'::text) WHERE date=${date} AND status='generating'`.catch(e => console.error('상태 기록 실패', e.message));
    return;
  }
  const stage = s => sql`UPDATE issues SET data=COALESCE(data,'{}'::jsonb) || jsonb_build_object('stage', ${s}::text), updated_at=now() WHERE date=${date} AND status='generating'`.catch(e => console.error('상태 기록 실패', e.message));
  Object.assign(RUN, { last: 0, deadline: Date.now() + 13 * 60000, fallback: null, note: stage });
  let parts = null, hadPrev = false; // 부분 재생성: 'a0'~'a5'(기사), 'idiom', 'book', 'quiz', 'extra'
  try {
  await init();
  const old = await sql`SELECT status, data FROM issues WHERE date=${date}`;
  if (old[0] && !body.force) return;
  const prev = old[0] && Array.isArray(old[0].data?.articles) && old[0].data.articles.length >= 4 ? old[0].data : null;
  hadPrev = !!prev;
  if (prev && Array.isArray(body.parts) && body.parts.length) parts = new Set(body.parts);
  const want = k => !parts || parts.has(k);
  const v2 = parts ? (prev.v || 0) >= 2 : true; // 예전 신문(3쪽)은 예전 모양을 유지해요
  const NS = v2 ? 8 : 6, SLV = v2 ? SL2 : SL1;
  const slots = [...Array(NS).keys()].filter(i => want('a' + i));
  await stage('함수 시작');

  const recent = await sql`SELECT data FROM issues WHERE date >= to_char(${date}::date - 30, 'YYYY-MM-DD') AND jsonb_typeof(data->'articles') IS NOT NULL`;
  const pastArts = recent.flatMap(r => r.data.articles).filter(Boolean);
  const seen = new Set(pastArts.map(a => norm(a.link || a.url)));
  const seenTitles = pastArts.flatMap(a => [a.srcTitle, a.title]).filter(Boolean); // 원래 기사 제목 + 아이들용 제목
  const isRepeat = i => seen.has(norm(i.link)) || seenTitles.some(t => sameStory(i.title, t));
  const usedIdioms = [...new Set(recent.flatMap(r => [...(r.data.idioms || []), r.data.idiom].map(x => x?.word)).filter(Boolean))].join(', ');
  const usedHangul = [...new Set(recent.flatMap(r => (r.data.extra?.hangul || []).map(x => x?.word)).filter(Boolean))].join(', ');
  const bookRows = await sql`SELECT data->'book'->>'title' AS t FROM issues WHERE date >= to_char(${date}::date - 365, 'YYYY-MM-DD') AND data->'book' IS NOT NULL`;
  const usedBookList = [...new Set(bookRows.map(r => r.t).filter(Boolean))];
  const usedBooks = usedBookList.join(', ');
  const usedKeys = new Set(usedBookList.map(nz));

  // ---- 기사 후보 고르기 (RSS): 어제 나온 기사 중 '핵심' 기사 ----
  // RSS에는 조회수가 없어서, ①신문사 '많이 본 뉴스' RSS(인기=)에 든 기사, ②여러 신문이 함께 다룬 소식을 높게 칩니다.
  const items = {};
  if (slots.length) {
    const feeds = parseFeeds();
    if (!Object.entries(feeds).some(([k, v]) => k !== '인기' && v.length)) throw new Error('RSS_FEEDS가 비어 있어요. Netlify 환경변수 RSS_FEEDS를 입력하세요');
    const d0 = Date.parse(date + 'T00:00:00+09:00'); // 오늘 0시(KST). 어제 = [d0-1일, d0)
    const pop = new Set((await Promise.all(feeds.인기.map(u => loadFeed(u).catch(() => [])))).flat().map(i => norm(i.link)));
    const cache = {};
    const raw = k => cache[k] ||= Promise.all((feeds[k] || []).map(u => loadFeed(u).catch(e => (console.error(e.message), [])))).then(r => r.flat().map(i => ({ ...i, host: host(i.link) })));
    const dedupe = l => [...new Map(l.map(i => [norm(i.link), i])).values()];
    const general = () => cache.__g ||= Promise.all(['과학', '문화', '사회', '경제', '스포츠', '국제', '종합', '어린이'].map(raw)).then(r => dedupe(r.flat()));
    const hits = (re, i) => re.test(i.title) || ((i.summary.match(new RegExp(re.source, 'g')) || []).length >= 3);
    // 환경·교육·인공지능: 전용 RSS + 모든 신문 기사 중 키워드에 맞는 기사 / 나머지 섹션: 이 3가지 주제는 뺍니다
    // 어린이 신문 기사: 그 분야 전용 주소 + 분야 구분 없는 어린이 신문 기사 중 키워드가 맞는 것
    const kidsPool = async sec => {
      const re = TOPIC[sec] || KW[sec];
      const mixed = (await raw('어린이')).filter(i => hits(re, i));
      return dedupe([...(await raw('어린이' + sec)), ...mixed]).filter(i => TOPIC[sec] || !Object.values(TOPIC).some(t => t.test(i.title)));
    };
    const pool = async sec => TOPIC[sec] ? dedupe([...(await raw(sec)), ...(await general()).filter(i => hits(TOPIC[sec], i))]) : (await raw(sec)).filter(i => !Object.values(TOPIC).some(re => re.test(i.title)));
    const pick = async (sec, tier = 'adult') => {
      const all = await (tier === 'kids' ? kidsPool(sec) : pool(sec));
      const ok = all.filter(i => !isRepeat(i) && !BAD.test(i.title));
      let c = ok.filter(i => i.time >= d0 - DAY && i.time < d0);          // 1순위: 어제 기사
      if (!c.length) c = ok.filter(i => i.time >= d0 - 2 * DAY);          // 2순위: 최근 이틀
      if (!c.length && tier === 'kids') c = ok.filter(i => i.time >= d0 - 7 * DAY); // 어린이 신문은 매일 나오지 않아 1주일까지 봐요
      if (!c.length) c = ok;
      if (!c.length) return null;
      const score = i => {
        const popular = pop.has(norm(i.link));
        const others = new Set(all.filter(o => o.host !== i.host && Math.abs(o.time - i.time) < 2 * DAY && similar(i.title, o.title)).map(o => o.host)).size;
        return { v: (popular ? 5 : 0) + others * 2, hot: popular ? '🔥 많이 본 뉴스' : others ? '📰 여러 신문이 함께 다룬 소식' : '' };
      };
      const sc = c.map(i => ({ i, ...score(i) })).sort((x, y) => y.v - x.v || y.i.time - x.i.time);
      const top = sc.filter(x => x.v === sc[0].v).slice(0, 3); // 점수가 같으면 최신순 상위 3개 중 무작위 → 여러 사이트가 섞이도록
      const w = top[Math.floor(Math.random() * top.length)];
      return { ...w.i, hot: w.hot || (tier === 'kids' ? '🧒 어린이 신문 기사' : ''), kids: tier === 'kids' };
    };
    const alt = { 과학: '문화', 문화: '과학', 사회: '경제', 경제: '사회', 국제: '사회', 환경: '과학', 교육: '사회', 인공지능: '과학' };
    // 제목만 있는 기사(속보·긴급 등)는 학생이 원문을 눌러도 알 수 있는 내용이 없으므로 뺍니다.
    const distinct = (t, title) => String(t || '').replace(title, ' ').replace(/[\s\[\]()·,.…"'‘’“”-]+/g, ' ').trim().length;
    const usable = async (sec, label, tier) => {
      for (let n = 0; n < 8; n++) {
        const it = await pick(sec, tier);
        if (!it) return null;
        seen.add(norm(it.link)); seenTitles.push(it.title);
        const o = await og(it.link);
        const reachable = !!o.url, body = o.text || '', own = distinct(it.summary, it.title), desc = distinct(o.desc, it.title);
        const real = body.length >= 300 || own >= 150 || desc >= 150 || (!reachable && own >= 100);
        if (!real) { console.error(`본문이 거의 없어 건너뜀: ${it.title} (원문 ${body.length}자, 요약 ${own}자)`); continue; }
        it.summary = (body.length >= 300 ? body : (own >= desc ? it.summary : o.desc)).slice(0, 1200);
        if (!it.img && o.img) it.img = o.img;
        it.og = o; it.sec = label; return it;
      }
      return null;
    };
    // 칸마다 후보를 몇 개 모은 뒤, AI가 '기사 전체가 그 분야 내용인지' 읽고 고릅니다(키워드만으로 고르지 않아요).
    const secOf = i => v2 ? SL2[i] : ((a => a?.want || (SL.includes(a?.section) ? a.section : SLV[i]))(prev?.articles?.[i]));
    const gather = async (sec, label, tier, n) => { const l = []; for (let k = 0; k < n; k++) { const it = await usable(sec, label, tier); if (!it) break; l.push(it); } return l; };
    const FIELD = '환경(기후·오염·재활용·생태·동식물 보호·에너지), 과학(우주·생물·발명·연구), 경제(돈·물가·시장·투자·소비), 사회(안전·복지·이웃·제도·생활), 스포츠(경기·선수), 문화(예술·전시·공연·영화·책·전통), 교육(학교·학생·학습·교육 제도), 인공지능(AI·로봇·자율주행)';
    const fit = async (jobs) => { // jobs: [{i, sec, list}] → 슬롯별로 맞는 후보 번호(없으면 -1)
      const out = {};
      jobs.forEach(j => { out[j.i] = j.list.length ? 0 : -1; });
      const todo = jobs.filter(j => j.list.length > 1 || j.list.length === 1);
      if (!todo.length) return out;
      try {
        const txt = todo.map(j => `슬롯 ${j.i} · 분야: ${j.sec}\n` + j.list.map((it, n) => `  (${n}) ${it.title}\n      ${String(it.summary).replace(/\s+/g, ' ').slice(0, 280)}`).join('\n')).join('\n\n');
        const res = await askJson(`당신은 초등학생 신문의 편집장입니다. 슬롯마다 지정된 분야에 '기사 전체 내용이 자연스럽게 해당하는' 후보를 고르세요.\n분야 뜻: ${FIELD}\n규칙: 제목이나 일부 문장에만 분야 단어가 나오는 기사, 다른 분야 기사(예: 투자·돈 이야기)를 억지로 연결해야 하는 기사는 맞지 않습니다. 목록 앞쪽부터 보고 맞는 첫 번째 번호를 고르고, 맞는 후보가 없으면 -1.\n설명 없이 JSON만 출력: {"picks":[{"slot":0,"index":0}]}\n\n${txt}`);
        for (const p of res.picks || []) { const j = todo.find(x => x.i === Number(p.slot)); if (j) out[j.i] = Number.isInteger(p.index) && p.index >= 0 && p.index < j.list.length ? p.index : -1; }
      } catch (e) { console.error('분야 확인 실패, 순서대로 씁니다: ' + e.message); }
      return out;
    };
    await stage('기사 후보 찾는 중');
    const cands = {};
    for (const i of slots) { const sec = secOf(i); cands[i] = [...await gather(sec, sec, 'kids', 2), ...await gather(sec, sec, 'adult', 3)]; }
    await stage('기사가 분야에 맞는지 확인하는 중');
    let r1 = await fit(slots.map(i => ({ i, sec: secOf(i), list: cands[i] })));
    let left = [];
    for (const i of slots) { if (r1[i] >= 0) { items[i] = cands[i][r1[i]]; items[i].want = secOf(i); } else left.push(i); }
    if (left.length) { // 맞는 기사가 없으면 비슷한 분야 → 어린이 신문 아무 분야 순으로 다시 찾아요
      const c2 = {};
      for (const i of left) { const A = alt[secOf(i)]; c2[i] = A ? [...await gather(A, A, 'kids', 2), ...await gather(A, A, 'adult', 2)] : []; }
      const r2 = await fit(left.map(i => ({ i, sec: alt[secOf(i)], list: c2[i] })));
      const left2 = [];
      for (const i of left) { if (r2[i] >= 0) { items[i] = c2[i][r2[i]]; items[i].want = secOf(i); } else left2.push(i); }
      for (const i of left2) { // 마지막: 가장 가까운 후보를 쓰되 교사에게 알려요
        const any = cands[i][0] || c2[i]?.[0] || await usable('어린이', secOf(i), 'kidsAny');
        if (!any) throw new Error(`${secOf(i)} 기사로 쓸 새 RSS 기사를 찾지 못했어요. RSS_FEEDS 주소를 확인하세요`);
        any.want = secOf(i); any.unfit = true; items[i] = any;
      }
    }
  }

  // ---- 프롬프트: 기사(4개씩 나눠서)와 나머지 코너를 따로, 동시에 요청 ----
  const spec = [], rules = [];
  const titles = [...Array(NS).keys()].map(i => items[i]?.title || prev?.articles?.[i]?.title).filter(Boolean).join(' / ');
  const artRule = n => `articles는 아래 [번호] 기사 ${n}개를 같은 순서로 다시 쓴 ${n}개 항목입니다(section은 표시된 섹션). 모든 기사는 초등학교 6학년이 이해할 수 있게 쓰세요. 일반 신문 기사이므로 어려운 용어는 풀어 쓰고, 선정적이거나 무서운 내용(범죄 수법, 사고 현장 묘사, 정치 싸움 등)은 빼고 초등학생에게 알맞은 부분만 다루세요. 스포츠는 경기 결과와 선수의 노력·기록 중심으로 쓰세요. 기사 사실은 제공된 제목·기사 내용에 있는 내용만 쓰고, 없는 숫자·이름·날짜를 지어내지 마세요. 기사마다 body(문단 3개, 문단마다 2~3문장, 전체 400자 안팎의 쉬운 말), concept(개념 설명 2문장 이내), think(생각해 보기 질문 1개), vocab(핵심 어휘 4개 배열)을 채우고 url은 비워 두세요. 지침이 있는 섹션은 지침을 따르세요. 기사에 없는 내용을 섹션 주제(환경 등)와 억지로 연결해 지어내지 말고, 기사 내용 그대로를 쉽게 쓰세요.`;
  const artSpec = '"articles":[{"section","title","url","body":[],"concept","think","vocab":[]}]';
  if (want('idiom')) {
    spec.push('"idioms":[{"word","hanja","meaning"},{"word","hanja","meaning"}]');
    rules.push(`idioms는 초등학교 6학년이 알아 두면 좋은 사자성어 2개(서로 다른 것). 각각 word(한글), hanja(한자), meaning(초등학생이 이해할 쉬운 뜻 한 문장). 최근 쓴 것은 피하세요: ${[usedIdioms, ...(prev?.idioms || [prev?.idiom]).map(x => x?.word)].filter(Boolean).join(', ') || '없음'}.`);
  }
  let chosen = null; // 예스24 후보에서 고른 책
  if (want('book')) {
    const cand = await bookCandidates();
    if (cand) {
      const fresh = l => l.filter(b => !usedKeys.has(nz(cleanTitle(b.title))) && !(prev?.book && nz(cleanTitle(b.title)) === nz(prev.book.title)));
      const lists = [fresh(cand.best), fresh(cand.fresh)].filter(l => l.length);
      if (lists.length) { const l = lists[Math.floor(Math.random() * lists.length)]; chosen = l[Math.floor(Math.random() * Math.min(l.length, 30))]; }
    }
    if (chosen) {
      spec.push('"book":{"intro"}');
      rules.push(`book.intro: 아래 [책] 정보를 바탕으로, 초등학교 6학년이 읽고 싶어지도록 3문장으로 소개하세요. 책 정보에 없는 줄거리나 사실은 지어내지 마세요.`);
    }
  }
  if (want('extra')) {
    spec.push('"extra":{"english":{},"proverb":{},"hangul":[{},{}],"mission":{},"debate":{},"ox":[{},{}],"writing":{}}');
    rules.push(`extra는 아래쪽 코너입니다. english{phrase(초등학생이 쓸 쉬운 영어 표현 1개),ko(뜻),example(짧은 영어 예문),exampleKo(예문 뜻)}, proverb{text(초등 수준 속담 1개),meaning(뜻 풀이),example(어떤 때 쓰는지 한 문장)}, hangul은 순우리말(한자어·외래어가 아닌 고유어) 2개 [{word,meaning(초등학생이 이해할 쉬운 뜻),example(초등학생이 쓸 만한 짧은 예문)}] — 예: 윤슬, 도담도담, 아람처럼 아름답고 쓰임새 있는 말, mission{text(오늘 하루 교실이나 집에서 실천할 쉽고 따뜻한 미션 1개)}, debate{q(친구와 이야기해 볼 질문 1개. 이번 신문 기사(${titles})와 관련 있으면 좋음)}. ox는 아래 [기사 요약]에 있는 사실로만 만든 OX 퀴즈 2개 [{q(한 문장),a('O' 또는 'X')}] — 하나는 O, 하나는 X가 되게 하고 요약에 없는 내용은 내지 마세요. writing{topic(오늘 하루의 일이나 생각을 쓰는 글쓰기 주제 1개),start(글을 시작하는 첫 문장 예시)}. 사실이 불확실한 내용은 쓰지 마세요. 순우리말은 최근 쓴 것을 피하세요: ${usedHangul || '없음'}.` + (prev?.extra ? ` 이전과 다르게: ${prev.extra.english?.phrase} / ${prev.extra.proverb?.text}` : ''));
  }
  if (want('quiz')) {
    spec.push('"quiz":{"nonsense":{},"vocab":{}}');
    rules.push(`quiz: nonsense{q,a} 1개(초등학생 넌센스 퀴즈), vocab{q,hint(초성),a} 1개. 어휘 퀴즈는 이번 신문 기사(${titles})에 나올 만한 쉬운 낱말로 내세요.` + (prev?.quiz ? ` 이전 퀴즈와 다르게: ${prev.quiz.nonsense?.q} / ${prev.quiz.vocab?.a}` : ''));
  }
  const chunks = []; for (let k = 0; k < slots.length; k += 4) chunks.push(slots.slice(k, k + 4));
  const artSrc = sl => sl.map((s, n) => `[${n}] 섹션:${items[s].sec}${HINT[items[s].sec] ? ' (지침: ' + HINT[items[s].sec] + ')' : ''}\n제목: ${items[s].title}\n요약: ${items[s].summary}`).join('\n\n');
  const facts = [...Array(NS).keys()].map(i => items[i]?.summary || prev?.articles?.[i]?.body?.[0]).filter(Boolean).map((t, n) => `[기사 요약 ${n}] ${String(t).slice(0, 300)}`).join('\n');
  const bookSrc = chosen ? `[책] 제목: ${cleanTitle(chosen.title)}\n지은이: ${cleanAuthor(chosen.author)}\n출판사: ${chosen.publisher}\n분류: ${chosen.kind}\n설명: ${String(chosen.description).slice(0, 500)}` : '';
  // 4개씩 1분 간격으로 차례로 요청합니다(무료 한도 보호). 마지막에 코너 요청.
  const artRes = [];
  for (const [k, sl] of chunks.entries()) {
    await stage(`기사 쓰는 중 ${k + 1}/${chunks.length}`);
    artRes.push(await askJson(`오늘은 ${date}입니다. 초등 6학년이 읽는 어린이신문의 기사를 씁니다.\n${artRule(sl.length)}\n설명 없이 JSON만 출력: {${artSpec}}\n\n${artSrc(sl)}`));
  }
  if (spec.length) await stage('퀴즈·코너 만드는 중');
  const other = spec.length ? await askJson(`오늘은 ${date}입니다. 초등 6학년이 읽는 어린이신문의 일부를 만듭니다.\n${rules.join('\n')}\n설명 없이 JSON만 출력: {${spec.join(',')}}` + (bookSrc ? '\n\n' + bookSrc : '') + (want('extra') ? '\n\n' + facts : '')) : {};
  artRes.forEach((x, k) => { if ((x.articles || []).length < chunks[k].length) throw new Error('모델이 기사를 모자라게 돌려줬어요'); });
  const r = { ...other, articles: artRes.flatMap(x => x.articles) };
  if (want('idiom') && !(Array.isArray(r.idioms) && r.idioms.length >= 2)) throw new Error('모델 응답에 사자성어 2개가 없어요');
  if (want('book') && chosen && !r.book?.intro) throw new Error('모델 응답에 책 소개가 없어요');
  for (const k of ['quiz', 'extra']) if (want(k) && !r[k]) throw new Error('모델 응답에 ' + k + ' 가 없어요');
  await stage('글 작성 완료');

  // ---- 합치기 ----
  const d = parts ? structuredClone(prev) : { articles: [], v: 2 };
  for (const k of ['error', 'stage', 'redoError']) delete d[k];
  await Promise.all(slots.map(async (i, n) => {
    const a = r.articles[n], it = items[i];
    a.url = it.link; a.srcTitle = it.title; a.section = it.sec; a.want = it.want; a.hot = it.hot || '';
    const o = it.og?.url ? it.og : await og(a.url);
    a.img = [o.img, it.img].find(u => u && !/logo|favicon|default|noimage|no_image|blank|placeholder/i.test(u)) || null; a.site = srcName(it, o, a.url); if (it.unfit) a.unfit = true; else delete a.unfit; a.link = o.url || a.url; a.reporter = cleanBy(it.by) || cleanBy(o.author) || ''; a.verified = true;
    d.articles[i] = a;
  }));
  d.via = 'RSS';
  if (RUN.fallback) d.fallbackModel = RUN.fallback;
  if (want('quiz')) d.quiz = r.quiz;
  if (want('extra')) { d.extra = r.extra; d.extra.hangul = (d.extra.hangul || []).slice(0, 2); d.extra.ox = (d.extra.ox || []).filter(o => o && o.q).slice(0, 2); }
  if (want('idiom')) { d.idioms = r.idioms.slice(0, 2).map(x => ({ word: x.word, hanja: x.hanja, meaning: x.meaning })); delete d.idiom; }
  if (want('book')) {
    if (chosen) {
      d.book = { title: cleanTitle(chosen.title), author: cleanAuthor(chosen.author), publisher: chosen.publisher, intro: r.book.intro, cover: chosen.cover, link: chosen.link, kind: chosen.kind, source: 'yes24' };
    } else {
      // 목록 API를 쓸 수 없을 때: AI가 후보를 말하고, 실제로 있는 책만 검색으로 확인해서 씁니다(없는 책은 절대 쓰지 않아요).
      try {
        if (!process.env.YES24_API_KEY && !process.env.KAKAO_REST_KEY) throw new Error('책 정보를 확인할 YES24_API_KEY 또는 KAKAO_REST_KEY가 없어서, 실제로 있는 책인지 보장할 수 없어 책을 넣지 않았어요');
        const seeds = ['우정', '성장', '환경', '과학', '역사', '가족', '모험', '진로', '사회 문제', '상상력'];
        const j = await askJson(`초등학교 6학년이 읽어도 좋은 청소년 도서 후보 8권을 말해 주세요. 서점에서 인기 있는 청소년 베스트셀러이거나 최근 2년 안에 나온 청소년 문학 신작이면 좋아요. 이번에는 '${seeds[Math.floor(Math.random() * seeds.length)]}'과 관련된 책을 우선 고려하세요. 실제로 출간된 책만 쓰고, 확실하지 않으면 널리 알려진 책을 쓰세요. 이미 소개한 책은 빼세요: ${usedBooks || '없음'}.
설명 없이 JSON만 출력: {"books":[{"title","author"}]}`);
        let found = null;
        for (const c of (j.books || []).slice(0, 8)) {
          if (!c?.title || usedKeys.has(nz(cleanTitle(c.title)))) continue;
          const v = await verifyBook(c.title, c.author);
          if (v && v.description.length > 20 && !usedKeys.has(nz(v.title))) { found = v; break; }
        }
        if (!found) throw new Error('AI가 말한 책 중 실제로 확인된 책이 없어서 책을 넣지 않았어요. 다시 만들기를 눌러 보세요');
        const x = await askJson(`아래 [책] 정보를 바탕으로, 초등학교 6학년이 읽고 싶어지도록 3문장으로 소개하세요. 책 정보에 없는 줄거리나 사실은 지어내지 마세요.\n설명 없이 JSON만 출력: {"intro"}\n\n[책] 제목: ${found.title}\n지은이: ${found.author}\n출판사: ${found.publisher}\n설명: ${String(found.description).slice(0, 500)}`);
        d.book = { title: found.title, author: found.author, publisher: found.publisher, intro: x.intro, cover: found.cover, link: found.link, kind: '', source: found.source };
        delete d.bookError;
      } catch (e) {
        if (parts) throw e; // 책만 다시 만들 때: 실패 이유를 보여 주고 기존 책은 그대로 둡니다
        delete d.book; d.bookError = String(e.message).slice(0, 200); // 전체 생성 중: 신문은 책 없이 저장
      }
    }
  }
  await stage('사진·표지 확인 완료');
  const st = parts ? old[0].status : (process.env.AUTO_PUBLISH === 'false' ? 'draft' : 'published');
  await sql`INSERT INTO issues(date,status,data) VALUES(${date},${st},${JSON.stringify(d)}::jsonb)
    ON CONFLICT(date) DO UPDATE SET status=${st}, data=EXCLUDED.data, updated_at=now()`;
  } catch (e) {
    console.error(e);
    const msg = String(e.message).slice(0, 300);
    if (parts || hadPrev) await sql`UPDATE issues SET updated_at=now(), data = data || jsonb_build_object('redoError', ${msg}::text) WHERE date=${date}`.catch(x => console.error('상태 기록 실패', x.message));
    else await sql`UPDATE issues SET status='failed', updated_at=now(), data=COALESCE(data,'{}'::jsonb) || jsonb_build_object('error', ${msg}::text) WHERE date=${date} AND status='generating'`.catch(e => console.error('상태 기록 실패', e.message));
  }
};
