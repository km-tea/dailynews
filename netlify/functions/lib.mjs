import { neon } from '@neondatabase/serverless';
export const sql = neon(process.env.DATABASE_URL);
export const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
export const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
export async function init() {
  await sql`CREATE TABLE IF NOT EXISTS issues(date text PRIMARY KEY, status text NOT NULL DEFAULT 'draft', data jsonb NOT NULL, updated_at timestamptz DEFAULT now())`;
}
