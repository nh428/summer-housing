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
  comments: {},      // comments[listingId] = [{by,text,ts}]
  suggestions: [],
  settings: {},
  office: { lat: 42.2918, lng: -71.5729, name: "Marvell" },
  history: [],       // undo stack of listing ids
  adminOpen: false,
  gfilter: "all",
};
const allListings = () => [...S.base, ...Object.values(S.custom)];
const byId = (id) => allListings().find((l) => l.id === id);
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
  store.on("comments", (docs) => {
    S.comments = {};
    Object.values(docs || {}).sort((a, b) => (a.ts || 0) - (b.ts || 0)).forEach((c) => (S.comments[c.listingId] ||= []).push(c));
    if (!$("#sheet").classList.contains("hidden")) renderComments();
  });
  store.on("custom", (docs) => { S.custom = {}; Object.entries(docs || {}).forEach(([id, l]) => (S.custom[id] = normalizeCustom(id, l))); refresh(); });
  store.on("suggestions", (docs) => { S.suggestions = Object.entries(docs || {}).map(([id, s]) => ({ id, ...s })).sort((a, b) => (b.ts || 0) - (a.ts || 0)); refresh(["admin"]); });
  store.on("settings", (docs) => { S.settings = docs?.admin || {}; });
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
}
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

// ---------------- helpers for cards ----------------
function photoUrl(l, i) {
  let u = l.photos?.[i];
  if (!u) return null;
  if (u.includes("muscache.com") && !u.includes("im_w=")) u += "?im_w=720";
  return u;
}
function commuteText(l) { const c = l.commute || {}; return c.lo ? `${c.lo}–${c.hi} min` : "commute ?"; }
function commuteClass(l) { const c = l.commute || {}; if (!c.hi) return ""; if (c.hi <= 30) return "good"; if (c.lo <= 30) return "warn"; return "bad"; }
function priceClass(l) { return l.perPerson <= 1500 ? "good" : l.perPerson <= 1800 ? "warn" : "bad"; }
function ratingText(l) {
  if (!l.rating) return l.reviews && +l.reviews > 0 ? `${l.reviews} review${+l.reviews > 1 ? "s" : ""}` : "No reviews yet";
  return `★ ${l.rating}${l.scale === 10 ? "/10" : ""}${l.reviews ? ` (${l.reviews})` : ""}`;
}
function likersOf(id, exceptMe = true) {
  const v = S.votes[id] || {};
  return Object.entries(v).filter(([p, x]) => (!exceptMe || p !== S.me) && (x.vote === "yes" || x.vote === "love")).map(([p, x]) => ({ p, vote: x.vote }));
}
function bubblesHTML(id) {
  return likersOf(id).map(({ p, vote }) => `<div class="bubble"><span class="ini" style="background:${colorOf(p)}">${esc(p[0])}</span>${esc(p)} ${vote === "love" ? "loves it ★" : "likes it ♥"}</div>`).join("");
}
function imgTag(u, cls = "") { return u ? `<img class="${cls}" src="${esc(u)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()">` : ""; }

// ---------------- SWIPE DECK ----------------
function deckOrder() {
  // Unswiped listings; good-fit ones first (cheap, short commute, nice location), custom/new ones on top.
  // Best fits first (pre-computed "fit" score in listings.json); places added later by the admin go on top.
  const fit = (l) => (l.custom ? 1000 + (l.addedTs || 0) / 1e13 : l.fit ?? 0);
  return allListings().filter((l) => !myVote(l.id)).sort((a, b) => fit(b) - fit(a));
}
function renderDeck() {
  const deck = $("#deck"); const list = deckOrder(); const total = allListings().length;
  $("#deck-count").textContent = list.length ? `${total - list.length + 1} of ${total}` : `${total} of ${total}`;
  $("#undo-btn").disabled = !S.history.length;
  $("#deck-empty").classList.toggle("hidden", list.length > 0);
  $("#swipe-buttons").classList.toggle("hidden", list.length === 0);
  deck.classList.toggle("hidden", list.length === 0);
  const top = list[0], next = list[1];
  const cur = deck.querySelector(".card.top");
  if (cur && top && cur.dataset.id === top.id) {
    // same card on top: just refresh friend bubbles
    cur.querySelector(".bubbles").innerHTML = bubblesHTML(top.id);
    const nb = deck.querySelector(".card.behind");
    if ((nb?.dataset.id || null) !== (next?.id || null)) { nb && nb.remove(); if (next) deck.prepend(cardEl(next, true)); }
    return;
  }
  deck.innerHTML = "";
  if (next) deck.appendChild(cardEl(next, true));
  if (top) { const el = cardEl(top, false); deck.appendChild(el); attachDrag(el); }
}
function cardEl(l, behind) {
  const el = document.createElement("div");
  el.className = "card " + (behind ? "behind" : "top");
  el.dataset.id = l.id; el.dataset.pi = "0";
  const n = Math.max(1, (l.photos || []).length);
  el.innerHTML = `
    <div class="photo">
      <div class="noimg">🏡</div>
      ${imgTag(photoUrl(l, 0), "pimg")}
      <div class="pdots">${Array.from({ length: n }, (_, i) => `<i class="${i === 0 ? "on" : ""}"></i>`).join("")}</div>
      <span class="src-badge">${esc(l.source)}</span>
      <div class="bubbles">${behind ? "" : bubblesHTML(l.id)}</div>
      <div class="grad"></div>
      <div class="ptitle"><h2>${esc(l.title)}</h2><div class="sub">📍 ${esc(l.town)} · ${esc(l.type || "")}</div></div>
      <div class="stamp yes">LIKE</div><div class="stamp no">NOPE</div><div class="stamp love">LOVE</div><div class="stamp deal">DEALBREAKER</div>
    </div>
    <div class="facts">
      <div class="price-row"><span class="price-big">${money(l.perPerson)}<small> /person/mo</small></span><span class="muted small">${money(l.monthly)}/mo total</span></div>
      <div class="chips">
        <span class="chip ${commuteClass(l)}">🚗 ${commuteText(l)}</span>
        <span class="chip">🛏 ${l.beds} bd${l.baths ? " · " + esc(l.baths) + " ba" : ""}</span>
        ${l.locScore != null ? `<span class="chip ${l.locScore >= 7.5 ? "good" : l.locScore >= 5.5 ? "" : "warn"}">📍 Location ${l.locScore}/10</span>` : ""}
        <span class="chip">${esc(ratingText(l))}</span>
        ${l.beds === 3 ? `<span class="chip warn">2 share a room</span>` : ""}
        ${l.alt ? `<span class="chip good">Cheaper on ${esc(l.alt.label.split(" ")[0])}</span>` : ""}
      </div>
    </div>`;
  // photo tapping
  const photo = el.querySelector(".photo");
  photo.addEventListener("click", (e) => {
    if (el.dataset.dragged === "1") return;
    const r = photo.getBoundingClientRect();
    const dir = e.clientX - r.left > r.width / 2 ? 1 : -1;
    stepPhoto(el, l, dir);
  });
  el.querySelector(".facts").addEventListener("click", () => { if (el.dataset.dragged !== "1") openSheet(l.id); });
  return el;
}
function stepPhoto(el, l, dir) {
  const n = (l.photos || []).length; if (n < 2) return;
  const i = (+el.dataset.pi + dir + n) % n; el.dataset.pi = i;
  const photo = el.querySelector(".photo"); let img = photo.querySelector(".pimg");
  if (!img) { photo.querySelector(".noimg").insertAdjacentHTML("afterend", imgTag(photoUrl(l, i), "pimg")); }
  else { img.src = photoUrl(l, i); }
  $$(".pdots i", el).forEach((d, k) => d.classList.toggle("on", k === i));
}
function attachDrag(el) {
  let sx = 0, sy = 0, dx = 0, dy = 0, down = false, moved = false, pid = null;
  const stamps = { yes: el.querySelector(".stamp.yes"), no: el.querySelector(".stamp.no"), love: el.querySelector(".stamp.love") };
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    down = true; moved = false; pid = e.pointerId; sx = e.clientX; sy = e.clientY; dx = dy = 0; el.dataset.dragged = "0";
  });
  el.addEventListener("pointermove", (e) => {
    if (!down) return;
    dx = e.clientX - sx; dy = e.clientY - sy;
    if (!moved && Math.abs(dx) + Math.abs(dy) > 8) { moved = true; el.dataset.dragged = "1"; el.classList.add("dragging"); try { el.setPointerCapture(pid); } catch {} }
    if (!moved) return;
    el.style.transform = `translate(${dx}px,${dy}px) rotate(${dx / 18}deg)`;
    const up = -dy > 60 && Math.abs(dy) > Math.abs(dx);
    stamps.yes.style.opacity = !up && dx > 0 ? Math.min(1, dx / 110) : 0;
    stamps.no.style.opacity = !up && dx < 0 ? Math.min(1, -dx / 110) : 0;
    stamps.love.style.opacity = up ? Math.min(1, -dy / 130) : 0;
  });
  const end = () => {
    if (!down) return; down = false; el.classList.remove("dragging");
    if (!moved) return;
    let v = null;
    if (-dy > 120 && Math.abs(dy) > Math.abs(dx)) v = "love";
    else if (dx > 110) v = "yes";
    else if (dx < -110) v = "no";
    if (v) flyOut(el, v);
    else { el.style.transform = ""; Object.values(stamps).forEach((s) => (s.style.opacity = 0)); }
  };
  el.addEventListener("pointerup", end); el.addEventListener("pointercancel", end);
}
function flyOut(el, vote) {
  const s = el.querySelector(".stamp." + (vote === "dealbreaker" ? "deal" : vote)); if (s) s.style.opacity = 1;
  const tx = vote === "yes" ? 700 : vote === "no" ? -700 : 0, ty = vote === "love" ? -900 : vote === "dealbreaker" ? 900 : 40;
  el.style.transition = "transform .35s ease-in"; el.style.transform = `translate(${tx}px,${ty}px) rotate(${tx / 25}deg)`;
  const id = el.dataset.id;
  setTimeout(() => castVote(id, vote), 220);
}
function castVote(id, vote, keepRating = true) {
  const prev = myVote(id);
  const rating = keepRating && prev && (vote === "yes" || vote === "love") ? prev.rating ?? null : null;
  // optimistic local update so the UI feels instant
  (S.votes[id] ||= {})[S.me] = { vote, rating, ts: Date.now() };
  if (!prev) S.history.push(id);
  refresh();
  return store.set("votes", `${S.me}__${id}`, { person: S.me, listingId: id, vote, rating, ts: Date.now() });
}
function swipeTop(vote) { const el = $("#deck .card.top"); if (el) flyOut(el, vote); }
$$("#swipe-buttons [data-vote]").forEach((b) => b.addEventListener("click", () => swipeTop(b.dataset.vote)));
$("#info-btn").addEventListener("click", () => { const el = $("#deck .card.top"); if (el) openSheet(el.dataset.id); });
$("#undo-btn").addEventListener("click", undo);
function undo() {
  const id = S.history.pop(); if (!id) return;
  if (S.votes[id]) delete S.votes[id][S.me];
  refresh(); store.del("votes", `${S.me}__${id}`);
}
document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeSheet(); $("#suggest").classList.add("hidden"); } });
document.addEventListener("keydown", (e) => {
  if (!S.me || $("#view-swipe").classList.contains("hidden") || e.target.closest("input,textarea,select")) return;
  if (!$("#sheet").classList.contains("hidden")) { if (e.key === "Escape") closeSheet(); return; }
  const map = { ArrowRight: "yes", ArrowLeft: "no", ArrowUp: "love", ArrowDown: "dealbreaker" };
  if (map[e.key]) { e.preventDefault(); swipeTop(map[e.key]); }
  else if (e.key === " ") { e.preventDefault(); $("#info-btn").click(); }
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

// ---------------- DETAIL SHEET ----------------
let sheetId = null, minimap = null;
function openSheet(id) {
  const l = byId(id); if (!l) return; sheetId = id;
  const mv = myVote(id);
  const stay = l.total ? money(l.total) : "—";
  const c = l.commute || {};
  $("#sheet-content").innerHTML = `
    <div class="gallery">${(l.photos || []).length ? l.photos.map((_, i) => imgTag(photoUrl(l, i))).join("") : `<div class="noimg">🏡</div>`}</div>
    <div class="sheet-body">
      <div class="muted small">${esc(l.source)} · ${esc(l.town)} · ${esc(l.type || "")}</div>
      <h2>${esc(l.title)}</h2>
      ${l.blurb ? `<p>${esc(l.blurb)}</p>` : ""}
      <div class="chips">${(l.flags || []).map((f) => `<span class="chip ${/Mixed|Below|after/.test(f) ? "bad" : /share/.test(f) ? "warn" : /own room/.test(f) ? "good" : ""}">${esc(f)}</span>`).join("")}</div>

      <div class="sec"><h3>💵 Cost</h3>
        <div class="kv">
          <div><b>${money(l.perPerson)}</b><span>per person / month</span></div>
          <div><b>${money(l.monthly)}</b><span>whole place / month</span></div>
          <div><b>≈ ${stay}</b><span>whole stay (83 nights)</span></div>
          <div><b>≈ ${l.total ? money(l.total / PEOPLE.length) : "—"}</b><span>each, for the whole summer</span></div>
        </div>
        <p class="note">${esc(l.priceNote || "")}${l.minStay ? ` · Minimum stay: ${esc(l.minStay)}` : ""}${l.avail ? ` · Available: ${esc(l.avail)}` : ""}</p>
        ${l.alt ? `<p class="note">💡 Also on <a href="${esc(safeUrl(l.alt.url))}" target="_blank" rel="noopener">${esc(l.alt.label)}</a>: ${money(l.alt.total)} total ≈ ${money(l.alt.monthly)}/mo (${money(l.alt.monthly / PEOPLE.length)}/person).</p>` : ""}
      </div>

      <div class="sec"><h3>🚗 Commute to Marvell</h3>
        <div class="kv">
          <div><b>${c.lo ? `${c.lo}–${c.hi} min` : "?"}</b><span>typical drive, Mon 8:15 am</span></div>
          <div><b>${c.miles ? c.miles + " mi" : "—"}</b><span>route distance</span></div>
        </div>
        <p class="note">From Google Maps' "typical traffic" estimate for a Monday-morning departure. Addresses are approximate until booking.</p>
      </div>

      <div class="sec"><h3>📍 Location ${l.locScore != null ? `<span class="locscore chip ${l.locScore >= 7.5 ? "good" : ""}">${l.locScore}/10</span>` : ""}</h3>
        <ul class="hl">${(l.locHighlights || []).map((h) => `<li>${esc(h)}</li>`).join("") || "<li class='muted'>No location info.</li>"}</ul>
        <p class="note">Straight-line distances from the listing's approximate pin; walking/drive times are rough estimates. Score favors walking distance to a downtown.</p>
        ${l.lat != null ? `<div id="minimap" class="minimap"></div>` : ""}
      </div>

      <div class="sec"><h3>✨ Amenities</h3>
        <div class="chips">${(l.amenities || []).map((a) => `<span class="chip">${esc(a)}</span>`).join("") || "<span class='muted'>Not listed</span>"}</div>
        <p class="note">Furnished. ${l.source === "Furnished Finder" ? "Ask the landlord whether utilities and Wi-Fi are included." : "Check the listing for the full amenity list."}</p>
      </div>

      <div class="sec"><h3>⭐ Reviews</h3>
        <p>${esc(ratingText(l))}${l.rating && l.scale === 5 ? " out of 5" : ""}${l.cancel ? `<br><span class="note">${esc(l.cancel)}</span>` : ""}</p>
      </div>

      <div class="sec links">
        <a class="primary" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">Open on ${esc(l.source)} ↗</a>
        ${l.lat != null ? `<a class="ghost" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/${l.lat},${l.lng}/42.2918164,-71.5728509">Directions ↗</a>` : ""}
      </div>

      <div class="sec"><h3>Your vote</h3>
        <div class="vote-pills">${["love", "yes", "no", "dealbreaker"].map((v) => `<button class="vp ${v} ${mv?.vote === v ? "on" : ""}" data-sv="${v}">${VOTE_LABEL[v]}</button>`).join("")}</div>
        ${mv && (mv.vote === "yes" || mv.vote === "love") ? starsHTML(id, mv.rating) : ""}
        <div class="sheet-votes">${groupVotesHTML(id)}</div>
      </div>

      <div class="sec"><h3>💬 Comments</h3>
        <div id="cmts" class="comments"></div>
        <form id="cmt-form" class="cmt-form"><input maxlength="400" placeholder="Add a note for the group…"><button class="primary">Post</button></form>
      </div>
    </div>`;
  $("#sheet").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  $$("#sheet-content [data-sv]").forEach((b) => b.addEventListener("click", () => { const isNew = !myVote(id); castVote(id, b.dataset.sv); if (isNew) closeSheet(); else openSheet(id); }));
  bindStars($("#sheet-content"));
  $("#cmt-form").addEventListener("submit", (e) => {
    e.preventDefault(); const inp = e.target.querySelector("input"); const text = inp.value.trim(); if (!text) return;
    store.add("comments", { listingId: id, by: S.me, text, ts: Date.now() }); inp.value = "";
  });
  renderComments();
  if (l.lat != null) setTimeout(() => {
    if (minimap) { minimap.remove(); minimap = null; }
    minimap = L.map("minimap", { scrollWheelZoom: false, attributionControl: true });
    tiles().addTo(minimap);
    const a = [l.lat, l.lng], b = [S.office.lat, S.office.lng];
    L.marker(a, { icon: pinIcon("#2f7a57") }).addTo(minimap).bindTooltip("This place (approx.)");
    L.marker(b, { icon: officeIcon() }).addTo(minimap).bindTooltip("Marvell");
    L.polyline([a, b], { color: "#1f4d3a", weight: 2, dashArray: "6 6" }).addTo(minimap);
    minimap.fitBounds([a, b], { padding: [30, 30] });
  }, 60);
}
function renderComments() {
  const box = $("#cmts"); if (!box || !sheetId) return;
  const list = S.comments[sheetId] || [];
  box.innerHTML = "";
  if (!list.length) { box.innerHTML = `<p class="muted small">No comments yet.</p>`; return; }
  list.forEach((c) => { const d = document.createElement("div"); d.className = "cmt"; const b = document.createElement("b"); b.textContent = c.by; b.style.color = colorOf(c.by); const t = document.createElement("span"); t.textContent = c.text; d.append(b, t); box.append(d); });
}
function closeSheet() { $("#sheet").classList.add("hidden"); document.body.style.overflow = ""; sheetId = null; if (minimap) { minimap.remove(); minimap = null; } }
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
      <div class="rsub">${money(l.perPerson)}/person · 🚗 ${commuteText(l)} · ${esc(l.town)} · ${l.beds} bd</div>${extra}</div></div>`;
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
  if (pin === String(real)) { S.adminOpen = true; $("#pin-err").classList.add("hidden"); $("#pin-input").value = ""; renderAdmin(); }
  else $("#pin-err").classList.remove("hidden");
});
$("#pin-change").addEventListener("submit", (e) => {
  e.preventDefault(); const p = $("#new-pin").value.trim(); if (p.length < 4) { toast("Use at least 4 digits."); return; }
  store.set("settings", "admin", { pin: p }); $("#new-pin").value = ""; toast("PIN changed.");
});
$("#admin-sort").addEventListener("change", renderAdmin);
$("#admin-hide-gone").addEventListener("change", renderAdmin);
function adminRows() {
  let rows = allListings().map((l) => ({ l, g: groupStats(l), st: S.status[l.id] || {} }));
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
  $("#admin-lock").classList.toggle("hidden", S.adminOpen); $("#admin-body").classList.toggle("hidden", !S.adminOpen);
  if (!S.adminOpen) return;
  $("#admin-progress").innerHTML = progressHTML();
  const icon = { love: "★", yes: "♥", no: "✕", dealbreaker: "⛔" };
  const head = `<tr><th>#</th><th>Place</th><th>$/person</th><th>Commute</th><th>Loc.</th>${PEOPLE.map((p) => `<th>${esc(p)}</th>`).join("")}<th>Score</th><th>Avg ★</th><th>⛔</th><th>Status</th><th>Notes</th></tr>`;
  const body = adminRows().map(({ l, g, st }, i) => `<tr data-id="${esc(l.id)}" class="${/Gone|Ruled/.test(st.status || "") ? "gone" : ""}">
    <td>${i + 1}</td><td class="t"><a data-open="${esc(l.id)}">${esc(l.title)}</a><div class="muted small">${esc(l.town)} · ${esc(l.source)} · ${l.beds} bd</div></td>
    <td>${money(l.perPerson)}</td><td>${commuteText(l)}</td><td>${l.locScore ?? "—"}</td>
    ${PEOPLE.map((p) => { const x = S.votes[l.id]?.[p]; return `<td class="v" title="${x ? VOTE_LABEL[x.vote] : "not swiped"}">${x ? icon[x.vote] + (x.rating ? `<sup>${x.rating}</sup>` : "") : "·"}</td>`; }).join("")}
    <td><b>${g.score}</b></td><td>${g.avg ? g.avg.toFixed(1) : "—"}</td><td>${g.deals || ""}</td>
    <td><select data-status>${STATUS.map((s) => `<option ${s === (st.status || "") ? "selected" : ""} value="${esc(s)}">${s || "—"}</option>`).join("")}</select></td>
    <td><input data-note value="${esc(st.note || "")}" placeholder="…"></td></tr>`).join("");
  $("#admin-table").innerHTML = head + body;
  $$("#admin-table [data-open]").forEach((a) => a.addEventListener("click", () => openSheet(a.dataset.open)));
  $$("#admin-table tr[data-id]").forEach((tr) => {
    const id = tr.dataset.id; const save = () => store.set("status", id, { status: $("[data-status]", tr).value, note: $("[data-note]", tr).value.slice(0, 300) });
    $("[data-status]", tr).addEventListener("change", save); $("[data-note]", tr).addEventListener("change", save);
  });
  // suggestions
  $("#suggestions").innerHTML = S.suggestions.length ? S.suggestions.map((s) => `<div class="row"><div class="rbody"><div><b style="color:${colorOf(s.by)}">${esc(s.by)}</b> <span class="muted small">${new Date(s.ts || 0).toLocaleDateString()}</span></div>
      <a href="${esc(/^https?:\/\//i.test(s.url) ? s.url : "#")}" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a><div class="small">${esc(s.note || "")}</div></div>
      <button class="ghost small" data-delsug="${esc(s.id)}">Done</button></div>`).join("") : `<p class="muted small">No suggestions yet.</p>`;
  $$("[data-delsug]").forEach((b) => b.addEventListener("click", () => store.del("suggestions", b.dataset.delsug)));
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
