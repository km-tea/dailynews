import { neon } from '@neondatabase/serverless';
export const sql = neon(process.env.DATABASE_URL);
export const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
export const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });
export async function init() {
  await sql`CREATE TABLE IF NOT EXISTS issues(date text PRIMARY KEY, status text NOT NULL DEFAULT 'draft', data jsonb NOT NULL, updated_at timestamptz DEFAULT now())`;
}

// ---- RSS (검색 연결을 쓸 수 없을 때의 대체 경로) ----
// RSS_FEEDS 형식: 줄바꿈 또는 쉼표로 구분, 한 줄에 `섹션=주소`. 섹션은 과학·문화·사회·경제·스포츠·국제, 환경·교육·인공지능은 전용 RSS가 없어도 되고(모든 신문 기사에서 키워드로 찾아요), `종합`은 신문사의 전체 기사 RSS(키워드로 환경·교육·인공지능 기사를 찾을 때 씀), 분야 구분이 없는 어린이 신문용 `어린이`(빈 칸 채우기용), 그리고 신문사의 '많이 본 뉴스' RSS를 넣는 `인기`(여기 있는 기사는 우선 선택). 어린이 신문을 먼저 찾고, 그 분야 기사가 없을 때만 일간지에서 찾아요. 같은 섹션을 여러 줄 써도 됩니다.
// RSS_FEEDS를 입력하지 않으면 아래 기본 주소를 씁니다. 안 되는 주소는 건너뛰므로 일부가 막혀도 괜찮습니다.
export const DEFAULT_FEEDS = `
과학=https://rss.donga.com/science.xml
과학=https://www.hani.co.kr/rss/science/
문화=https://rss.donga.com/culture.xml
문화=https://www.hani.co.kr/rss/culture/
문화=https://www.yna.co.kr/rss/culture.xml
사회=https://rss.donga.com/national.xml
사회=https://www.hani.co.kr/rss/society/
사회=https://www.yna.co.kr/rss/society.xml
경제=https://rss.donga.com/economy.xml
경제=https://www.hani.co.kr/rss/economy/
경제=https://www.yna.co.kr/rss/economy.xml
종합=https://rss.donga.com/total.xml
종합=https://www.yna.co.kr/rss/news.xml
종합=https://www.hani.co.kr/rss/
스포츠=https://rss.donga.com/sports.xml
스포츠=https://www.hani.co.kr/rss/sports/
스포츠=https://www.yna.co.kr/rss/sports.xml
국제=https://rss.donga.com/international.xml
국제=https://www.hani.co.kr/rss/international/
국제=https://www.yna.co.kr/rss/international.xml
어린이=https://www.econoi.com/rss/allArticle.xml
어린이경제=https://www.econoi.com/rss/S1N2.xml
어린이교육=https://www.econoi.com/rss/S1N5.xml
인기=https://www.econoi.com/rss/clickTop.xml
어린이=http://myhome.chosun.com/rss/kid_section_rss.xml
어린이=http://rss.donga.com/child.xml
`;
// 섹션 이름 → 일간지(성인용) 주소. '어린이' = 분야 구분 없는 어린이 신문, '어린이과학'처럼 쓰면 그 분야 전용 어린이 신문 주소.
const SEC8 = ['환경', '과학', '경제', '사회', '스포츠', '문화', '교육', '인공지능'];
export const FEED_KEYS = [...SEC8, '국제', '종합', '어린이', ...SEC8.map(x => '어린이' + x), '인기'];
export function parseFeeds(s = process.env.RSS_FEEDS || DEFAULT_FEEDS) {
  const f = Object.fromEntries(FEED_KEYS.map(k => [k, []]));
  for (const t of s.split(/[\s,]+/)) {
    const m = t.match(/^([^=]+)=(https?:\/\/.+)$/);
    if (m && f[m[1]]) f[m[1]].push(m[2]);
  }
  return f;
}
const dec = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const tag = (x, n) => { const m = x.match(new RegExp('<' + n + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + n + '>', 'i')); return m ? dec(m[1]).trim() : ''; };
export function cleanBy(v) {
  v = String(v || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (!v || v.length > 40 || /^https?:/i.test(v)) return '';
  v = v.replace(/[\w.+-]+@[\w.-]+/g, '').replace(/^[\s()\[\]]+|[\s()\[\]]+$/g, '').trim();
  if (!v || /^(동아일보|한겨레|연합뉴스|소년조선일보|admin|편집부)$/i.test(v)) return '';
  return /기자|특파원|논설|에디터|위원/.test(v) ? v : v + ' 기자';
}
export function parseRss(xml) {
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(([x]) => {
    const raw = tag(x, 'description') || tag(x, 'content:encoded');
    const img = (x.match(/<(?:enclosure|media:content|media:thumbnail)[^>]+url=["']([^"']+)["']/i) || raw.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1];
    const by = tag(x, 'dc:creator') || tag(x, 'author') || tag(x, 'byline');
    const time = Date.parse(tag(x, 'pubDate') || tag(x, 'dc:date'));
    return { title: tag(x, 'title'), link: tag(x, 'link'), summary: raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 700), by: cleanBy(by), img: img || null, time: isNaN(time) ? 0 : time };
  }).filter(i => i.title && i.link);
}
export async function loadFeed(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; ShinanNews/1.0)' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(url + ' → HTTP ' + r.status);
  return parseRss(await r.text());
}
