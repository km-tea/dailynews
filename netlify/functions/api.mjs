import { sql, init, json, kst, parseFeeds, loadFeed } from './lib.mjs';
export default async (req) => {
  await init();
  const u = new URL(req.url), p = u.pathname.replace(/^\/api\/?/, ''), date = u.searchParams.get('date');
  if (p === 'issue') {
    if (date) {
      const r = await sql`SELECT date,data FROM issues WHERE date=${date} AND status='published' AND jsonb_typeof(data->'articles') IS NOT NULL`;
      return r[0] ? json(r[0]) : json({ error: '그날의 신문이 없어요' }, 404);
    }
    const t = kst();
    const today = await sql`SELECT date,data FROM issues WHERE date=${t} AND status='published' AND jsonb_typeof(data->'articles') IS NOT NULL`;
    if (today[0]) return json(today[0]);
    const c = await sql`INSERT INTO issues(date,status,data) VALUES(${t},'generating','{"attempts":1}'::jsonb)
      ON CONFLICT(date) DO UPDATE SET status='generating', updated_at=now(),
        data=jsonb_build_object('attempts', COALESCE((issues.data->>'attempts')::int,0)+1)
      WHERE COALESCE((issues.data->>'attempts')::int,0) < 3
        AND ((issues.status='generating' AND issues.updated_at < now() - interval '10 minutes')
          OR (issues.status='failed' AND issues.updated_at < now() - interval '3 minutes')
          OR (issues.status='published' AND jsonb_typeof(issues.data->'articles') IS NULL))
      RETURNING date`;
    if (c.length) {
      const tr = await fetch(u.origin + '/.netlify/functions/generate-background', { method: 'POST', headers: { 'x-key': process.env.ADMIN_PASSWORD || '' }, body: JSON.stringify({ date: t, force: true }) }).catch(e => ({ ok: false, status: e.message }));
      if (!tr.ok) await sql`UPDATE issues SET status='failed', data=data || jsonb_build_object('error', ${'생성 함수를 시작하지 못했어요(' + tr.status + ')'}::text) WHERE date=${t}`;
    }
    const st = await sql`SELECT status, data->>'attempts' AS n FROM issues WHERE date=${t}`;
    const gaveUp = Number(st[0]?.n || 0) >= 3 && st[0]?.status !== 'generating';
    const prev = await sql`SELECT date,data FROM issues WHERE status='published' AND jsonb_typeof(data->'articles') IS NOT NULL ORDER BY date DESC LIMIT 1`;
    return json({ pending: true, status: st[0]?.status, gaveUp, prev: prev[0] || null }, 202);
  }
  if (p === 'health') {
    const e = process.env, t = kst();
    const r = await sql`SELECT status, data->>'attempts' AS attempts, data->>'error' AS error, data->>'stage' AS stage, updated_at FROM issues WHERE date=${t}`;
    return json({ today: t, env: Object.fromEntries(['DATABASE_URL', 'GEMINI_API_KEY', 'TEXT_MODEL', 'ADMIN_PASSWORD', 'KAKAO_REST_KEY', 'YES24_API_KEY'].map(k => [k, !!e[k]])), issue: r[0] || null });
  }
  if (p === 'list') return json(await sql`SELECT date FROM issues WHERE status='published' AND jsonb_typeof(data->'articles') IS NOT NULL ORDER BY date DESC LIMIT 1000`);
  const key = req.headers.get('x-key');
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) return json({ error: '비밀번호가 달라요' }, 401);
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  if (p === 'admin/issue') {
    const r = date ? await sql`SELECT date,status,data,updated_at FROM issues WHERE date=${date}` : await sql`SELECT date,status,data,updated_at FROM issues ORDER BY date DESC LIMIT 1`;
    return r[0] ? json(r[0]) : json({ error: '초안이 없어요. 초안 만들기를 눌러 주세요' }, 404);
  }
  if (p === 'admin/save') { await sql`UPDATE issues SET data=${JSON.stringify(b.data)}::jsonb, updated_at=now() WHERE date=${b.date}`; return json({ ok: 1 }); }
  if (p === 'admin/publish') {
    if (!b.unpublish) { const x = await sql`SELECT 1 FROM issues WHERE date=${b.date} AND jsonb_typeof(data->'articles') IS NOT NULL`; if (!x[0]) return json({ error: '신문 내용이 아직 없어서 공개할 수 없어요' }, 400); }
    await sql`UPDATE issues SET status=${b.unpublish ? 'draft' : 'published'} WHERE date=${b.date}`; return json({ ok: 1 });
  }
  if (p === 'admin/test') {
    const G = 'https://generativelanguage.googleapis.com/v1beta/models/';
    const t = async (m, extra) => {
      try {
        const r = await fetch(G + m + ':generateContent', { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY }, body: JSON.stringify({ contents: [{ parts: [{ text: '한 단어로 인사해줘' }] }], ...extra }), signal: AbortSignal.timeout(60000) });
        const j = await r.json();
        return j.error ? '실패: ' + String(j.error.message).slice(0, 200) : '성공';
      } catch (e) { return '실패: ' + e.message; }
    };
    const m = process.env.TEXT_MODEL;
    let yes24 = 'YES24_API_KEY 미설정(책은 AI가 고르며 중복 가능성이 더 높아요)';
    if (process.env.YES24_API_KEY) {
      const H = { headers: { 'x-api-key': process.env.YES24_API_KEY }, signal: AbortSignal.timeout(20000) };
      yes24 = await (async () => {
        let cid = process.env.YES24_CATEGORY_ID, name = '직접 지정';
        if (!cid) {
          const L = await fetch('https://apis.yes24.com/v1/category/list', H).then(r => r.json());
          if (L.success === false) return '실패: ' + (L.errorCode || '') + ' ' + (L.message || '');
          const hit = (L.data?.data || []).filter(c => /청소년/.test(c.categoryName) && /^국내도서/.test(c.categoryFullPath || '')).sort((x, y) => String(x.categoryFullPath).length - String(y.categoryFullPath).length)[0];
          if (!hit) return '실패: 분류 목록에서 청소년 분야를 못 찾았어요(YES24_CATEGORY_ID를 넣어 주세요)';
          cid = hit.categoryId; name = hit.categoryFullPath;
        }
        const B = await fetch(`https://apis.yes24.com/v1/category/bestseller?categoryId=${cid}&pageSize=5`, H).then(r => r.json());
        const it = B.data?.items;
        return it ? `성공(분야 ${name} [${cid}], 예: ${it.slice(0, 3).map(b => b.title.slice(0, 20)).join(' / ')})` : '실패: ' + (B.errorCode || '') + ' ' + (B.message || '응답에 책이 없어요');
      })().catch(e => '실패: ' + e.message);
    }
    const rss = {};
    for (const [sec, us] of Object.entries(parseFeeds())) for (const f of us) rss[sec + ' ' + f] = await loadFeed(f).then(a => `성공(${a.length}건, 최신: ${a[0]?.title?.slice(0, 30) || '-'})`).catch(e => '실패: ' + e.message);
    return json({ TEXT_MODEL: m, 글만: await t(m, {}), 예스24: yes24, RSS: rss });
  }
  if (p === 'admin/generate') {
    const gd = b.date || kst();
    await sql`INSERT INTO issues(date,status,data) VALUES(${gd},'generating','{"attempts":0}'::jsonb)
      ON CONFLICT(date) DO UPDATE SET
        status = CASE WHEN jsonb_typeof(issues.data->'articles') IS NULL THEN 'generating' ELSE issues.status END,
        data = CASE WHEN jsonb_typeof(issues.data->'articles') IS NULL THEN '{"attempts":0}'::jsonb ELSE issues.data END,
        updated_at = now()`;
    const tr = await fetch(u.origin + '/.netlify/functions/generate-background', { method: 'POST', headers: { 'x-key': key }, body: JSON.stringify({ date: gd, force: true, parts: Array.isArray(b.parts) ? b.parts : undefined }) }).catch(e => ({ ok: false, status: e.message }));
    if (!tr.ok) await sql`UPDATE issues SET status='failed', data=COALESCE(data,'{}'::jsonb) || jsonb_build_object('error', ${'생성 함수를 시작하지 못했어요(' + tr.status + ')'}::text) WHERE date=${gd} AND status='generating'`;
    return json({ ok: 1, msg: b.parts?.length ? '선택한 부분만 새로 만드는 중이에요. 무료 한도 보호로 요청 사이에 쉬어서 4~6분 걸려요. 끝나면 이 화면에 자동으로 나타나요' : '만드는 중이에요. 무료 한도 보호로 4~6분 걸려요. 잠시 뒤 새로고침하세요' });
  }
  return json({ error: 'not found' }, 404);
};
export const config = { path: '/api/*' };
