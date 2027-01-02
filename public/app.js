'use strict';

/* Post a Plate — front-end logic. All user text is escaped before it
   touches the DOM (see esc()), so plates/reviews/remixes can't inject HTML. */

const $ = (sel) => document.querySelector(sel);

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let TABLES = [];
let activeTable = ''; // '' = all tables
const votedVerdicts = new Set(); // plate ids this visitor has voted on (session only)

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

async function boot() {
  try {
    const meta = await (await fetch('/api/meta')).json();
    TABLES = meta.tables;
    $('#todays-question').textContent = meta.question;
    buildTableSelect();
    buildChips();
  } catch {
    $('#todays-question').textContent = "What's on your plate today?";
  }
  wireComposer();
  wireReviews();
  await loadFeed();
  window.addEventListener('hashchange', resolveHash);
  await resolveHash();
}

function buildTableSelect() {
  const sel = $('#f-table');
  sel.innerHTML = TABLES.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
}

function buildChips() {
  const wrap = $('#table-chips');
  const all = [{ name: '', label: 'All tables' }, ...TABLES.map((t) => ({ name: t, label: t }))];
  wrap.innerHTML = all.map((t) =>
    `<button type="button" class="chip${t.name === activeTable ? ' active' : ''}" data-table="${esc(t.name)}">${esc(t.label)}</button>`
  ).join('');
  wrap.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      activeTable = chip.dataset.table;
      buildChips();
      loadFeed();
    });
  });
}

// ---------------------------------------------------------------------------
// Feed
// ---------------------------------------------------------------------------

async function loadFeed() {
  const feed = $('#feed');
  const qs = activeTable ? `?table=${encodeURIComponent(activeTable)}` : '';
  try {
    await ensureShelfTitles();
    const data = await (await fetch(`/api/plates${qs}`)).json();
    feed.innerHTML = data.plates.map(plateHtml).join('');
    $('#feed-empty').hidden = data.plates.length > 0;
    feed.querySelectorAll('.plate').forEach(wirePlate);
  } catch {
    feed.innerHTML = '<p class="feed-empty">The table could not be reached. Try refreshing.</p>';
  }
}

function starsHtml(plate) {
  const avg = plate.ratingAvg;
  const full = avg ? Math.round(avg) : 0;
  const stars = [1, 2, 3, 4, 5].map((n) =>
    `<button type="button" class="star${n <= full ? ' on' : ''}" data-stars="${n}" aria-label="Rate ${n} star${n > 1 ? 's' : ''}">★</button>`
  ).join('');
  const summary = plate.ratingCount
    ? `${avg.toFixed(1)} · ${plate.ratingCount} rating${plate.ratingCount === 1 ? '' : 's'}`
    : 'No ratings yet';
  return `<div class="rate-row"><span class="rate-label">Rate it:</span><span class="stars">${stars}</span><span class="rating-summary">${esc(summary)}</span></div>`;
}

function bubbleHtml(item, idx) {
  return `<div class="bubble c${idx % 9}">
    <p>${esc(item.text)}</p>
    <div class="bubble-actions">
      <button type="button" class="upvote-btn" data-upvote="${item.id}">▲ ${item.upvotes}</button>
    </div>
  </div>`;
}

function verdictHtml(plate) {
  const { serve, sendback } = plate.verdict;
  const total = serve + sendback;
  const servePct = total ? Math.round((serve / total) * 100) : 50;
  const backPct = total ? 100 - servePct : 50;
  const counts = total
    ? `<span>🍽️ Serve it — ${serve} (${servePct}%)</span><span>↩️ Send it back — ${sendback} (${backPct}%)</span>`
    : '<span>No verdicts yet — yours could be the first.</span>';
  return `<div class="verdict">
    <p class="section-label">The verdict</p>
    <div class="verdict-bar" aria-hidden="true">
      <div class="verdict-serve" style="width:${servePct}%"></div>
      <div class="verdict-sendback" style="width:${backPct}%"></div>
    </div>
    <div class="verdict-counts">${counts}</div>
    <div class="verdict-btns">
      <button type="button" class="btn btn-small btn-serve" data-verdict="serve">🍽️ Serve it</button>
      <button type="button" class="btn btn-small btn-sendback" data-verdict="sendback">↩️ Send it back</button>
    </div>
  </div>`;
}

function plateHtml(plate) {
  const media = plate.mediaType === 'image'
    ? `<div class="plate-media"><img src="${esc(plate.mediaUrl)}" alt="${esc(plate.title)}" loading="lazy"></div>`
    : plate.mediaType === 'video'
      ? `<div class="plate-media"><video src="${esc(plate.mediaUrl)}" poster="${esc(plate.mediaUrl.replace('/uploads/', '/posters/').replace(/\.mp4$/i, '.jpg'))}" controls preload="metadata" playsinline data-plate-id="${plate.id}"></video></div>`
      : '';

  const reviews = plate.reviews.length
    ? `<div class="bubbles">${plate.reviews.map(bubbleHtml).join('')}</div>`
    : '<p class="empty-note">No reviews yet.</p>';
  const remixes = plate.remixes.length
    ? `<div class="bubbles">${plate.remixes.map(bubbleHtml).join('')}</div>`
    : '<p class="empty-note">No remixes yet — rewrite this caption.</p>';

  const when = new Date(`${plate.createdAt.replace(' ', 'T')}Z`);
  const whenText = Number.isNaN(when.getTime()) ? '' : when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });


  return `<article class="plate" data-id="${plate.id}">
    ${media}
    <div class="plate-body">
      <div class="plate-head">
        <h3 class="plate-title">${esc(plate.title)}</h3>
        <span class="plate-table">${esc(plate.table)}</span>
      </div>
      ${plate.body ? `<p class="plate-text">${esc(plate.body)}</p>` : ''}
      ${reviewCtaHtml(plate)}
      ${whenText ? `<p class="plate-meta">Served ${esc(whenText)}</p>` : ''}
      ${starsHtml(plate)}
      <p class="section-label">One-line reviews</p>
      ${reviews}
      <form class="inline-form" data-form="review">
        <input type="text" maxlength="280" placeholder="Your one-line review…" aria-label="Your one-line review">
        <button type="submit" class="btn btn-small">Review</button>
      </form>
      <p class="section-label">Caption remixes</p>
      ${remixes}
      <form class="inline-form" data-form="remix">
        <input type="text" maxlength="280" placeholder="Remix this caption…" aria-label="Remix this caption">
        <button type="submit" class="btn btn-small">Remix</button>
      </form>
      ${verdictHtml(plate)}
      <div class="plate-foot">
        <button type="button" class="report-btn" data-report>Report this plate</button>
      </div>
    </div>
  </article>`;
}

// ---------------------------------------------------------------------------
// Plate interactions
// ---------------------------------------------------------------------------

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  return data;
}

// Play counter (private): the first time a plate's video starts playing in
// this page view, ping the server once so the play is tallied. Counts are
// never displayed on the site — they are read back through the API only.
const countedPlays = new Set();
document.addEventListener('play', (ev) => {
  const v = ev.target;
  if (!(v instanceof HTMLVideoElement)) return;
  const id = v.dataset.plateId;
  if (!id || countedPlays.has(id)) return;
  countedPlays.add(id);
  fetch(`/api/plates/${id}/play`, { method: 'POST' }).catch(() => {});
}, true);

function refreshPlate(article, plate) {
  const tmp = document.createElement('div');
  tmp.innerHTML = plateHtml(plate);
  const fresh = tmp.firstElementChild;
  article.replaceWith(fresh);
  wirePlate(fresh);
}

function wirePlate(article) {
  const id = article.dataset.id;

  article.querySelectorAll('[data-open-title]').forEach((link) => {
    link.addEventListener('click', (ev) => {
      ev.preventDefault();
      showView('reviews');
      openTitle(Number(link.dataset.openTitle));
    });
  });

  article.querySelectorAll('.star').forEach((star) => {
    star.addEventListener('click', async () => {
      try {
        const { plate } = await postJson(`/api/plates/${id}/rate`, { stars: Number(star.dataset.stars) });
        refreshPlate(article, plate);
      } catch (e) { alert(e.message); }
    });
  });

  article.querySelectorAll('[data-upvote]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const { item } = await postJson(`/api/reviews/${btn.dataset.upvote}/upvote`, {});
        btn.textContent = `▲ ${item.upvotes}`;
      } catch { btn.disabled = false; }
    });
  });

  article.querySelectorAll('.inline-form').forEach((form) => {
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = form.querySelector('input');
      const text = input.value.trim();
      if (!text) return;
      const kind = form.dataset.form === 'remix' ? 'remixes' : 'reviews';
      try {
        await postJson(`/api/plates/${id}/${kind}`, { text });
        await loadFeed();
      } catch (e) { alert(e.message); }
    });
  });

  article.querySelectorAll('[data-verdict]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (votedVerdicts.has(id)) { alert('You already cast a verdict on this plate.'); return; }
      try {
        const { plate } = await postJson(`/api/plates/${id}/verdict`, { choice: btn.dataset.verdict });
        votedVerdicts.add(id);
        refreshPlate(article, plate);
      } catch (e) { alert(e.message); }
    });
  });

  const reportBtn = article.querySelector('[data-report]');
  reportBtn.addEventListener('click', async () => {
    if (!confirm('Report this plate? Three reports pull a plate from the table.')) return;
    try {
      const data = await postJson(`/api/plates/${id}/report`, {});
      if (data.hidden) {
        article.remove();
        if (!$('#feed').querySelector('.plate')) $('#feed-empty').hidden = false;
      } else {
        reportBtn.textContent = 'Reported — thanks.';
        reportBtn.disabled = true;
      }
    } catch (e) { alert(e.message); }
  });
}

// ---------------------------------------------------------------------------
// Composer
// ---------------------------------------------------------------------------

function openComposer(prefillTitle) {
  const form = $('#composer');
  form.hidden = false;
  $('#composer-toggle').hidden = true;
  if (prefillTitle) {
    $('#f-title').value = prefillTitle;
    $('#f-body').focus();
  } else {
    $('#f-title').focus();
  }
  form.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function closeComposer() {
  $('#composer').hidden = true;
  $('#composer-toggle').hidden = false;
}

function wireComposer() {
  $('#composer-toggle').addEventListener('click', () => openComposer(''));
  $('#composer-cancel').addEventListener('click', closeComposer);
  $('#answer-question-btn').addEventListener('click', () => {
    openComposer($('#todays-question').textContent);
  });

  const photoInput = $('#f-photo');
  const videoInput = $('#f-video');

  function syncFileUi() {
    const file = photoInput.files[0] || videoInput.files[0];
    $('#file-name').textContent = file ? file.name : 'No file chosen';
    $('#file-clear').hidden = !file;
    const preview = $('#preview');
    preview.innerHTML = '';
    if (file) {
      const url = URL.createObjectURL(file);
      if (file.type.startsWith('video/')) {
        preview.innerHTML = `<video src="${url}" controls playsinline></video>`;
      } else {
        const img = document.createElement('img');
        img.src = url;
        img.alt = 'Preview of your plate photo';
        preview.appendChild(img);
      }
    }
  }

  // A plate gets a photo OR a video, never both: picking one clears the other.
  photoInput.addEventListener('change', () => { if (photoInput.files[0]) videoInput.value = ''; syncFileUi(); });
  videoInput.addEventListener('change', () => { if (videoInput.files[0]) photoInput.value = ''; syncFileUi(); });
  $('#file-clear').addEventListener('click', () => { photoInput.value = ''; videoInput.value = ''; syncFileUi(); });

  $('#composer').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#form-error');
    errBox.hidden = true;

    const title = $('#f-title').value.trim();
    const body = $('#f-body').value.trim();
    const file = photoInput.files[0] || videoInput.files[0];

    if (!title) { errBox.textContent = 'Give your plate a title or caption.'; errBox.hidden = false; return; }
    if (file && file.type.startsWith('video/') && file.size > 30 * 1024 * 1024) {
      errBox.textContent = 'That video is over 30 MB — trim it down and try again.';
      errBox.hidden = false;
      return;
    }
    if (!file && !body) {
      errBox.textContent = 'A text-only plate needs something written — a question, a lesson, or a take.';
      errBox.hidden = false;
      return;
    }

    const fd = new FormData();
    fd.append('title', title);
    fd.append('body', body);
    fd.append('table', $('#f-table').value);
    if (file) fd.append('media', file);

    const btn = $('#submit-btn');
    btn.disabled = true;
    btn.textContent = 'Serving…';
    try {
      const res = await fetch('/api/plates', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not post your plate.');
      ev.target.reset();
      syncFileUi();
      closeComposer();
      if (activeTable && activeTable !== data.plate.table) {
        activeTable = '';
        buildChips();
      }
      await loadFeed();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) {
      errBox.textContent = e.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Serve it';
    }
  });
}

// ---------------------------------------------------------------------------
// Book & Movie Reviews — a separate long-form section.
// ---------------------------------------------------------------------------

let titlesLoaded = false;
let openTitleId = null;

// --- Deep links + plate → review matching -----------------------------------
// Every shelf title gets a shareable address: /#review-<slug> (the older
// /#title-<id> form works too). Book plates whose headline names a shelf
// title get a "Read the full review" button that jumps straight to it.

let shelfTitlesCache = null;

async function ensureShelfTitles() {
  if (shelfTitlesCache) return shelfTitlesCache;
  try {
    const data = await (await fetch('/api/titles')).json();
    shelfTitlesCache = data.titles || [];
  } catch { shelfTitlesCache = []; }
  return shelfTitlesCache;
}

function titleSlug(name) {
  // Drop any ": Subtitle" so links stay short (e.g. Empire of AI, Breakneck).
  const main = String(name || '').split(':')[0];
  return main.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function shelfTitleForPlate(plate) {
  if (!shelfTitlesCache) return null;
  const hay = String(plate.title || '').toLowerCase();
  return shelfTitlesCache.find((t) => t.title && hay.includes(String(t.title).toLowerCase())) || null;
}

function reviewCtaHtml(plate) {
  const t = shelfTitleForPlate(plate);
  if (!t) return '';
  return `<p class="review-cta"><a class="btn btn-small btn-primary review-link" href="#review-${titleSlug(t.title)}" data-open-title="${t.id}">📖 Read Jesse's full review of ${esc(t.title)}</a></p>`;
}

async function resolveHash() {
  const byId = window.location.hash.match(/^#title-(\d+)$/);
  const bySlug = window.location.hash.match(/^#review-(.+)$/);
  if (byId) {
    const id = Number(byId[1]);
    if (openTitleId === id) return;
    showView('reviews');
    await openTitle(id);
    return;
  }
  if (bySlug) {
    const titles = await ensureShelfTitles();
    const t = titles.find((x) => titleSlug(x.title) === bySlug[1]);
    if (t && openTitleId !== t.id) {
      showView('reviews');
      await openTitle(t.id);
    }
  }
}

function showView(view) {
  const reviews = view === 'reviews';
  if (!reviews && /^#(review-|title-)/.test(window.location.hash)) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  $('#view-plates').hidden = reviews;
  $('#view-reviews').hidden = !reviews;
  $('#nav-plates').classList.toggle('active', !reviews);
  $('#nav-reviews').classList.toggle('active', reviews);
  if (reviews && !titlesLoaded) loadTitles();
  window.scrollTo({ top: 0 });
}

function staticStars(rating, label) {
  if (!rating) return '<span class="rating-none">Not rated yet</span>';
  const full = Math.round(rating);
  const stars = [1, 2, 3, 4, 5].map((n) =>
    `<span class="star static${n <= full ? ' on' : ''}" aria-hidden="true">★</span>`
  ).join('');
  return `<span class="stars" role="img" aria-label="${esc(label || `${rating} out of 5 stars`)}">${stars}</span>`;
}

const FALLBACK_COVERS = { 1: '/covers/empire-of-ai.jpg' };
// Magazine essays shelved as Book titles (the titles table only allows
// Book/Movie); these display with an Essay badge instead.
const ESSAY_TITLES = { 6: true, 7: true, 8: true, 9: true, 10: true, 14: true, 15: true };
function typeBadge(t) {
  if (ESSAY_TITLES[t.id]) return '📰 Essay';
  return t.type === 'Book' ? '📚 Book' : '🎬 Movie';
}
function typeIcon(t) {
  if (ESSAY_TITLES[t.id]) return '📰';
  return t.type === 'Book' ? '📚' : '🎬';
}

function coverHtml(t, cls) {
  const src = t.coverUrl || FALLBACK_COVERS[t.id];
  if (src) {
    return `<img class="${cls}" src="${esc(src)}" alt="Cover of ${esc(t.title)}" loading="lazy">`;
  }
  return `<div class="${cls} cover-ph" aria-hidden="true">${typeIcon(t)}</div>`;
}

async function loadTitles() {
  const grid = $('#titles-grid');
  try {
    const data = await (await fetch('/api/titles')).json();
    titlesLoaded = true;
    grid.innerHTML = data.titles.map(titleCardHtml).join('');
    $('#titles-empty').hidden = data.titles.length > 0;
    grid.querySelectorAll('.title-card').forEach((card) => {
      card.addEventListener('click', () => openTitle(Number(card.dataset.id)));
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openTitle(Number(card.dataset.id));
        }
      });
    });
  } catch {
    grid.innerHTML = '<p class="feed-empty">The review shelf could not be reached. Try refreshing.</p>';
  }
}

function titleCardHtml(t) {
  const meta = [t.creator, t.year].filter(Boolean).join(' · ');
  const community = t.communityAvg
    ? `${t.communityAvg.toFixed(1)} avg · ${t.communityCount} review${t.communityCount === 1 ? '' : 's'}`
    : 'No community reviews yet';
  return `<article class="title-card" data-id="${t.id}" tabindex="0" role="button" aria-label="Read reviews of ${esc(t.title)}">
    ${coverHtml(t, 'title-card-cover')}
    <div class="title-card-body">
      <div class="plate-head">
        <h3 class="plate-title">${esc(t.title)}</h3>
        <span class="type-badge type-${t.type.toLowerCase()}">${typeBadge(t)}</span>
      </div>
      <p class="plate-meta">${esc(meta)}</p>
      <div class="card-ratings">
        <div><span class="mini-label">Host</span>${staticStars(t.hostRating)}</div>
        <div><span class="mini-label">Table</span>${staticStars(t.communityAvg)}<span class="rating-summary">${esc(t.communityAvg ? community : '')}</span></div>
      </div>
      <p class="plate-meta">${t.reviewCount} review${t.reviewCount === 1 ? '' : 's'} at this table →</p>
    </div>
  </article>`;
}

// --- Title detail -----------------------------------------------------------

function longReviewHtml(review, featured) {
  const when = new Date(`${review.createdAt.replace(' ', 'T')}Z`);
  const whenText = Number.isNaN(when.getTime()) ? '' : when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const author = review.isHost
    ? `<span class="host-badge">⭐ Host review</span> ${esc(review.name || 'Jesse')}`
    : esc(review.name || 'A guest at the table');
  const body = review.spoiler
    ? `<div class="spoiler-box">
         <p class="long-text spoiler-blur" aria-hidden="true">${esc(review.text)}</p>
         <button type="button" class="btn btn-small spoiler-reveal">⚠️ Contains spoilers — tap to reveal</button>
       </div>`
    : `<p class="long-text">${esc(review.text)}</p>`;
  return `<article class="long-review${featured ? ' host-review' : ''}" data-review-id="${review.id}">
    <div class="review-head">
      <span class="review-author">${author}</span>
      ${staticStars(review.rating)}
    </div>
    ${whenText ? `<p class="plate-meta">${esc(whenText)}${review.spoiler ? ' · spoiler-tagged' : ''}</p>` : ''}
    ${body}
    <div class="review-foot">
      <button type="button" class="upvote-btn helpful-btn" data-helpful="${review.id}">👍 Helpful · ${review.upvotes}</button>
      <button type="button" class="report-btn" data-review-report="${review.id}">Report</button>
    </div>
  </article>`;
}

function titleDetailHtml(t) {
  const meta = [t.creator, t.year].filter(Boolean).join(' · ');
  const hostBox = `<div class="rating-box host-box">
      <p class="mini-label">⭐ Jesse, your host</p>
      ${staticStars(t.hostRating)}
      <p class="rating-big">${t.hostRating ? `${t.hostRating} / 5` : '—'}</p>
    </div>`;
  const commBox = `<div class="rating-box">
      <p class="mini-label">The table (community)</p>
      ${staticStars(t.communityAvg)}
      <p class="rating-big">${t.communityAvg ? `${t.communityAvg.toFixed(1)} / 5` : '—'}</p>
      <p class="plate-meta">${t.communityCount ? `${t.communityCount} review${t.communityCount === 1 ? '' : 's'}` : 'No reviews yet'}</p>
    </div>`;

  const publicReviews = t.reviews.length
    ? t.reviews.map((r) => longReviewHtml(r, false)).join('')
    : '<p class="empty-note">No community reviews yet — pull up a chair and write the first one.</p>';

  return `<button type="button" class="btn btn-ghost back-btn" id="detail-back">← All books &amp; movies</button>
  <div class="detail-head">
    ${coverHtml(t, 'detail-cover')}
    <div class="detail-info">
      <div class="plate-head">
        <h2 class="detail-title">${esc(t.title)}</h2>
        <span class="type-badge type-${t.type.toLowerCase()}">${typeBadge(t)}</span>
      </div>
      <p class="detail-meta">${esc(meta)}</p>
      <div class="rating-boxes">${hostBox}${commBox}</div>
    </div>
  </div>

  ${t.hostReview ? `<p class="section-label">The host's review</p>${longReviewHtml(t.hostReview, true)}` : '<p class="empty-note">Jesse hasn\'t reviewed this one yet — the table found it first.</p>'}

  <p class="section-label">Reviews from the table</p>
  <div class="long-reviews">${publicReviews}</div>

  <form id="add-review-form" class="composer review-form">
    <h3>Add your review</h3>
    <label class="field">
      <span>Your name <em>(optional)</em></span>
      <input type="text" id="r-name" maxlength="80" placeholder="How should the table know you?">
    </label>
    <label class="field">
      <span>Your star rating</span>
      <select id="r-rating">
        <option value="5">★★★★★ — Loved it</option>
        <option value="4">★★★★☆ — Really good</option>
        <option value="3" selected>★★★☆☆ — Worth it</option>
        <option value="2">★★☆☆☆ — Meh</option>
        <option value="1">★☆☆☆☆ — Not for me</option>
      </select>
    </label>
    <label class="field">
      <span>Your review <em>(long-form — up to 5,000 characters)</em></span>
      <textarea id="r-text" rows="6" maxlength="5000" placeholder="Your full take — what worked, what didn't, who it's for…" required></textarea>
    </label>
    <label class="field checkbox-field">
      <input type="checkbox" id="r-spoiler">
      <span>My review contains spoilers</span>
    </label>
    <p class="form-error" id="r-form-error" role="alert" hidden></p>
    <div class="form-actions">
      <button type="submit" class="btn btn-primary">Publish review</button>
    </div>
  </form>`;
}

async function openTitle(id) {
  try {
    const data = await (await fetch(`/api/titles/${id}`)).json();
    if (!data.title) throw new Error('not found');
    openTitleId = id;
    history.replaceState(null, '', `#review-${titleSlug(data.title.title)}`);
    const detail = $('#title-detail');
    detail.innerHTML = titleDetailHtml(data.title);
    detail.hidden = false;
    $('#titles-browser').hidden = true;
    wireTitleDetail(detail, id);
    window.scrollTo({ top: 0 });
  } catch {
    alert('That title could not be loaded.');
  }
}

function closeTitle() {
  openTitleId = null;
  history.replaceState(null, '', window.location.pathname + window.location.search);
  $('#title-detail').hidden = true;
  $('#title-detail').innerHTML = '';
  $('#titles-browser').hidden = false;
  titlesLoaded = false;
  loadTitles();
}

function wireTitleDetail(detail, id) {
  detail.querySelector('#detail-back').addEventListener('click', closeTitle);

  detail.querySelectorAll('.spoiler-reveal').forEach((btn) => {
    btn.addEventListener('click', () => {
      const box = btn.closest('.spoiler-box');
      const text = box.querySelector('.spoiler-blur');
      text.classList.remove('spoiler-blur');
      text.removeAttribute('aria-hidden');
      btn.remove();
    });
  });

  detail.querySelectorAll('[data-helpful]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const { review } = await postJson(`/api/title-reviews/${btn.dataset.helpful}/upvote`, {});
        btn.textContent = `👍 Helpful · ${review.upvotes}`;
      } catch { btn.disabled = false; }
    });
  });

  detail.querySelectorAll('[data-review-report]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Report this review? Three reports hide a review.')) return;
      try {
        const data = await postJson(`/api/title-reviews/${btn.dataset.reviewReport}/report`, {});
        const card = btn.closest('.long-review');
        if (data.hidden) {
          card.remove();
        } else {
          btn.textContent = 'Reported — thanks.';
          btn.disabled = true;
        }
      } catch (e) { alert(e.message); }
    });
  });

  detail.querySelector('#add-review-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#r-form-error');
    errBox.hidden = true;
    const text = $('#r-text').value.trim();
    if (!text) {
      errBox.textContent = 'Write your review first.';
      errBox.hidden = false;
      return;
    }
    try {
      await postJson(`/api/titles/${id}/reviews`, {
        name: $('#r-name').value.trim(),
        rating: Number($('#r-rating').value),
        text,
        spoiler: $('#r-spoiler').checked,
      });
      await openTitle(id); // re-render with fresh averages and the new review
    } catch (e) {
      errBox.textContent = e.message;
      errBox.hidden = false;
    }
  });
}

// --- Create-a-title form ------------------------------------------------------

function wireReviews() {
  $('#nav-plates').addEventListener('click', () => showView('plates'));
  $('#nav-reviews').addEventListener('click', () => showView('reviews'));

  const form = $('#title-composer');
  const toggle = $('#title-composer-toggle');
  toggle.addEventListener('click', () => {
    form.hidden = false;
    toggle.hidden = true;
    $('#t-title').focus();
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('#title-composer-cancel').addEventListener('click', () => {
    form.hidden = true;
    toggle.hidden = false;
  });

  const coverInput = $('#t-cover');
  function syncCoverUi() {
    const file = coverInput.files[0];
    $('#t-file-name').textContent = file ? file.name : 'No cover chosen';
    $('#t-file-clear').hidden = !file;
    const preview = $('#t-preview');
    preview.innerHTML = '';
    if (file) {
      const img = document.createElement('img');
      img.src = URL.createObjectURL(file);
      img.alt = 'Preview of the cover';
      preview.appendChild(img);
    }
  }
  coverInput.addEventListener('change', syncCoverUi);
  $('#t-file-clear').addEventListener('click', () => { coverInput.value = ''; syncCoverUi(); });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#t-form-error');
    errBox.hidden = true;

    const title = $('#t-title').value.trim();
    const creator = $('#t-creator').value.trim();
    const text = $('#t-text').value.trim();
    const cover = coverInput.files[0];
    if (!title || !creator || !text) {
      errBox.textContent = 'A title, its creator, and your review are all required.';
      errBox.hidden = false;
      return;
    }
    if (cover && cover.size > 15 * 1024 * 1024) {
      errBox.textContent = 'That cover image is over 15 MB.';
      errBox.hidden = false;
      return;
    }

    const fd = new FormData();
    fd.append('title', title);
    fd.append('type', $('#t-type').value);
    fd.append('creator', creator);
    fd.append('year', $('#t-year').value);
    fd.append('name', $('#t-name').value.trim());
    fd.append('isHost', $('#t-host').checked ? '1' : '');
    fd.append('rating', $('#t-rating').value);
    fd.append('text', text);
    fd.append('spoiler', $('#t-spoiler').checked ? '1' : '');
    if (cover) fd.append('cover', cover);

    const btn = $('#t-submit-btn');
    btn.disabled = true;
    btn.textContent = 'Publishing…';
    try {
      const res = await fetch('/api/titles', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not publish that review.');
      form.reset();
      syncCoverUi();
      form.hidden = true;
      toggle.hidden = false;
      titlesLoaded = false;
      await loadTitles();
      openTitle(data.title.id);
    } catch (e) {
      errBox.textContent = e.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Publish review';
    }
  });
}

boot();
