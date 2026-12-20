import { sql, init, kst } from './lib.mjs';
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
    return { url: r.url, img: img && new URL(img, r.url).href, site: m('og:site_name') };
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
  const prompt = `오늘은 ${date}입니다. 구글 검색으로 최근 2일 안의 한국어 뉴스를 찾아 초등 6학년이 이해할 수 있는 어린이신문을 만드세요.
규칙: 기사 4개. articles[0],[1]의 section은 "과학" 또는 "문화", articles[2],[3]은 "사회" 또는 "경제". 매일 주제는 겹치지 않게. 검색에서 실제로 확인한 사실만 쓰고 모르는 숫자는 쓰지 마세요. url은 검색에서 본 실제 기사 주소만 쓰세요.
기사마다 body(문단 3~4개, 쉬운 말), concept(개념 설명), think(생각해 보기 질문 1개), vocab(핵심 어휘 4개 배열)을 채우세요.
idiom은 초등 필수 사자성어 1개: word, hanja, meaning, scenes(글자 없는 그림 장면 4개), lines(따뜻한 짧은 대사 4개).
book은 초등 추천 도서 1권: title, author, intro(3문장). 실제 존재하는 책만.
quiz: nonsense{q,a} 1개, vocab{q,hint(초성),a} 1개(오늘 기사에 나온 쉬운 어휘).
설명 없이 JSON만 출력: {"articles":[{"section","title","url","body":[],"concept","think","vocab":[]}],"idiom":{},"book":{},"quiz":{"nonsense":{},"vocab":{}}}`;
  const t = txt(await call(process.env.TEXT_MODEL, { contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }));
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('모델이 JSON을 돌려주지 않았어요: ' + t.slice(0, 200));
  const d = JSON.parse(m[0]);
  await stage('기사 작성 완료');
  await Promise.all(d.articles.map(async a => {
    const o = await og(a.url);
    a.img = o.img || null; a.site = o.site || ''; a.link = o.url || a.url; a.verified = !!o.url;
  }));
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
