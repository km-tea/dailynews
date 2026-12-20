import { sql, init, json, kst } from './lib.mjs';
export default async (req) => {
  await init();
  const u = new URL(req.url), p = u.pathname.replace(/^\/api\/?/, ''), date = u.searchParams.get('date');
  if (p === 'issue') {
    const r = date ? await sql`SELECT date,data FROM issues WHERE date=${date} AND status='published'`
      : await sql`SELECT date,data FROM issues WHERE status='published' ORDER BY date DESC LIMIT 1`;
    return r[0] ? json(r[0]) : json({ error: '아직 발행된 신문이 없어요' }, 404);
  }
  if (p === 'list') return json(await sql`SELECT date FROM issues WHERE status='published' ORDER BY date DESC LIMIT 60`);
  const key = req.headers.get('x-key');
  if (!process.env.ADMIN_PASSWORD || key !== process.env.ADMIN_PASSWORD) return json({ error: '비밀번호가 달라요' }, 401);
  const b = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  if (p === 'admin/issue') {
    const r = date ? await sql`SELECT date,status,data FROM issues WHERE date=${date}` : await sql`SELECT date,status,data FROM issues ORDER BY date DESC LIMIT 1`;
    return r[0] ? json(r[0]) : json({ error: '초안이 없어요. 초안 만들기를 눌러 주세요' }, 404);
  }
  if (p === 'admin/save') { await sql`UPDATE issues SET data=${JSON.stringify(b.data)}::jsonb, updated_at=now() WHERE date=${b.date}`; return json({ ok: 1 }); }
  if (p === 'admin/publish') { await sql`UPDATE issues SET status=${b.unpublish ? 'draft' : 'published'} WHERE date=${b.date}`; return json({ ok: 1 }); }
  if (p === 'admin/generate') {
    await fetch(u.origin + '/.netlify/functions/generate-background', { method: 'POST', headers: { 'x-key': key }, body: JSON.stringify({ date: b.date || kst(), force: true }) });
    return json({ ok: 1, msg: '만드는 중이에요. 2~3분 뒤 새로고침하세요' });
  }
  return json({ error: 'not found' }, 404);
};
export const config = { path: '/api/*' };
