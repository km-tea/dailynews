import { sql, init, kst, parseFeeds, loadFeed } from './lib.mjs';
const G = 'https://generativelanguage.googleapis.com/v1beta/models/';
const call = (m, b) => fetch(G + m + ':generateContent', { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify(b), signal: AbortSignal.timeout(300000) }).then(r => r.json()).then(j => { if (j.error) throw new Error(j.error.message); return j; });
const txt = j => (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
async function og(url) {
  try {
    const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) return {};
    const h = await r.text();
    const m = p => (h.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + p + '["\'][^>]*content=["\']([^"\']+)["\']', 'i')) ||
      h.match(new RegExp('<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']' + p + '["\']', 'i')) || [])[1];
    const img = m('og:image');
    return { url: r.url, img: img && new URL(img, r.url).href, site: m('og:site_name'), desc: (m('og:description') || m('description') || '').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#0?39;/g, "'") };
  } catch { return {}; }
}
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
  try {
  await init();
  const old = await sql`SELECT status FROM issues WHERE date=${date}`;
  if (old[0] && !body.force) return;
  await stage('함수 시작');
  const common = `기사 4개. articles[0],[1]의 section은 "과학" 또는 "문화", articles[2],[3]은 "사회" 또는 "경제". 매일 주제는 겹치지 않게.
기사마다 body(문단 3~4개, 쉬운 말), concept(개념 설명), think(생각해 보기 질문 1개), vocab(핵심 어휘 4개 배열)을 채우세요.
idiom은 초등 필수 사자성어 1개: word, hanja, meaning, scenes(글자 없는 그림 장면 4개), lines(따뜻한 짧은 대사 4개).
book은 초등 추천 도서 1권: title, author, intro(3문장). 실제 존재하는 책만.
quiz: nonsense{q,a} 1개, vocab{q,hint(초성),a} 1개(오늘 기사에 나온 쉬운 어휘).
설명 없이 JSON만 출력: {"articles":[{"section","title","url","body":[],"concept","think","vocab":[]}],"idiom":{},"book":{},"quiz":{"nonsense":{},"vocab":{}}}`;
  let t, items = null, via = 'RSS';
  {
    const feeds = parseFeeds();
    if (!Object.values(feeds).some(v => v.length)) throw new Error('RSS_FEEDS가 비어 있어요. Netlify 환경변수 RSS_FEEDS를 입력하세요');
    const recent = await sql`SELECT data FROM issues WHERE date >= to_char(${date}::date - 7, 'YYYY-MM-DD') AND jsonb_typeof(data->'articles') IS NOT NULL`;
    const seen = new Set(recent.flatMap(r => r.data.articles.map(a => a.link || a.url)));
    const cache = {};
    const pool = sec => cache[sec] ||= Promise.all(feeds[sec].map(u => loadFeed(u).catch(e => (console.error(e.message), [])))).then(r => r.flat());
    const pick = async sec => {
      const fresh = (await pool(sec)).filter(i => !seen.has(i.link) ).sort((x, y) => y.time - x.time);
      const day = fresh.filter(i => Date.now() - i.time < 3 * 864e5);
      const c = (day.length ? day : fresh).slice(0, 3); // 상위 3개 중 무작위 → 여러 사이트가 섞이도록
      return c[Math.floor(Math.random() * c.length)];
    };
    // 슬롯: 과학, 문화, 사회, 경제. 비면 같은 쪽의 다른 섹션 → 그래도 없으면 '어린이' 묶음으로 채웁니다.
    const alt = { 과학: '문화', 문화: '과학', 사회: '경제', 경제: '사회' };
    items = [];
    for (const sec of ['과학', '문화', '사회', '경제']) {
      let it = await pick(sec), label = sec;
      if (!it) { it = await pick(alt[sec]); label = alt[sec]; }
      if (!it) { it = await pick('어린이'); label = sec; }
      if (it) {
        if (it.summary.length < 60) { const o = await og(it.link); if (o.desc && o.desc.length > it.summary.length) it.summary = o.desc.slice(0, 700); if (!it.img && o.img) it.img = o.img; }
        it.sec = label; seen.add(it.link); items.push(it);
      }
    }
    items = items.filter(i => i.summary.length >= 30);
    if (items.length < 4) throw new Error(`RSS에서 쓸 수 있는 기사가 ${items.length}개뿐이에요. RSS_FEEDS 주소를 확인하세요`);
    const src = items.map((a, i) => `[${i}] 섹션:${a.sec}\n제목: ${a.title}\n요약: ${a.summary}`).join('\n\n');
    t = txt(await call(process.env.TEXT_MODEL, { contents: [{ parts: [{ text: `오늘은 ${date}입니다. 아래 4개의 뉴스 기사(제목·요약)를 초등 6학년이 이해할 수 있는 어린이신문 기사로 다시 쓰세요.
규칙: articles[i]는 [i]번 기사를 다룹니다(순서 유지, section은 표시된 섹션). 일반 신문 기사이므로 어려운 용어는 풀어 쓰고, 선정적이거나 무서운 내용(범죄 수법, 사고 현장 묘사, 정치 싸움 등)은 빼고 초등학생에게 알맞은 부분만 다루세요. 기사 사실은 제공된 제목·요약에 있는 내용만 쓰고, 없는 숫자·이름·날짜를 지어내지 마세요. concept(개념 설명)에는 일반적인 배경지식을 써도 됩니다. url은 비워 두세요.
` + common + `

` + src }] }] }));
  }
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('모델이 JSON을 돌려주지 않았어요: ' + t.slice(0, 200));
  const d = JSON.parse(m[0]);
  await stage('기사 작성 완료');
  await Promise.all(d.articles.map(async (a, i) => {
    if (items) { const it = items[i]; if (!it) return; a.url = it.link; a.section = it.sec; }
    const o = await og(a.url);
    a.img = o.img || (items && items[i].img) || null; a.site = o.site || (items ? new URL(a.url).hostname.replace(/^www\./, '') : ''); a.link = o.url || a.url; a.verified = !!o.url || !!items;
  }));
  d.via = via;
  if (process.env.KAKAO_REST_KEY) {
    const k = await fetch('https://dapi.kakao.com/v3/search/book?target=title&size=1&query=' + encodeURIComponent(d.book.title),
      { headers: { Authorization: 'KakaoAK ' + process.env.KAKAO_REST_KEY } }).then(r => r.json()).catch(() => ({}));
    const b = k.documents?.[0];
    if (b) Object.assign(d.book, { cover: b.thumbnail, link: b.url, title: b.title, author: (b.authors || []).join(', ') });
  }
  await stage('사진·표지 확인 완료');
  try {
    const ip = `따뜻한 수채화풍 4컷 만화. 2x2 네 칸. 글자, 말풍선, 숫자, 간판 글씨는 절대 넣지 않음. 사자성어 '${d.idiom.word}'의 이야기: ` +
      d.idiom.scenes.map((s, i) => `${i + 1}컷 ${s}`).join(' / ');
    const j = await call(process.env.IMAGE_MODEL, { contents: [{ parts: [{ text: ip }] }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'] } });
    const p = (j.candidates?.[0]?.content?.parts || []).find(x => x.inlineData);
    if (p) d.idiom.img = `data:${p.inlineData.mimeType};base64,${p.inlineData.data}`;
  } catch {}
  const st = process.env.AUTO_PUBLISH === 'false' ? 'draft' : 'published';
  await sql`INSERT INTO issues(date,status,data) VALUES(${date},${st},${JSON.stringify(d)}::jsonb)
    ON CONFLICT(date) DO UPDATE SET status=${st}, data=EXCLUDED.data, updated_at=now()`;
  } catch (e) {
    console.error(e);
    await sql`UPDATE issues SET status='failed', updated_at=now(), data=COALESCE(data,'{}'::jsonb) || jsonb_build_object('error', ${String(e.message).slice(0, 300)}::text) WHERE date=${date} AND status='generating'`.catch(e => console.error('상태 기록 실패', e.message));
  }
};
