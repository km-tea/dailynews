const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function art(a) {
  const pic = a.img ? `<figure><img src="${esc(a.img)}" alt="" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('none')"><figcaption>사진 출처: ${esc(a.site || '원문')} · <a href="${esc(a.link)}" target="_blank" rel="noopener">원문 보기</a></figcaption></figure>`
    : `<figure class="none"><figcaption>사진 없음 · <a href="${esc(a.link)}" target="_blank" rel="noopener">원문 보기</a></figcaption></figure>`;
  const by = [a.site, a.reporter].filter(Boolean).map(esc).join(' · ');
  const byline = by || a.hot ? `<div class="by">${by ? '출처: ' + by : ''}${a.hot ? (by ? ' · ' : '') + esc(a.hot) : ''}</div>` : '';
  return `<article><span class="tag">${esc(a.section)}</span><h2>${esc(a.title)}</h2>${byline}${pic}${(a.body || []).map(t => `<p>${esc(t)}</p>`).join('')}
<p><b>개념 설명</b> ${esc(a.concept)}</p><div class="think">🤔 <b>생각해 보기</b> ${esc(a.think)}</div><div class="vocab">📘 <b>핵심 어휘</b> ${(a.vocab || []).map(esc).join(' · ')}</div></article>`;
}
function page3(a, x, head) {
  if (!a || !a[4] || !a[5]) return '';
  const e = x?.english || {}, p = x?.proverb || {};
  const boxes = x ? `<div class="grid2">
<div class="box"><h3>🌏 오늘의 영어 한 마디</h3><p><b>${esc(e.phrase)}</b> · ${esc(e.ko)}</p><p>${esc(e.example)}<br><small>${esc(e.exampleKo)}</small></p></div>
<div class="box"><h3>📜 오늘의 속담</h3><p><b>${esc(p.text)}</b></p><p>${esc(p.meaning)}</p><p><small>${esc(p.example)}</small></p></div>
<div class="box"><h3>🌱 오늘의 작은 실천</h3><p>${esc(x.mission?.text)}</p></div>
<div class="box"><h3>💬 친구와 이야기해 봐요</h3><p>${esc(x.debate?.q)}</p></div></div>` : '';
  return `<section class="page">${head(3)}<div class="cols">${art(a[4])}${art(a[5])}</div>${boxes}</section>`;
}
function bookCover(b) {
  const link = b.link || (b.title ? 'https://www.yes24.com/Product/Search?query=' + encodeURIComponent(b.title) : '');
  const ph = `<span class="nocover">📖<br>${esc(b.title || '')}</span>`;
  const img = b.cover ? `<img src="${esc(b.cover)}" alt="${esc(b.title || '')} 표지" referrerpolicy="no-referrer" onerror="this.outerHTML=this.dataset.ph" data-ph="${esc(ph)}">` : ph;
  return link ? `<a class="cov" href="${esc(link)}" target="_blank" rel="noopener" title="누르면 책 정보 페이지가 열려요">${img}</a>` : `<span class="cov">${img}</span>`;
}
function bookBox(b) {
  return b && b.title ? `<div class="box"><h3>📚 오늘의 책</h3><div class="book">${bookCover(b)}<div>${b.kind ? `<span class="tag">${esc(b.kind)}</span> ` : ''}<b>${esc(b.title)}</b> · ${esc(b.author)}${b.publisher ? ` · <small>${esc(b.publisher)}</small>` : ''}<p>${esc(b.intro)}</p>${b.link ? `<a href="${esc(b.link)}" target="_blank" rel="noopener">${b.source === 'yes24' ? '예스24에서 책 정보 보기' : '책 정보 보기'}</a>` : ''}${b.source === 'yes24' ? '<div class="by">도서 정보 제공: 예스24</div>' : ''}</div></div></div>` : '';
}
function idiomBoxes(d) {
  const L = (d.idioms || (d.idiom ? [d.idiom] : [])).filter(x => x && x.word);
  if (!L.length) return '';
  return `<div class="grid2">${L.map((x, n) => `<div class="box"><h3>📖 오늘의 사자성어 (${n + 1})</h3><p><b class="idw">${esc(x.word)}${x.hanja ? `(${esc(x.hanja)})` : ''}</b></p><p><b>뜻</b> ${esc(x.meaning)}</p></div>`).join('')}</div>`;
}
function renderV1(d, date) {
  const [a, b, q] = [d.articles, d.book || {}, d.quiz];
  const head = n => `<header><h1>신안초 어린이신문</h1><p>${esc(date)} · ${n}쪽</p></header>`;
  return `<section class="page">${head(1)}<div class="cols">${art(a[0])}${art(a[1])}</div>
<div class="box"><h3>🎯 오늘의 퀴즈</h3><p><b>Q1 넌센스</b> ${esc(q.nonsense.q)}</p><p><b>Q2 어휘</b> ${esc(q.vocab.q)} 힌트: <b>${esc(q.vocab.hint)}</b></p>
<div class="ans">정답: Q1 ${esc(q.nonsense.a)} · Q2 ${esc(q.vocab.a)}</div></div></section>
<section class="page">${head(2)}<div class="cols">${art(a[2])}${art(a[3])}</div>
${idiomBoxes(d)}
${bookBox(b)}</section>` + page3(a, d.extra, head);
}

// v2: 4쪽 — 1쪽 환경·과학 / 2쪽 경제·사회 / 3쪽 스포츠·문화 / 4쪽 교육·인공지능, 쪽마다 아래에 코너
function hangulBoxes(x) {
  const L = (x?.hangul || []).filter(h => h && h.word);
  return L.length ? `<div class="grid2">${L.map((h, n) => `<div class="box"><h3>🌿 오늘의 순우리말 (${n + 1})</h3><p><b class="idw">${esc(h.word)}</b></p><p><b>뜻</b> ${esc(h.meaning)}</p><p><small>${esc(h.example)}</small></p></div>`).join('')}</div>` : '';
}
function renderV2(d, date) {
  const [a, x, q] = [d.articles, d.extra || {}, d.quiz];
  const e = x.english || {}, p = x.proverb || {};
  const head = n => `<header><h1>신안초 어린이신문</h1><p>${esc(date)} · ${n}쪽</p></header>`;
  const pg = (n, i, bottom) => `<section class="page">${head(n)}<div class="cols">${art(a[i])}${art(a[i + 1])}</div>${bottom}</section>`;
  const quiz = q ? `<div class="box"><h3>🎯 오늘의 퀴즈</h3><p><b>Q1 넌센스</b> ${esc(q.nonsense.q)}</p><p><b>Q2 어휘</b> ${esc(q.vocab.q)} 힌트: <b>${esc(q.vocab.hint)}</b></p><div class="ans">정답: Q1 ${esc(q.nonsense.a)} · Q2 ${esc(q.vocab.a)}</div></div>` : '';
  const eng = x.english ? `<div class="grid2"><div class="box"><h3>🌏 오늘의 영어 한 마디</h3><p><b>${esc(e.phrase)}</b> · ${esc(e.ko)}</p><p>${esc(e.example)}<br><small>${esc(e.exampleKo)}</small></p></div><div class="box"><h3>📜 오늘의 속담</h3><p><b>${esc(p.text)}</b></p><p>${esc(p.meaning)}</p><p><small>${esc(p.example)}</small></p></div></div>` : '';
  const act = x.mission ? `<div class="grid2"><div class="box"><h3>🌱 오늘의 작은 실천</h3><p>${esc(x.mission?.text)}</p></div><div class="box"><h3>💬 친구와 이야기해 봐요</h3><p>${esc(x.debate?.q)}</p></div></div>` : '';
  const ox = (x.ox || []).length ? `<div class="box"><h3>⭕❌ 오늘 신문 속 OX 퀴즈</h3>${x.ox.map((o, n) => `<p><b>${n + 1}.</b> ${esc(o.q)}</p>`).join('')}<div class="ans">정답: ${x.ox.map((o, n) => `${n + 1}번 ${esc(o.a)}`).join(' · ')}</div></div>` : '';
  const wr = x.writing?.topic ? `<div class="box"><h3>✍️ 오늘의 글쓰기</h3><p><b>${esc(x.writing.topic)}</b></p><p><small>첫 문장 예시: ${esc(x.writing.start)}</small></p></div>` : '';
  // 쪽마다 아래 코너의 양이 비슷하도록 나눠 담았어요(약 200~250px)
  return pg(1, 0, quiz + ox) + pg(2, 2, idiomBoxes(d) + eng) + pg(3, 4, bookBox(d.book) + act) + pg(4, 6, hangulBoxes(x) + wr);
}
function render(d, date) { return (d.v || 0) >= 2 && d.articles[6] ? renderV2(d, date) : renderV1(d, date); }
