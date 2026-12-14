// Summer Housing Swipe – app logic
const CFG = window.HOUSE_CONFIG;
const PEOPLE = CFG.people;
const COLORS = ["#2f7a57", "#c9622a", "#4a6fb3", "#9b4fa8", "#b8860b", "#2a8a8a"];
const colorOf = (name) => COLORS[Math.max(0, PEOPLE.indexOf(name)) % COLORS.length];
const VOTE_PTS = { love: 3, yes: 2, no: 0, dealbreaker: -4 };
const VOTE_LABEL = { love: "★ Love", yes: "♥ Like", no: "✕ Nope", dealbreaker: "⛔ Dealbreaker" };
const STATUS = ["", "Contacted", "Toured / video call", "Applied", "Booked! 🎉", "Gone / unavailable", "Ruled out"];
const DEMO = !CFG.firebase || !CFG.firebase.apiKey || CFG.firebase.apiKey.startsWith("PASTE");

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https:\/\//i.test(u || "") ? u : "#");
const money = (n) => "$" + Math.round(n).toLocaleString();
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------------- state ----------------
const S = {
  me: ls.get("hs_me", null),
  base: [],          // listings from listings.json
  custom: {},        // listings added by admin {id: listing}
  votes: {},         // votes[listingId][person] = {vote, rating}
  status: {},        // status[listingId] = {status, note}
  removed: {},       // removed[listingId] = {state: "archived" | "deleted", ts}
  adminView: "active",
  comments: {},      // comments[listingId] = [{by,text,ts}]
  suggestions: [],
  settings: {},
  office: { lat: 42.2918, lng: -71.5729, name: "Marvell" },
  history: [],       // undo stack of listing ids
  adminOpen: false,
  gfilter: "all",
};
const everyListing = () => [...S.base, ...Object.values(S.custom)];
// Listings the admin archived or deleted are hidden everywhere except the Admin tab's Archived view.
const allListings = () => everyListing().filter((l) => !S.removed[l.id]);
const archivedListings = () => everyListing().filter((l) => S.removed[l.id]?.state === "archived");
const byId = (id) => everyListing().find((l) => l.id === id);
const myVote = (id) => S.votes[id]?.[S.me];

// ---------------- data store (Firebase or demo/localStorage) ----------------
const store = await (async () => {
  const listeners = {};
  const emit = (col, data) => (listeners[col] || []).forEach((cb) => cb(data));
  if (DEMO) {
    const KEY = "hs_demo_db";
    const db = () => ls.get(KEY, { votes: {}, status: {}, comments: {}, custom: {}, suggestions: {}, settings: {} });
    const save = (d) => { ls.set(KEY, d); Object.keys(d).forEach((c) => emit(c, d[c])); };
    window.addEventListener("storage", (e) => { if (e.key === KEY) { const d = db(); Object.keys(d).forEach((c) => emit(c, d[c])); } });
    return {
      mode: "demo",
      on(col, cb) { (listeners[col] ||= []).push(cb); cb(db()[col] || {}); },
      set(col, id, val) { const d = db(); d[col] ||= {}; d[col][id] = val; save(d); return Promise.resolve(); },
      del(col, id) { const d = db(); if (d[col]) delete d[col][id]; save(d); return Promise.resolve(); },
      add(col, val) { const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6); return this.set(col, id, val); },
    };
  }
  const fb = await import("./vendor/firebase.js");
  const app = fb.initializeApp(CFG.firebase);
  const db = fb.getFirestore(app);
  return {
    mode: "live",
    on(col, cb, onErr) {
      fb.onSnapshot(fb.collection(db, col), (snap) => {
        const out = {}; snap.forEach((d) => (out[d.id] = d.data())); cb(out); setSync("live");
      }, (err) => { console.error(err); setSync("err"); toast("Can't reach the database – check SETUP.md step 3 (rules)."); onErr && onErr(err); });
    },
    set(col, id, val) { return fb.setDoc(fb.doc(db, col, id), val).catch(fail); },
    del(col, id) { return fb.deleteDoc(fb.doc(db, col, id)).catch(fail); },
    add(col, val) { return fb.addDoc(fb.collection(db, col), val).catch(fail); },
  };
})();
function fail(e) { console.error(e); toast("Couldn't save – are you online?"); setSync("err"); }
function setSync(mode) { const d = $("#sync-dot"); d.className = "sync-dot " + mode; d.title = { live: "Live – synced with the group", demo: "Demo mode – only saved in this browser", err: "Not syncing" }[mode] || ""; }

// ---------------- boot ----------------
async function boot() {
  const data = await fetch("listings.json").then((r) => r.json());
  S.base = data.listings;
  S.office = data.office || S.office;
  if (DEMO) $("#demo-note").classList.remove("hidden");
  renderPeople();

  store.on("votes", (docs) => {
    const prevLikes = snapshotLikes();
    S.votes = {};
    for (const d of Object.values(docs)) { if (!d || !d.listingId || !d.person) continue; (S.votes[d.listingId] ||= {})[d.person] = { vote: d.vote, rating: d.rating ?? null, ts: d.ts || 0 }; }
    announceNewLikes(prevLikes);
    refresh();
  });
  store.on("status", (docs) => { S.status = docs || {}; refresh(["admin", "group"]); });
  store.on("removed", (docs) => { S.removed = docs || {}; if (shownId && S.removed[shownId]) shownId = null; refresh(); });
  store.on("comments", (docs) => {
    S.comments = {};
    Object.values(docs || {}).sort((a, b) => (a.ts || 0) - (b.ts || 0)).forEach((c) => (S.comments[c.listingId] ||= []).push(c));
    renderAllComments();
  });
  store.on("custom", (docs) => { S.custom = {}; Object.entries(docs || {}).forEach(([id, l]) => (S.custom[id] = normalizeCustom(id, l))); refresh(); });
  store.on("suggestions", (docs) => { S.suggestions = Object.entries(docs || {}).map(([id, s]) => ({ id, ...s })).sort((a, b) => (b.ts || 0) - (a.ts || 0)); refresh(["admin"]); });
  store.on("settings", (docs) => { S.settings = docs?.admin || {}; if (S.adminOpen && !rememberedAdmin() && ls.get("hs_admin_key", null)) S.adminOpen = false; refresh(["admin"]); });
  store.on("pollDone", (docs) => { S.pollDone = docs || {}; S.pollLoaded = true; maybeAskPoll(); refresh(["admin"]); });
  store.on("pollAnswers", (docs) => { S.pollAnswers = Object.values(docs || {}); refresh(["admin"]); });
  if (store.mode === "demo") setSync("demo");

  if (S.me && PEOPLE.includes(S.me)) enterApp(); else showLogin();
}

function normalizeCustom(id, l) {
  const photos = (l.photos || []).filter((u) => /^https:\/\//.test(u));
  return {
    id, custom: true, source: l.source || "Added by Nate", url: l.url, title: l.title, town: l.town || "", type: "Listing",
    beds: +l.beds || 0, baths: l.baths || "", monthly: +l.monthly || 0, perPerson: Math.round((+l.monthly || 0) / PEOPLE.length),
    total: Math.round((+l.monthly || 0) * 83 / 30.44), priceNote: "Entered manually – double-check on the listing",
    rating: null, reviews: null, scale: 5, amenities: l.amenities || [], cancel: "", photos, minStay: "",
    lat: l.lat != null && l.lat !== "" ? +l.lat : null, lng: l.lng != null && l.lng !== "" ? +l.lng : null,
    commute: { lo: +l.clo || null, hi: +l.chi || null, miles: null }, locScore: null, locHighlights: [], blurb: l.blurb || "",
    flags: [+l.beds === 3 ? "3 bedrooms – two of us would share" : null, "Added manually"].filter(Boolean), addedTs: l.ts || 0,
  };
}

// ---------------- login ----------------
function renderPeople() {
  $("#people-buttons").innerHTML = PEOPLE.map((p) => `<button class="person-btn" data-person="${esc(p)}"><span class="av">${p === CFG.admin ? "👑" : "🙂"}</span>${esc(p)}</button>`).join("");
  $$("#people-buttons .person-btn").forEach((b) => b.addEventListener("click", () => { S.me = b.dataset.person; ls.set("hs_me", S.me); enterApp(); }));
}
function showLogin() { $("#screen-login").classList.remove("hidden"); $("#screen-main").classList.add("hidden"); }
function enterApp() {
  $("#screen-login").classList.add("hidden"); $("#screen-main").classList.remove("hidden");
  $("#me-btn").textContent = (S.me === CFG.admin ? "👑 " : "🙂 ") + S.me + " ▾";
  $(".admin-tab").classList.toggle("hidden", S.me !== CFG.admin);
  S.history = [];
  showTab(ls.get("hs_tab", "swipe"));
  refresh();
  maybeAskPoll();
}

// ---------------- one-time anonymous poll ----------------
// Answers are saved WITHOUT a name or time; a separate list only records who has answered (so nobody is asked twice).
const POLL = {
  id: "kate5th",
  question: "Are you OK with Kate from CDI living with us this summer as a 5th person?",
  options: ["Yes", "Yes, but let's talk first", "No"],
};
function maybeAskPoll() {
  if (!S.me || S.me === CFG.admin || !S.pollLoaded) return;
  if (S.pollDone?.[`${POLL.id}__${S.me}`] || ls.get(`hs_poll_${POLL.id}_${S.me}`, false) || S.pollLater === S.me) return;
  const m = $("#poll"); if (!m.classList.contains("hidden")) return;
  $("#poll-q").textContent = POLL.question;
  $("#poll-opts").innerHTML = POLL.options.map((o, i) => `<button class="poll-opt" data-i="${i}">${esc(o)}</button>`).join("");
  $$("#poll-opts .poll-opt").forEach((b) => b.addEventListener("click", async () => {
    const answer = POLL.options[+b.dataset.i];
    m.classList.add("hidden");
    ls.set(`hs_poll_${POLL.id}_${S.me}`, true);
    await store.add("pollAnswers", { poll: POLL.id, answer });
    await store.set("pollDone", `${POLL.id}__${S.me}`, { poll: POLL.id, person: S.me });
    toast("Thanks – your answer was saved anonymously.");
  }));
  m.classList.remove("hidden");
}
$("#poll-later").addEventListener("click", () => { S.pollLater = S.me; $("#poll").classList.add("hidden"); });
$("#me-btn").addEventListener("click", () => { if (confirmSwitch()) { S.me = null; ls.set("hs_me", null); S.adminOpen = false; showLogin(); } });
function confirmSwitch() { return true; }

// ---------------- tabs ----------------
let bigmap = null;
function showTab(tab) {
  if (tab === "admin" && S.me !== CFG.admin) tab = "swipe";
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
  $$(".view").forEach((v) => v.classList.toggle("hidden", v.id !== "view-" + tab));
  ls.set("hs_tab", tab);
  if (tab === "map") setTimeout(renderMap, 30);
  refresh([tab]);
  window.scrollTo(0, 0);
}
$$(".tab").forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));
document.addEventListener("click", (e) => { const g = e.target.closest("[data-goto]"); if (g) showTab(g.dataset.goto); });

function refresh(only) {
  if (!S.me) return;
  const want = (k) => !only || only.includes(k);
  if (want("swipe")) renderDeck();
  if (want("picks")) renderPicks();
  if (want("group")) renderGroup();
  if (want("admin")) renderAdmin();
  if (want("map") && bigmap && !$("#view-map").classList.contains("hidden")) renderMap();
}

// ---------------- helpers ----------------
function photoUrl(l, i, big = false) {
  let u = l.photos?.[i];
  if (!u) return null;
  if (u.includes("muscache.com") && !u.includes("im_w=")) u += big ? "?im_w=1200" : "?im_w=720";
  return u;
}
const avgCommute = (l) => { const c = l.commute || {}; return c.lo ? Math.round((c.lo + c.hi) / 2) : null; };
function commuteText(l) { const a = avgCommute(l); return a ? `~${a} min` : "?"; }
function commuteClass(l) { const a = avgCommute(l); if (!a) return ""; return a <= 25 ? "good" : a <= 32 ? "" : "warn"; }
const summerPP = (l) => (l.total ? l.total / PEOPLE.length : l.perPerson * 83 / 30.44);
function ratingText(l) {
  if (!l.rating) return l.reviews && +l.reviews > 0 ? `${l.reviews} review${+l.reviews > 1 ? "s" : ""}` : "New";
  return `★ ${l.rating}${l.scale === 10 ? "/10" : ""}`;
}
function likersOf(id) {
  const v = S.votes[id] || {};
  return Object.entries(v).filter(([p, x]) => p !== S.me && (x.vote === "yes" || x.vote === "love")).map(([p, x]) => ({ p, vote: x.vote }));
}
function bubblesHTML(id) {
  return likersOf(id).map(({ p, vote }) => `<div class="bubble"><span class="ini" style="background:${colorOf(p)}">${esc(p[0])}</span>${esc(p)} ${vote === "love" ? "loves it ★" : "likes it ♥"}</div>`).join("");
}
function imgTag(u, cls = "", extra = "") { return u ? `<img class="${cls}" src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.classList.add('broken')" ${extra}>` : ""; }

// ---------------- LISTING PAGE (used for swiping and for the detail sheet) ----------------
function photoGridHTML(l) {
  const ph = l.photos || [];
  if (!ph.length) return `<div class="pgrid-wrap"><div class="pgrid"><div class="ppage one"><div class="noimg">🏡</div></div></div></div>`;
  const pages = [];
  for (let i = 0; i < ph.length; i += 4) pages.push(ph.slice(i, i + 4).map((_, k) => i + k));
  return `<div class="pgrid-wrap">
    <div class="pgrid">${pages.map((idx) => `<div class="ppage n${idx.length}">${idx.map((i) => `<button class="tile" data-photo="${i}">${imgTag(photoUrl(l, i))}</button>`).join("")}</div>`).join("")}</div>
    ${pages.length > 1 ? `<button class="pg-arrow prev" data-pg="-1" aria-label="Previous photos" disabled>‹</button><button class="pg-arrow next" data-pg="1" aria-label="More photos">›</button><div class="pg-dots">${pages.map((_, i) => `<i class="${i ? "" : "on"}"></i>`).join("")}</div>` : ""}<div class="pg-hint">${ph.length} photos</div>
    <div class="swipe-stamp yes">LIKE ♥</div><div class="swipe-stamp no">NOPE ✕</div>
    <span class="src-badge">${esc(l.source)}</span>
    <div class="bubbles">${bubblesHTML(l.id)}</div>
  </div>`;
}
function listingHTML(l) {
  const flags = (l.flags || []).filter((f) => !/own room/.test(f));
  return `<div class="lp" data-lp="${esc(l.id)}">
    ${photoGridHTML(l)}
    <div class="lp-body">
      <h2 class="lp-title">${esc(l.title)}</h2>
      <div class="lp-sub">📍 ${esc(l.town)} · ${esc(l.type || "")} · 🛏 ${l.beds} bd${l.baths ? " · 🛁 " + esc(l.baths) + " ba" : ""}</div>
      <div class="stats">
        <div class="stat money"><b>${money(l.perPerson)}</b><span>each / month</span></div>
        <div class="stat money"><b>${money(summerPP(l))}</b><span>each / whole summer</span></div>
        <div class="stat ${commuteClass(l)}"><b>🚗 ${commuteText(l)}</b><span>drive to Marvell</span></div>
        <div class="stat"><b>${l.rating ? "★ " + esc(l.rating) + (l.scale === 10 ? "/10" : "") : "—"}</b><span>${l.rating ? (l.reviews ? esc(l.reviews) + " reviews" : "rating") : (+l.reviews ? esc(l.reviews) + (+l.reviews > 1 ? " reviews" : " review") + ", no score" : "no reviews yet")}</span></div>
      </div>
      ${l.alt ? `<a class="alt-line" href="${esc(safeUrl(l.alt.url))}" target="_blank" rel="noopener">💡 Cheaper on ${esc(l.alt.label.split(" ")[0])}: ${money(l.alt.monthly / PEOPLE.length)}/person/month ↗</a>` : ""}
      ${flags.length || l.beds >= 4 ? `<div class="chips">${l.beds >= 4 ? `<span class="chip good">Everyone gets their own room</span>` : ""}${flags.map((f) => `<span class="chip ${/Mixed|Below|after/.test(f) ? "bad" : /share/.test(f) ? "warn" : ""}">${esc(f)}</span>`).join("")}</div>` : ""}
      ${l.blurb ? `<p class="blurb">${esc(l.blurb)}</p>` : ""}
      <div class="sec loc"><div class="loc-score ${l.locScore >= 7.5 ? "good" : l.locScore >= 5.5 ? "" : "meh"}"><b>${l.locScore ?? "–"}</b><span>/10</span></div>
        <div><h3>Location</h3><p>${esc(l.locText || "No location info.")}</p></div></div>
      <div class="sec"><h3>Amenities</h3>
        <div class="amen">${(l.amen || (l.amenities || []).map((t) => ({ i: "✔️", t }))).map((a) => `<div class="am"><span>${a.i}</span>${esc(a.t)}</div>`).join("") || "<span class='muted'>Not listed</span>"}</div>
        ${l.source === "Furnished Finder" ? `<p class="note">Ask the landlord whether utilities and Wi-Fi are included, plus any cleaning fee or deposit.</p>` : ""}
      </div>
      ${l.lat != null ? `<div class="sec"><div class="minimap" data-map="${esc(l.id)}"></div></div>` : ""}
      <div class="sec links">
        <a class="primary" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">Open on ${esc(l.source)} ↗</a>
        ${l.lat != null ? `<a class="ghost" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/${l.lat},${l.lng}/42.2918164,-71.5728509">Directions ↗</a>` : ""}
      </div>
      <div class="sec"><h3>Group</h3><div class="sheet-votes">${groupVotesHTML(l.id)}</div></div>
      <div class="sec"><h3>💬 Comments</h3>
        <div class="comments" data-cmts="${esc(l.id)}"></div>
        <form class="cmt-form" data-cmtform="${esc(l.id)}"><input maxlength="400" placeholder="Add a note for the group…"><button class="primary">Post</button></form>
      </div>
    </div>
  </div>`;
}
const maps = new Map();
function wireListing(root, l) {
  // photo pages
  const grid = root.querySelector(".pgrid");
  if (grid) {
    const pages = grid.children.length;
    const sync = () => {
      const i = Math.round(grid.scrollLeft / grid.clientWidth);
      $$(".pg-dots i", root).forEach((d, k) => d.classList.toggle("on", k === i));
      const p = root.querySelector(".pg-arrow.prev"), n = root.querySelector(".pg-arrow.next");
      if (p) p.disabled = i <= 0; if (n) n.disabled = i >= pages - 1;
    };
    grid.addEventListener("scroll", sync, { passive: true });
    $$(".pg-arrow", root).forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const i = Math.round(grid.scrollLeft / grid.clientWidth) + +b.dataset.pg;
      grid.scrollTo({ left: Math.max(0, Math.min(pages - 1, i)) * grid.clientWidth, behavior: "smooth" });
    }));
  }
  $$(".tile", root).forEach((t) => t.addEventListener("click", () => { if ($("#deck").dataset.dragged === "1") return; openLightbox(l, +t.dataset.photo); }));
  // comments
  const f = root.querySelector("[data-cmtform]");
  f && f.addEventListener("submit", (e) => {
    e.preventDefault(); const inp = f.querySelector("input"); const text = inp.value.trim(); if (!text) return;
    store.add("comments", { listingId: l.id, by: S.me, text, ts: Date.now() }); inp.value = "";
  });
  renderAllComments();
  // map
  const mEl = root.querySelector("[data-map]");
  if (mEl && window.L) setTimeout(() => {
    if (!mEl.isConnected) return;
    const m = L.map(mEl, { scrollWheelZoom: false, dragging: !L.Browser.mobile, tap: false });
    tiles().addTo(m);
    const a = [l.lat, l.lng], b = [S.office.lat, S.office.lng];
    L.marker(a, { icon: pinIcon("#2f7a57") }).addTo(m).bindTooltip("This place (approx.)");
    L.marker(b, { icon: officeIcon() }).addTo(m).bindTooltip("Marvell");
    L.polyline([a, b], { color: "#1f4d3a", weight: 2, dashArray: "6 6" }).addTo(m);
    m.fitBounds([a, b], { padding: [30, 30] });
    maps.set(mEl, m);
  }, 50);
}
function cleanupMaps() { for (const [el, m] of maps) if (!el.isConnected) { m.remove(); maps.delete(el); } }
function renderAllComments() {
  $$("[data-cmts]").forEach((box) => {
    const list = S.comments[box.dataset.cmts] || [];
    box.innerHTML = "";
    if (!list.length) { box.innerHTML = `<p class="muted small">No comments yet.</p>`; return; }
    list.forEach((c) => { const d = document.createElement("div"); d.className = "cmt"; const b = document.createElement("b"); b.textContent = c.by; b.style.color = colorOf(c.by); const t = document.createElement("span"); t.textContent = c.text; d.append(b, t); box.append(d); });
  });
}

// lightbox
let lbList = null;
function openLightbox(l, i) {
  const lb = $("#lightbox");
  lb.querySelector(".lb-track").innerHTML = (l.photos || []).map((_, k) => `<div class="lb-slide">${imgTag(photoUrl(l, k, true), "", 'loading="eager"')}</div>`).join("");
  lb.classList.remove("hidden"); document.body.style.overflow = "hidden";
  const tr = lb.querySelector(".lb-track"); lbList = l;
  requestAnimationFrame(() => { tr.scrollLeft = i * tr.clientWidth; lbCount(); });
}
function lbCount() { const tr = $("#lightbox .lb-track"); const n = lbList?.photos?.length || 0; $("#lightbox .lb-count").textContent = `${Math.round(tr.scrollLeft / tr.clientWidth) + 1} / ${n}`; }
function closeLightbox() { $("#lightbox").classList.add("hidden"); if ($("#sheet").classList.contains("hidden")) document.body.style.overflow = ""; }
$("#lightbox .lb-track").addEventListener("scroll", lbCount, { passive: true });
$("#lightbox .lb-close").addEventListener("click", closeLightbox);
$$("#lightbox [data-lb]").forEach((b) => b.addEventListener("click", () => { const tr = $("#lightbox .lb-track"); tr.scrollBy({ left: +b.dataset.lb * tr.clientWidth, behavior: "smooth" }); }));

// ---------------- SWIPE (one listing page at a time) ----------------
function deckOrder() {
  // Best fits first (pre-computed "fit" score in listings.json); places added later by the admin go on top.
  const fit = (l) => (l.custom ? 1000 + (l.addedTs || 0) / 1e13 : l.fit ?? 0);
  return allListings().filter((l) => !myVote(l.id)).sort((a, b) => fit(b) - fit(a));
}
let shownId = null;
function renderDeck() {
  const deck = $("#deck"); const list = deckOrder(); const total = allListings().length;
  $("#deck-count").textContent = list.length ? `Place ${total - list.length + 1} of ${total}` : `All ${total} seen`;
  $("#undo-btn").disabled = !S.history.length;
  $("#deck-empty").classList.toggle("hidden", list.length > 0);
  $("#swipe-buttons").classList.toggle("hidden", list.length === 0);
  deck.classList.toggle("hidden", list.length === 0);
  const top = list[0];
  if (!top) { deck.innerHTML = ""; shownId = null; cleanupMaps(); return; }
  if (shownId === top.id && deck.firstElementChild) {
    // same place still showing: refresh live bits only
    const b = deck.querySelector(".bubbles"); if (b) b.innerHTML = bubblesHTML(top.id);
    const g = deck.querySelector(".sheet-votes"); if (g) g.innerHTML = groupVotesHTML(top.id);
    return;
  }
  shownId = top.id;
  deck.innerHTML = listingHTML(top);
  cleanupMaps();
  wireListing(deck, top);
  attachSwipe(deck);
  deck.classList.remove("leaving"); deck.classList.add("entering");
  setTimeout(() => deck.classList.remove("entering"), 260);
}
// Swipe the listing left (nope) or right (like). Vertical movement still scrolls the page.
function attachSwipe(deck) {
  const lp = deck.querySelector(".lp"); if (!lp || lp.dataset.swipe) return; lp.dataset.swipe = "1";
  let sx = 0, sy = 0, dx = 0, down = false, mode = null, pid = null;
  const stamp = (k) => lp.querySelector(".swipe-stamp." + k);
  lp.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("a,input,textarea,select,form,.minimap,.pg-arrow,.vote-pills,.stars")) return;
    down = true; mode = null; sx = e.clientX; sy = e.clientY; dx = 0; pid = e.pointerId; deck.dataset.dragged = "0";
  });
  lp.addEventListener("pointermove", (e) => {
    if (!down) return;
    dx = e.clientX - sx; const dy = e.clientY - sy;
    if (!mode) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) { mode = "x"; deck.dataset.dragged = "1"; lp.classList.add("dragging"); try { lp.setPointerCapture(pid); } catch {} }
      else if (Math.abs(dy) > 10) { down = false; return; }
      else return;
    }
    lp.style.transform = `translateX(${dx}px) rotate(${dx / 30}deg)`;
    stamp("yes").style.opacity = dx > 0 ? Math.min(1, dx / 110) : 0;
    stamp("no").style.opacity = dx < 0 ? Math.min(1, -dx / 110) : 0;
  });
  const end = () => {
    if (!down) return; down = false;
    if (mode !== "x") return;
    lp.classList.remove("dragging");
    if (dx > 110 || dx < -110) {
      const v = dx > 0 ? "yes" : "no";
      lp.style.transition = "transform .25s ease-in, opacity .25s"; lp.style.transform = `translateX(${dx > 0 ? 900 : -900}px) rotate(${dx > 0 ? 18 : -18}deg)`; lp.style.opacity = "0";
      const id = shownId; setTimeout(() => { castVote(id, v); window.scrollTo({ top: 0 }); }, 200);
    } else {
      lp.style.transition = "transform .2s"; lp.style.transform = ""; stamp("yes").style.opacity = 0; stamp("no").style.opacity = 0;
      setTimeout(() => (lp.style.transition = ""), 220);
    }
    setTimeout(() => (deck.dataset.dragged = "0"), 60);
  };
  lp.addEventListener("pointerup", end); lp.addEventListener("pointercancel", end);
}
function castVote(id, vote, keepRating = true) {
  const prev = myVote(id);
  const rating = keepRating && prev && (vote === "yes" || vote === "love") ? prev.rating ?? null : null;
  (S.votes[id] ||= {})[S.me] = { vote, rating, ts: Date.now() };
  if (!prev) S.history.push(id);
  refresh();
  return store.set("votes", `${S.me}__${id}`, { person: S.me, listingId: id, vote, rating, ts: Date.now() });
}
function voteCurrent(vote) {
  if (!shownId) return;
  const id = shownId, deck = $("#deck");
  deck.dataset.out = vote; deck.classList.add("leaving");
  setTimeout(() => { castVote(id, vote); window.scrollTo({ top: 0 }); delete deck.dataset.out; }, 180);
}
$$("#swipe-buttons [data-vote]").forEach((b) => b.addEventListener("click", () => voteCurrent(b.dataset.vote)));
$("#undo-btn").addEventListener("click", undo);
function undo() {
  const id = S.history.pop(); if (!id) return;
  if (S.votes[id]) delete S.votes[id][S.me];
  refresh(); store.del("votes", `${S.me}__${id}`); window.scrollTo({ top: 0 });
}
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { if (!$("#lightbox").classList.contains("hidden")) { closeLightbox(); return; } closeSheet(); $("#suggest").classList.add("hidden"); return; }
  if (!$("#lightbox").classList.contains("hidden")) { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); $(`#lightbox [data-lb="${e.key === "ArrowRight" ? 1 : -1}"]`).click(); } return; }
  if (!S.me || $("#view-swipe").classList.contains("hidden") || e.target.closest("input,textarea,select") || !$("#sheet").classList.contains("hidden")) return;
  const map = { ArrowRight: "yes", ArrowLeft: "no", ArrowUp: "love", ArrowDown: "dealbreaker" };
  if (map[e.key]) { e.preventDefault(); voteCurrent(map[e.key]); }
  else if (e.key.toLowerCase() === "z") undo();
});

// friend-liked toast
function snapshotLikes() { const s = new Set(); for (const [id, v] of Object.entries(S.votes)) for (const [p, x] of Object.entries(v)) if (x.vote === "yes" || x.vote === "love") s.add(p + "|" + id); return s; }
let firstVotes = true;
function announceNewLikes(prev) {
  if (firstVotes) { firstVotes = false; return; }
  for (const [id, v] of Object.entries(S.votes)) for (const [p, x] of Object.entries(v)) {
    if (p === S.me || !(x.vote === "yes" || x.vote === "love")) continue;
    if (!prev.has(p + "|" + id)) { const l = byId(id); if (l) toast(`${p} ${x.vote === "love" ? "loves" : "likes"} “${l.title.slice(0, 40)}”`); }
  }
}

// ---------------- DETAIL SHEET (from My Picks / Group / Map / Admin) ----------------
let sheetId = null;
function openSheet(id) {
  const l = byId(id); if (!l) return; sheetId = id;
  const mv = myVote(id);
  $("#sheet-content").innerHTML = `
    <div class="sheet-vote">
      <div class="vote-pills">${["love", "yes", "no", "dealbreaker"].map((v) => `<button class="vp ${v} ${mv?.vote === v ? "on" : ""}" data-sv="${v}">${VOTE_LABEL[v]}</button>`).join("")}</div>
      ${mv && (mv.vote === "yes" || mv.vote === "love") ? starsHTML(id, mv.rating) : ""}
    </div>
    ${listingHTML(l)}`;
  $("#sheet").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  $$("#sheet-content [data-sv]").forEach((b) => b.addEventListener("click", () => { castVote(id, b.dataset.sv); openSheet(id); }));
  bindStars($("#sheet-content"));
  wireListing($("#sheet-content"), l);
}
function closeSheet() { $("#sheet").classList.add("hidden"); document.body.style.overflow = ""; sheetId = null; $("#sheet-content").innerHTML = ""; cleanupMaps(); }
$$(".sheet .sheet-close, .sheet .sheet-backdrop").forEach((el) => el.addEventListener("click", () => { closeSheet(); $("#suggest").classList.add("hidden"); document.body.style.overflow = ""; }));
function groupVotesHTML(id) {
  const v = S.votes[id] || {};
  return PEOPLE.map((p) => { const x = v[p]; return `<span class="vi ${x ? x.vote : "none"}" title="${esc(p)}">${esc(p)}: ${x ? VOTE_LABEL[x.vote] + (x.rating ? ` ${x.rating}★` : "") : "—"}</span>`; }).join("");
}
function starsHTML(id, rating) {
  return `<div class="stars" data-stars="${esc(id)}">${[1, 2, 3, 4, 5].map((n) => `<button class="${rating >= n ? "on" : ""}" data-n="${n}" aria-label="${n} stars">★</button>`).join("")}</div>`;
}
function bindStars(root) {
  $$("[data-stars]", root).forEach((box) => $$("button", box).forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    const id = box.dataset.stars, n = +b.dataset.n, mv = myVote(id); if (!mv) return;
    const rating = mv.rating === n ? null : n;
    S.votes[id][S.me] = { ...mv, rating };
    $$("button", box).forEach((x) => x.classList.toggle("on", rating >= +x.dataset.n));
    store.set("votes", `${S.me}__${id}`, { person: S.me, listingId: id, vote: mv.vote, rating, ts: Date.now() });
  })));
}

// ---------------- MY PICKS ----------------
function rowHTML(l, extra = "") {
  return `<div class="row" data-id="${esc(l.id)}">
    ${photoUrl(l, 0) ? `<img class="thumb" src="${esc(photoUrl(l, 0))}" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'" alt="">` : `<div class="thumb"></div>`}
    <div class="rbody"><div class="rtitle">${esc(l.title)}</div>
      <div class="rsub">${money(l.perPerson)}/person/mo · 🚗 ${commuteText(l)} · ${esc(l.town)} · ${l.beds} bd</div>${extra}</div></div>`;
}
function renderPicks() {
  const mine = allListings().filter((l) => myVote(l.id));
  const liked = mine.filter((l) => ["love", "yes"].includes(myVote(l.id).vote))
    .sort((a, b) => (myVote(b.id).rating || 0) - (myVote(a.id).rating || 0) || (myVote(b.id).vote === "love") - (myVote(a.id).vote === "love"));
  const passed = mine.filter((l) => ["no", "dealbreaker"].includes(myVote(l.id).vote));
  const pills = (l) => `<div class="vote-pills">${["love", "yes", "no", "dealbreaker"].map((v) => `<button class="vp ${v} ${myVote(l.id).vote === v ? "on" : ""}" data-pv="${v}">${VOTE_LABEL[v]}</button>`).join("")}</div>`;
  $("#picks-list").innerHTML = liked.length ? liked.map((l) => rowHTML(l, starsHTML(l.id, myVote(l.id).rating) + pills(l))).join("") : `<p class="muted">Nothing liked yet – go swipe!</p>`;
  $("#passed-summary").textContent = `Places I passed on (${passed.length})`;
  $("#passed-list").innerHTML = passed.map((l) => rowHTML(l, pills(l))).join("") || `<p class="muted small">None.</p>`;
  bindRows($("#view-picks"));
  bindStars($("#view-picks"));
  $$("#view-picks [data-pv]").forEach((b) => b.addEventListener("click", () => castVote(b.closest(".row").dataset.id, b.dataset.pv)));
}
function bindRows(root) { $$(".row .thumb, .row .rtitle", root).forEach((el) => el.addEventListener("click", () => openSheet(el.closest(".row").dataset.id))); }

// suggest
$("#suggest-open").addEventListener("click", () => { $("#suggest").classList.remove("hidden"); });
$("#suggest-form").addEventListener("submit", (e) => {
  e.preventDefault(); const f = new FormData(e.target); const url = String(f.get("url") || "").trim();
  if (!/^https?:\/\//i.test(url)) { toast("Please paste a full link starting with https://"); return; }
  store.add("suggestions", { url, note: String(f.get("note") || "").slice(0, 600), by: S.me, ts: Date.now() });
  e.target.reset(); $("#suggest").classList.add("hidden"); toast("Sent! Thanks 🙌");
});

// ---------------- GROUP ----------------
function groupStats(l) {
  const v = S.votes[l.id] || {}; let score = 0, deals = 0, likes = 0, rs = [], voted = 0;
  for (const p of PEOPLE) { const x = v[p]; if (!x) continue; voted++; score += VOTE_PTS[x.vote] ?? 0; if (x.vote === "dealbreaker") deals++; if (x.vote === "yes" || x.vote === "love") { likes++; if (x.rating) { rs.push(x.rating); score += (x.rating - 3) * 0.5; } } }
  return { score: Math.round(score * 10) / 10, deals, likes, voted, avg: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null };
}
function progressHTML() {
  const n = allListings().length;
  return PEOPLE.map((p) => { const k = allListings().filter((l) => S.votes[l.id]?.[p]).length; return `<div class="prog"><b style="color:${colorOf(p)}">${esc(p)}</b>${k}/${n} swiped<div class="bar"><i style="width:${n ? (k / n) * 100 : 0}%"></i></div></div>`; }).join("");
}
function renderGroup() {
  $("#group-progress").innerHTML = progressHTML();
  let list = allListings().map((l) => ({ l, g: groupStats(l) }));
  if (S.gfilter === "match") list = list.filter(({ g }) => g.likes === PEOPLE.length);
  if (S.gfilter === "nodeal") list = list.filter(({ g }) => g.deals === 0 && g.voted > 0);
  list.sort((a, b) => b.g.score - a.g.score || (b.g.avg || 0) - (a.g.avg || 0) || a.l.perPerson - b.l.perPerson);
  const votes = (id) => `<div class="votes-inline">${PEOPLE.map((p) => { const x = S.votes[id]?.[p]; return `<span class="vi ${x ? x.vote : "none"}">${esc(p[0])}${x ? " " + VOTE_LABEL[x.vote].split(" ")[0] + (x.rating ? x.rating + "★" : "") : " ·"}</span>`; }).join("")}</div>`;
  $("#group-list").innerHTML = list.length ? list.map(({ l, g }, i) => `<div class="row" data-id="${esc(l.id)}"><div class="rank">${i + 1}</div>
      ${photoUrl(l, 0) ? `<img class="thumb" src="${esc(photoUrl(l, 0))}" referrerpolicy="no-referrer" onerror="this.style.visibility='hidden'" alt="">` : `<div class="thumb"></div>`}
      <div class="rbody"><div class="rtitle">${esc(l.title)}</div><div class="rsub">${money(l.perPerson)}/person · 🚗 ${commuteText(l)} · ${esc(l.town)}${S.status[l.id]?.status ? " · <b>" + esc(S.status[l.id].status) + "</b>" : ""}</div>${votes(l.id)}</div>
      <div class="score-pill"><b>${g.score}</b><small>${g.avg ? g.avg.toFixed(1) + "★ avg" : "pts"}</small></div></div>`).join("")
    : `<p class="muted">${S.gfilter === "match" ? "No place has a like from everyone yet." : "Nothing here yet."}</p>`;
  bindRows($("#view-group"));
}
$$("[data-gfilter]").forEach((b) => b.addEventListener("click", () => { S.gfilter = b.dataset.gfilter; $$("[data-gfilter]").forEach((x) => x.classList.toggle("active", x === b)); renderGroup(); }));

// ---------------- MAP ----------------
function tiles() { return L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }); }
function pinIcon(color) { return L.divIcon({ className: "", html: `<div class="pin" style="background:${color}"></div>`, iconSize: [18, 18], iconAnchor: [9, 9] }); }
function officeIcon() { return L.divIcon({ className: "", html: `<div class="pin-office">M</div>`, iconSize: [30, 30], iconAnchor: [15, 15] }); }
let mapLayer = null;
function renderMap() {
  if (!bigmap) { bigmap = L.map("bigmap"); tiles().addTo(bigmap); bigmap.setView([S.office.lat, S.office.lng - 0.08], 10); }
  bigmap.invalidateSize();
  if (mapLayer) mapLayer.remove();
  mapLayer = L.layerGroup().addTo(bigmap);
  L.marker([S.office.lat, S.office.lng], { icon: officeIcon(), zIndexOffset: 1000 }).addTo(mapLayer).bindTooltip("Marvell – 8 Technology Dr");
  L.circle([S.office.lat, S.office.lng], { radius: 16000, color: "#e2574c", weight: 1, fill: false, dashArray: "4 6" }).addTo(mapLayer);
  const col = { love: "#e9a321", yes: "#2f9e5f", no: "#aaaaaa", dealbreaker: "#c0392b" };
  for (const l of allListings()) {
    if (l.lat == null) continue;
    const mv = myVote(l.id);
    const m = L.marker([l.lat, l.lng], { icon: pinIcon(mv ? col[mv.vote] : "#5b8bd6") }).addTo(mapLayer);
    const div = document.createElement("div"); div.className = "pop";
    div.innerHTML = `${imgTag(photoUrl(l, 0))}<b>${esc(l.title)}</b>${money(l.perPerson)}/person · 🚗 ${commuteText(l)}<br><button class="primary small">Open details</button>`;
    div.querySelector("button").addEventListener("click", () => openSheet(l.id));
    m.bindPopup(div);
  }
}

// ---------------- ADMIN ----------------
$("#pin-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const pin = $("#pin-input").value.trim(); const real = S.settings.pin || CFG.adminPin;
  if (pin === String(real)) { S.adminOpen = true; ls.set("hs_admin_key", pinKey(real)); $("#pin-err").classList.add("hidden"); $("#pin-input").value = ""; renderAdmin(); }
  else $("#pin-err").classList.remove("hidden");
});
// Remember a browser that has entered the PIN once (stored as a scrambled key, not the PIN itself).
// If the PIN is changed later, remembered browsers have to enter the new PIN again.
function pinKey(pin) { let h = 5381; for (const c of "hs-admin:" + pin) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return h.toString(36); }
function rememberedAdmin() { return ls.get("hs_admin_key", null) === pinKey(S.settings.pin || CFG.adminPin); }
$("#forget-admin").addEventListener("click", () => { ls.set("hs_admin_key", null); S.adminOpen = false; renderAdmin(); toast("This browser will ask for the PIN again."); });
$("#pin-change").addEventListener("submit", (e) => {
  e.preventDefault(); const p = $("#new-pin").value.trim(); if (p.length < 4) { toast("Use at least 4 digits."); return; }
  store.set("settings", "admin", { pin: p }); ls.set("hs_admin_key", pinKey(p)); $("#new-pin").value = ""; toast("PIN changed. Other browsers will need the new PIN.");
});
$("#admin-sort").addEventListener("change", renderAdmin);
$("#admin-hide-gone").addEventListener("change", renderAdmin);
function adminRows(list = allListings()) {
  let rows = list.map((l) => ({ l, g: groupStats(l), st: S.status[l.id] || {} }));
  if ($("#admin-hide-gone").checked) rows = rows.filter((r) => !/Gone|Ruled/.test(r.st.status || ""));
  const k = $("#admin-sort").value;
  const sorters = {
    score: (a, b) => b.g.score - a.g.score, price: (a, b) => a.l.perPerson - b.l.perPerson,
    commute: (a, b) => (a.l.commute?.hi || 99) - (b.l.commute?.hi || 99), loc: (a, b) => (b.l.locScore || 0) - (a.l.locScore || 0),
    rating: (a, b) => (b.g.avg || 0) - (a.g.avg || 0), deal: (a, b) => a.g.deals - b.g.deals || b.g.score - a.g.score,
  };
  return rows.sort(sorters[k]);
}
function renderAdmin() {
  if (S.me !== CFG.admin) return;
  if (!S.adminOpen && rememberedAdmin()) S.adminOpen = true;
  $("#admin-lock").classList.toggle("hidden", S.adminOpen); $("#admin-body").classList.toggle("hidden", !S.adminOpen);
  if (!S.adminOpen) return;
  $("#admin-progress").innerHTML = progressHTML();
  const ans = (S.pollAnswers || []).filter((a) => a.poll === POLL.id);
  const voters = PEOPLE.filter((p) => p !== CFG.admin);
  const done = voters.filter((p) => S.pollDone?.[`${POLL.id}__${p}`]);
  $("#poll-results").innerHTML = `<b>Anonymous poll:</b> ${esc(POLL.question)}<div class="poll-res">${POLL.options.map((o) => `<span class="chip">${esc(o)}: <b>${ans.filter((a) => a.answer === o).length}</b></span>`).join("")}</div>
    <div class="muted small">Answered: ${done.length}/${voters.length}${done.length < voters.length ? " · still waiting on " + voters.filter((p) => !done.includes(p)).map(esc).join(", ") : " ✅"}</div>`;
  const archived = archivedListings();
  const view = archived.length ? S.adminView : "active";
  $("#admin-viewtabs").innerHTML = `<button class="seg-btn ${view === "active" ? "active" : ""}" data-aview="active">Active (${allListings().length})</button><button class="seg-btn ${view === "archived" ? "active" : ""}" data-aview="archived">🗄️ Archived (${archived.length})</button>`;
  $$("[data-aview]").forEach((b) => b.addEventListener("click", () => { S.adminView = b.dataset.aview; renderAdmin(); }));
  $("#archive-note").classList.toggle("hidden", view !== "archived");
  const icon = { love: "★", yes: "♥", no: "✕", dealbreaker: "⛔" };
  const head = `<tr><th>#</th><th>Place</th><th></th><th>$/person</th><th>Commute</th><th>Loc.</th>${PEOPLE.map((p) => `<th>${esc(p)}</th>`).join("")}<th>Score</th><th>Avg ★</th><th>⛔</th><th>Status</th><th>Notes</th></tr>`;
  const rows = adminRows(view === "archived" ? archived : allListings());
  const body = rows.map(({ l, g, st }, i) => `<tr data-id="${esc(l.id)}" class="${/Gone|Ruled/.test(st.status || "") ? "gone" : ""}">
    <td>${i + 1}</td><td class="t"><a data-open="${esc(l.id)}">${esc(l.title)}</a><div class="muted small">${esc(l.town)} · ${esc(l.source)} · ${l.beds} bd</div></td>
<td class="acts">${view === "archived"
      ? `<button class="ghost small" data-restore>↩ Restore</button><button class="danger small" data-purge title="Delete permanently">🗑 Delete</button>`
      : `<button class="danger small" data-remove title="${g.voted > 0 && g.score !== 0 ? "Has votes – will be moved to the archive" : "No votes / score 0 – will be deleted"}">${g.voted > 0 && g.score !== 0 ? "🗄️ Remove" : "🗑 Remove"}</button>`}</td>
    <td>${money(l.perPerson)}</td><td>${commuteText(l)}</td><td>${l.locScore ?? "—"}</td>
    ${PEOPLE.map((p) => { const x = S.votes[l.id]?.[p]; return `<td class="v" title="${x ? VOTE_LABEL[x.vote] : "not swiped"}">${x ? icon[x.vote] + (x.rating ? `<sup>${x.rating}</sup>` : "") : "·"}</td>`; }).join("")}
    <td><b>${g.score}</b></td><td>${g.avg ? g.avg.toFixed(1) : "—"}</td><td>${g.deals || ""}</td>
    <td><select data-status>${STATUS.map((s) => `<option ${s === (st.status || "") ? "selected" : ""} value="${esc(s)}">${s || "—"}</option>`).join("")}</select></td>
    <td><input data-note value="${esc(st.note || "")}" placeholder="…"></td>
    </tr>`).join("");
  $("#admin-table").innerHTML = head + (body || `<tr><td colspan="${PEOPLE.length + 11}" class="muted">Nothing here.</td></tr>`);
  $$("#admin-table [data-open]").forEach((a) => a.addEventListener("click", () => openSheet(a.dataset.open)));
  $$("#admin-table tr[data-id]").forEach((tr) => {
    const id = tr.dataset.id; const save = () => store.set("status", id, { status: $("[data-status]", tr).value, note: $("[data-note]", tr).value.slice(0, 300) });
    $("[data-status]", tr).addEventListener("change", save); $("[data-note]", tr).addEventListener("change", save);
    const l = byId(id);
    const rm = $("[data-remove]", tr); if (rm) confirmButton(rm, "Sure?", () => removeListing(l));
    const pg = $("[data-purge]", tr); if (pg) confirmButton(pg, "Delete forever?", () => deleteListing(l, true));
    const rs = $("[data-restore]", tr); if (rs) rs.addEventListener("click", () => { store.del("removed", id); toast("Restored to everyone's deck."); });
  });
  // suggestions
  $("#suggestions").innerHTML = S.suggestions.length ? S.suggestions.map((s) => `<div class="row"><div class="rbody"><div><b style="color:${colorOf(s.by)}">${esc(s.by)}</b> <span class="muted small">${new Date(s.ts || 0).toLocaleDateString()}</span></div>
      <a href="${esc(/^https?:\/\//i.test(s.url) ? s.url : "#")}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a><div class="small">${esc(s.note || "")}</div></div>
      <button class="ghost small" data-delsug="${esc(s.id)}">Done</button></div>`).join("") : `<p class="muted small">No suggestions yet.</p>`;
  $$("[data-delsug]").forEach((b) => b.addEventListener("click", () => store.del("suggestions", b.dataset.delsug)));
}
// ---------------- removing listings ----------------
// Two-tap confirm (no browser pop-ups, which would also block the daily task's browser automation).
function confirmButton(btn, askText, action) {
  const orig = btn.innerHTML; let armed = false, t = null;
  btn.addEventListener("click", () => {
    if (!armed) { armed = true; btn.innerHTML = askText; btn.classList.add("armed"); t = setTimeout(() => { armed = false; btn.innerHTML = orig; btn.classList.remove("armed"); }, 3500); return; }
    clearTimeout(t); action();
  });
}
// Places that have votes and a non-zero group score go to the archive; anything else is deleted outright.
function removeListing(l) {
  const g = groupStats(l);
  if (g.voted > 0 && g.score !== 0) { store.set("removed", l.id, { state: "archived", ts: Date.now() }); toast(`Archived “${l.title.slice(0, 40)}” (it had votes).`); }
  else deleteListing(l, false);
}
function deleteListing(l, fromArchive) {
  store.set("removed", l.id, { state: "deleted", ts: Date.now() });
  for (const p of PEOPLE) if (S.votes[l.id]?.[p]) store.del("votes", `${p}__${l.id}`);
  if (l.custom) store.del("custom", l.id);
  toast(`Deleted “${l.title.slice(0, 40)}”${fromArchive ? " permanently" : ""}.`);
}

$("#add-form").addEventListener("submit", (e) => {
  e.preventDefault(); const f = Object.fromEntries(new FormData(e.target).entries());
  if (!/^https:\/\//i.test(f.url)) { toast("Listing link must start with https://"); return; }
  const id = "cu" + Date.now().toString(36);
  store.set("custom", id, {
    title: f.title.slice(0, 120), url: f.url, town: f.town, source: f.source || "Added by Nate", monthly: +f.monthly, beds: +f.beds || 0, baths: f.baths,
    clo: +f.clo || null, chi: +f.chi || +f.clo || null, lat: f.lat ? +f.lat : null, lng: f.lng ? +f.lng : null,
    photos: (f.photos || "").split(/\s+/).filter((u) => /^https:\/\//.test(u)).slice(0, 8),
    amenities: (f.amenities || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12), blurb: (f.blurb || "").slice(0, 500), ts: Date.now(),
  });
  e.target.reset(); toast("Added to everyone's deck ✅");
});
$("#csv-btn").addEventListener("click", () => {
  const rows = [["Title", "Town", "Source", "URL", "Beds", "$/person/mo", "$/month", "Commute", "Location score", ...PEOPLE, "Group score", "Avg stars", "Dealbreakers", "Status", "Notes"]];
  for (const { l, g, st } of adminRows()) rows.push([l.title, l.town, l.source, l.url, l.beds, l.perPerson, l.monthly, commuteText(l), l.locScore ?? "", ...PEOPLE.map((p) => { const x = S.votes[l.id]?.[p]; return x ? x.vote + (x.rating ? ` ${x.rating}*` : "") : ""; }), g.score, g.avg ? g.avg.toFixed(1) : "", g.deals, st.status || "", st.note || ""]);
  const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "housing-votes.csv"; a.click();
});

// ---------------- toast ----------------
let toastT = null;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.add("hidden"), 3200); }

boot().catch((e) => { console.error(e); document.body.insertAdjacentHTML("afterbegin", `<p style="padding:20px;color:#c00">Something went wrong loading the app: ${esc(e.message)}</p>`); });
