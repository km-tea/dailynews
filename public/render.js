const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function art(a) {
  const pic = a.img ? `<figure><img src="${esc(a.img)}" alt="" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('none')"><figcaption>사진 출처: ${esc(a.site || '원문')} · <a href="${esc(a.link)}" target="_blank" rel="noopener">원문 보기</a></figcaption></figure>`
    : `<figure class="none"><figcaption>사진 없음 · <a href="${esc(a.link)}" target="_blank" rel="noopener">원문 보기</a></figcaption></figure>`;
  const by = [a.site, a.reporter].filter(Boolean).map(esc).join(' · ');
  const byline = by ? `<div class="by">출처: ${by}</div>` : '';
  return `<article><span class="tag">${esc(a.section)}</span><h2>${esc(a.title)}</h2>${byline}${pic}${(a.body || []).map(t => `<p>${esc(t)}</p>`).join('')}
<p><b>개념 설명</b> ${esc(a.concept)}</p><div class="think">🤔 <b>생각해 보기</b> ${esc(a.think)}</div><div class="vocab">📘 <b>핵심 어휘</b> ${(a.vocab || []).map(esc).join(' · ')}</div></article>`;
}
function render(d, date) {
  const [a, i, b, q] = [d.articles, d.idiom, d.book, d.quiz];
  const head = n => `<header><h1>신안초 어린이신문</h1><p>${esc(date)} · ${n}쪽</p></header>`;
  return `<section class="page">${head(1)}<div class="cols">${art(a[0])}${art(a[1])}</div>
<div class="box"><h3>🎯 오늘의 퀴즈</h3><p><b>Q1 넌센스</b> ${esc(q.nonsense.q)}</p><p><b>Q2 어휘</b> ${esc(q.vocab.q)} 힌트: <b>${esc(q.vocab.hint)}</b></p>
<div class="ans">정답: Q1 ${esc(q.nonsense.a)} · Q2 ${esc(q.vocab.a)}</div></div></section>
<section class="page">${head(2)}<div class="cols">${art(a[2])}${art(a[3])}</div>
<div class="box"><h3>🖼 네컷 사자성어 · ${esc(i.word)}(${esc(i.hanja)})</h3><p><b>뜻</b> ${esc(i.meaning)}</p>
<div class="toon${i.img ? '' : ' noimg'}">${i.img ? `<img src="${i.img}" alt="">` : ''}<ol>${(i.lines || []).map(l => `<li>${esc(l)}</li>`).join('')}</ol></div></div>
<div class="box"><h3>📚 오늘의 책</h3><div class="book">${b.cover ? `<img src="${esc(b.cover)}" alt="표지">` : ''}<div><b>${esc(b.title)}</b> · ${esc(b.author)}<p>${esc(b.intro)}</p>${b.link ? `<a href="${esc(b.link)}" target="_blank" rel="noopener">책 정보 보기</a>` : ''}</div></div></div></section>`;
}
