"use strict";

// =============================================================================
// 6strangers SPA Client (Zero external JS dependencies)
// Routes: /, /play, /donate, /chat (?game=<kind>&demo=1)
// =============================================================================

const MAX_MESSAGES = 400;
const SKIP_CONFIRM_MS = 3000;
const RPS_EMOJIS = {
  rock: "✊",
  paper: "✋",
  scissors: "✌",
};

const state = {
  config: {
    appName: "6strangers",
    maxPlayers: 6,
    sponsor: false,
    autoBotBackfill: true,
    donateUrl: "",
    contactEmail: "",
    simulateOnlineCount: false,
  },
  sponsors: [],
  route: "/",
  preferredGame: null,
  demoMode: false,
  myCountry: null, // real ISO-3166 alpha-2 code detected once per session (never shuffled!)
  countryLookupPromise: null,

  ws: null,
  reconnectAttempts: 0,
  reconnectTimer: null,
  status: "idle", // idle | connecting | waiting | matched | ended | error
  roomId: null,
  youId: null,
  members: [],
  game: null,

  skipArmedUntil: 0,
  skipTimer: null,
  typingPeers: new Map(), // id -> handle
  typingSentAt: 0,
  typingStopTimer: null,
  replyTo: null, // { id, handle, text }
  simTicker: null,
  liveOnlineCount: 0,
  toastTimer: null,
};

// DOM references
const screens = {
  "/": document.getElementById("screen-landing"),
  "/play": document.getElementById("screen-play"),
  "/donate": document.getElementById("screen-donate"),
  "/chat": document.getElementById("screen-chat"),
};

const el = {
  landingOnlineText: document.getElementById("landing-online-text"),
  sponsorsSection: document.getElementById("sponsors"),
  sponsorsGrid: document.getElementById("sponsors-grid"),
  playPromoSlot: document.getElementById("play-promo-slot"),
  chatPromoBanner: document.getElementById("chat-promo-banner"),
  matchPromo: document.getElementById("match-promo"),
  donateCta: document.getElementById("donate-cta"),
  donateNote: document.getElementById("donate-note"),
  onlineCount: document.getElementById("online-count"),
  gameButton: document.getElementById("game-button"),
  gameMenu: document.getElementById("game-menu"),
  peerBanner: document.getElementById("peer-banner"),
  gameBar: document.getElementById("game-bar"),
  messages: document.getElementById("messages"),
  chatHint: document.getElementById("chat-hint"),
  chatHintText: document.getElementById("chat-hint-text"),
  demoFallbackBtn: document.getElementById("demo-fallback-btn"),
  retryButton: document.getElementById("retry-button"),
  typing: document.getElementById("typing"),
  composer: document.getElementById("composer"),
  nextButton: document.getElementById("next-button"),
  nextLabel: document.getElementById("next-label"),
  replyPreview: document.getElementById("reply-preview"),
  replyPreviewAuthor: document.getElementById("reply-preview-author"),
  replyPreviewText: document.getElementById("reply-preview-text"),
  replyCancelBtn: document.getElementById("reply-cancel-btn"),
  messageInput: document.getElementById("message-input"),
  sendButton: document.getElementById("send-button"),
  toast: document.getElementById("toast"),
  sponsorModal: document.getElementById("sponsor-modal"),
  sponsorForm: document.getElementById("sponsor-form"),
  sponsorFeedback: document.getElementById("sponsor-form-feedback"),
  reportModal: document.getElementById("report-modal"),
  reportForm: document.getElementById("report-form"),
  reportTargetSelect: document.getElementById("report-target-select"),
  reportFeedback: document.getElementById("report-form-feedback"),
};

// =============================================================================
// Utilities
// =============================================================================

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(text) {
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 3200);
}

function makeFlagBadge(code, accentHex = "#5b4bff", large = false) {
  const clean = String(code || "").toLowerCase();
  if (/^[a-z]{2}$/.test(clean) && clean !== "gl" && clean !== "xx") {
    const img = document.createElement("img");
    img.src = `https://flagcdn.com/w40/${clean}.png`;
    img.alt = clean.toUpperCase();
    img.className = large ? "flag-img flag-img--lg" : "flag-img";
    img.loading = "lazy";
    img.addEventListener("error", () => {
      const fb = document.createElement("span");
      fb.className = large ? "flag-badge flag-badge--lg" : "flag-badge";
      fb.style.backgroundColor = accentHex || "#5b4bff";
      fb.textContent = clean.toUpperCase();
      fb.setAttribute("aria-hidden", "true");
      img.replaceWith(fb);
    });
    return img;
  }
  const span = document.createElement("span");
  span.className = large ? "flag-badge flag-badge--lg" : "flag-badge";
  span.style.backgroundColor = accentHex || "#5b4bff";
  span.textContent = clean === "gl" ? "🌐" : (code || "??").slice(0, 2).toUpperCase();
  span.setAttribute("aria-hidden", "true");
  return span;
}

async function detectMyCountry() {
  if (state.myCountry) return state.myCountry;
  if (state.countryLookupPromise) return state.countryLookupPromise;

  state.countryLookupPromise = (async () => {
    const fetchWithTimeout = async (url) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2200);
      try {
        const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    };

    const a = await fetchWithTimeout("https://api.country.is/");
    if (a && typeof a.country === "string" && /^[A-Za-z]{2}$/.test(a.country)) {
      state.myCountry = a.country.toLowerCase();
      return state.myCountry;
    }

    const b = await fetchWithTimeout("https://get.geojs.io/v1/ip/country.json");
    if (b && typeof b.country === "string" && /^[A-Za-z]{2}$/.test(b.country)) {
      state.myCountry = b.country.toLowerCase();
      return state.myCountry;
    }

    return null;
  })();

  return state.countryLookupPromise;
}

function getMemberById(id) {
  return state.members.find((m) => m.id === id) || null;
}

function setOnlineDisplay(n) {
  state.liveOnlineCount = n;
  const label = state.config.simulateOnlineCount
    ? `${n.toLocaleString()}+ online`
    : `${n} online`;
  el.onlineCount.textContent = label;
  el.landingOnlineText.textContent = state.config.simulateOnlineCount
    ? `${n.toLocaleString()}+ live`
    : `${n} online`;
}

// =============================================================================
// Config & Sponsors Hydration (API -> static JSON fallback)
// =============================================================================

function getApiBase() {
  if (state.config.wsUrl) {
    return state.config.wsUrl.replace(/^ws/, "http").replace(/\/+$/, "");
  }
  return "";
}

async function fetchJsonSafe(url) {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const ct = res.headers.get("content-type") || "";
    if (!ct.includes("json")) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function loadBootstrapData() {
  // Load static config first so Vercel knows the Render backend URL with zero 404s
  const staticCfg = (await fetchJsonSafe("/config.json")) || (await fetchJsonSafe("/api/config"));
  if (staticCfg) state.config = { ...state.config, ...staticCfg };

  const apiBase = getApiBase();
  if (isSponsorEnabled()) {
    const adsData = await fetchJsonSafe(`${apiBase}/api/ads`);
    state.sponsors = adsData && Array.isArray(adsData.slots) ? adsData.slots : [];
  } else {
    state.sponsors = [];
  }

  const stats = await fetchJsonSafe(`${apiBase}/api/stats`);
  if (stats && stats.live && typeof stats.live.online === "number") {
    setOnlineDisplay(stats.live.online);
  } else if (!state.config.simulateOnlineCount) {
    el.onlineCount.textContent = "Demo ready";
    el.landingOnlineText.textContent = "Demo ready";
  }

  if (state.config.donateUrl) {
    el.donateNote.textContent = state.config.donateUrl.replace(/^https?:\/\//, "");
  }

  renderSponsors();
  if (state.config.simulateOnlineCount) {
    startSimulatedTicker();
  }
  // Warm up real country detection in the background (non-blocking)
  detectMyCountry();
}

function startSimulatedTicker() {
  if (state.simTicker) return;
  const tick = () => {
    const val = 20001 + Math.floor(Math.random() * 58000);
    setOnlineDisplay(val);
    state.simTicker = setTimeout(tick, 3500 + Math.floor(Math.random() * 3000));
  };
  tick();
}

function isSponsorEnabled() {
  return Boolean(state.config.sponsor);
}

function applySponsorVisibility() {
  const enabled = isSponsorEnabled();
  if (el.sponsorsSection) el.sponsorsSection.hidden = !enabled;
  if (el.playPromoSlot) el.playPromoSlot.hidden = !enabled;
  if (el.chatPromoBanner) el.chatPromoBanner.hidden = !enabled;
  if (!enabled && el.matchPromo) el.matchPromo.hidden = true;
}

function renderSponsors() {
  applySponsorVisibility();
  if (!isSponsorEnabled()) {
    el.sponsorsGrid.innerHTML = "";
    el.playPromoSlot.innerHTML = "";
    el.matchPromo.innerHTML = "";
    return;
  }
  const featured =
    state.sponsors.find((s) => s.slotKey === "featured") || {
      brandName: "6strangers Spotlight",
      headline: "Put your brand in front of live 6-person rooms.",
      description:
        "Direct weekly placement with zero ad networks and zero trackers. Reach groups hanging out, chatting, and playing mini-games in real time.",
      ctaLabel: "Book a slot →",
      socialLabel: "View pricing",
      iconLabel: "6S",
    };

  const openSlots = state.sponsors.filter((s) => s.slotKey !== "featured");
  const fallbackOpen = [
    { tierName: "Saturn", sizeClass: "full", priceUsdWeek: 150 },
    { tierName: "Mars", sizeClass: "half", priceUsdWeek: 100 },
    { tierName: "Venus", sizeClass: "half", priceUsdWeek: 100 },
  ];
  const slotsToDraw = openSlots.length > 0 ? openSlots : fallbackOpen;

  el.sponsorsGrid.innerHTML = "";

  // Featured card
  const featCard = document.createElement("div");
  featCard.className = "sponsor-featured";
  featCard.innerHTML = `
    <span class="sponsor-ad-pill">Ad</span>
    <img src="/logo.svg?v=e2" alt="" width="68" height="68" class="sponsor-icon-img">
    <div>
      <div class="sponsor-featured__badge-row">
        <span class="sponsor-tag">Sponsored</span>
      </div>
      <h3 class="sponsor-featured__title">${escapeHtml(featured.brandName || "6strangers Spotlight")}</h3>
      <p class="sponsor-featured__desc">${escapeHtml(featured.description || "")}</p>
      <div class="sponsor-featured__actions">
        <button type="button" class="btn btn--primary btn--sm" data-open-sponsor="Featured">${escapeHtml(featured.ctaLabel || "Book a slot →")}</button>
        <a href="#sponsors" class="btn btn--secondary btn--sm">${escapeHtml(featured.socialLabel || "See tiers")}</a>
      </div>
    </div>
  `;
  el.sponsorsGrid.appendChild(featCard);

  // Dashed weekly slots
  for (const slot of slotsToDraw) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = slot.sizeClass === "full" ? "sponsor-slot sponsor-slot--full" : "sponsor-slot";
    btn.dataset.openSponsor = slot.tierName;
    btn.innerHTML = `
      <p class="sponsor-slot__title">${escapeHtml(slot.headline || "Your ad here")}</p>
      <p class="sponsor-slot__meta">${escapeHtml(slot.tierName)} · $${Number(slot.priceUsdWeek)} / week</p>
    `;
    el.sponsorsGrid.appendChild(btn);
  }

  // Inline /play sponsor strip
  el.playPromoSlot.innerHTML = `
    <div class="inline-promo">
      <img src="/logo.svg?v=e2" alt="" width="44" height="44" class="inline-promo__logo">
      <div class="inline-promo__body">
        <p class="inline-promo__title">${escapeHtml(featured.brandName || "6strangers Spotlight")} <span class="sponsor-tag">Sponsored</span></p>
        <p class="inline-promo__desc">Zero-tracker direct sponsorship right above the game picker.</p>
      </div>
      <button type="button" class="pill pill--yellow pill--sm" data-open-sponsor="Featured">Book</button>
    </div>
  `;

  // Match-waiting promo card
  el.matchPromo.innerHTML = `
    <p class="match-promo__title">${escapeHtml(featured.brandName || "6strangers Spotlight")} · <span class="sponsor-tag">Sponsored</span></p>
    <p class="match-promo__desc">Direct weekly placement shown only while matching between rooms.</p>
    <button type="button" class="pill pill--yellow pill--sm" data-open-sponsor="Featured">Book this slot</button>
  `;
}

// =============================================================================
// SPA Router
// =============================================================================

const TITLES = {
  "/": "6strangers — live 6-person anonymous group chat",
  "/play": "Games — 6strangers",
  "/donate": "Support — 6strangers",
  "/chat": "Chat — 6strangers",
};

function normalizeRoute(pathname) {
  const clean = pathname.replace(/\.html$/, "").replace(/\/+$/, "") || "/";
  return Object.prototype.hasOwnProperty.call(screens, clean) ? clean : "/";
}

function navigate(href, { replace = false } = {}) {
  const url = new URL(href, window.location.origin);
  const targetRoute = normalizeRoute(url.pathname);
  const fullPath = targetRoute + url.search + url.hash;

  if (replace) {
    history.replaceState(null, "", fullPath);
  } else if (window.location.pathname + window.location.search !== fullPath) {
    history.pushState(null, "", fullPath);
  }

  applyRoute(url);
}

function applyRoute(url) {
  const route = normalizeRoute(url.pathname);
  const prevRoute = state.route;
  state.route = route;

  for (const [key, node] of Object.entries(screens)) {
    node.hidden = key !== route;
  }

  document.title = TITLES[route] || TITLES["/"];

  if (route === "/chat") {
    const gameParam = url.searchParams.get("game");
    const demoParam = url.searchParams.get("demo") === "1";
    state.preferredGame = ["ttt", "rps", "race", "charades"].includes(gameParam) ? gameParam : null;
    state.demoMode = demoParam;

    if (prevRoute !== "/chat" || !state.ws || state.ws.readyState === WebSocket.CLOSED) {
      connectChat();
    } else if (state.preferredGame && state.status === "matched" && !state.game) {
      sendWs({ t: "game", a: "start", game: state.preferredGame });
      state.preferredGame = null;
    }
    el.messageInput.focus();
  } else if (prevRoute === "/chat") {
    disconnectChat();
  }

  if (url.hash) {
    const target = document.getElementById(url.hash.slice(1));
    if (target) target.scrollIntoView({ behavior: "smooth" });
  } else {
    window.scrollTo(0, 0);
  }
}

// =============================================================================
// WebSocket Chat Client
// =============================================================================

function isLocalHost() {
  return ["localhost", "127.0.0.1"].includes(window.location.hostname);
}

function hasLiveBackend() {
  return Boolean(state.config.wsUrl) || isLocalHost();
}

function getWsUrl() {
  if (state.config.wsUrl) {
    return state.config.wsUrl.replace(/^http/, "ws").replace(/\/+$/, "") + "/ws";
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

// Lightweight in-browser 3-person demo engine (used only when static-hosted without wsUrl yet)
const localDemo = {
  active: false,
  timers: [],
  room: null,
  clearTimers() {
    this.timers.forEach((t) => clearTimeout(t));
    this.timers = [];
  },
  later(ms, fn) {
    const id = setTimeout(() => {
      this.timers = this.timers.filter((x) => x !== id);
      if (this.active) fn();
    }, ms);
    this.timers.push(id);
  },
  stop() {
    this.active = false;
    this.clearTimers();
    this.room = null;
  },
  pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  },
  start(preferredGame = null) {
    this.stop();
    this.active = true;
    const pool = [
      { code: "jp", name: "Japan", accentHex: "#d44242" },
      { code: "br", name: "Brazil", accentHex: "#2e9e5b" },
      { code: "is", name: "Iceland", accentHex: "#3369b8" },
      { code: "in", name: "India", accentHex: "#ea8c2e" },
      { code: "sn", name: "Senegal", accentHex: "#2f9458" },
      { code: "lb", name: "Lebanon", accentHex: "#d64545" },
      { code: "ca", name: "Canada", accentHex: "#d94141" },
      { code: "no", name: "Norway", accentHex: "#c93f3f" },
    ].sort(() => Math.random() - 0.5);
    const myCode = state.myCountry;
    const you = myCode
      ? { id: "local_you", code: myCode, name: myCode.toUpperCase(), accentHex: "#5b4bff", handle: myCode.toUpperCase(), isBot: false }
      : { id: "local_you", code: "gl", name: "Visitor", accentHex: "#5b4bff", handle: "Visitor", isBot: false };
    const botPool = pool.filter((c) => c.code !== myCode);
    const b1 = { id: "local_b1", ...botPool[0], handle: botPool[0].name, isBot: true };
    const b2 = { id: "local_b2", ...botPool[1], handle: botPool[1].name, isBot: true };
    const b3 = { id: "local_b3", ...botPool[2], handle: botPool[2].name, isBot: true };
    const b4 = { id: "local_b4", ...botPool[3], handle: botPool[3].name, isBot: true };
    const b5 = { id: "local_b5", ...botPool[4], handle: botPool[4].name, isBot: true };
    this.room = { id: "demo_local", members: [you, b1, b2, b3, b4, b5], game: null };

    handleServerMessage({ t: "room", id: this.room.id, demo: true, you: you.id, members: this.room.members });
    this.botSay(b1, `hey! hello from ${b1.name}`, 650, 1450);
    this.botSay(b2, `yo! full 6-person room ready (${b2.name} here)`, 1750, 2900);
    this.botSay(b3, `hit Games up top if anyone wants Typing Race!`, 3100, 4300);
    if (preferredGame) {
      this.later(900, () => this.startGame(preferredGame));
    }
  },
  botSay(bot, text, t1 = 600, t2 = 1600) {
    this.later(t1, () => handleServerMessage({ t: "typing", from: bot.id, handle: bot.handle }));
    this.later(t2, () => {
      handleServerMessage({ t: "stop", from: bot.id });
      handleServerMessage({ t: "msg", id: `m_${Math.random().toString(36).slice(2, 10)}`, m: text, from: bot.id, code: bot.code, name: bot.name, accentHex: bot.accentHex, handle: bot.handle });
      if (this.room && this.room.game && this.room.game.type === "race" && this.room.game.status === "active") {
        this.checkRace(bot, text);
      }
    });
  },
  emitGame() {
    if (!this.room || !this.room.game) return;
    const g = this.room.game;
    const copy = JSON.parse(JSON.stringify(g));
    if (copy.type === "charades" && !copy.isDrawer && !copy.revealed && copy.status !== "finished") {
      copy.word = null;
    }
    handleServerMessage({ t: "game", a: "state", state: copy });
  },
  startGame(kind) {
    if (!this.room) return;
    const [you, b1, b2] = this.room.members;
    if (kind === "ttt") {
      this.room.game = {
        type: "ttt", status: "active", players: [you, b1],
        board: Array(9).fill(null), turn: you.id, winner: null, winLine: [], note: "Your turn.",
      };
      this.emitGame();
    } else if (kind === "rps") {
      this.room.game = {
        type: "rps", status: "active", phase: "pick", round: 1, firstTo: 2,
        players: [{ ...you, score: 0, picked: false, choice: null }, { ...b1, score: 0, picked: false, choice: null }],
        winner: null, note: "Round 1 · Pick your move.",
      };
      this.emitGame();
    } else if (kind === "race") {
      this.room.game = {
        type: "race", status: "active", round: 1, totalRounds: 3,
        phrases: [
          "Six strangers enter a room and argue about cereal soup.",
          "I opened the fridge three times hoping snacks leveled up.",
          "Seven raccoons just approved my pull request.",
        ],
        phrase: "Six strangers enter a room and argue about cereal soup.",
        scores: this.room.members.map((m) => ({ ...m, score: 0 })),
        winner: null, note: "Type the exact sentence in the chat box. Fastest wins!",
      };
      this.emitGame();
      this.later(10000, () => {
        if (this.room?.game?.type === "race" && this.room.game.status === "active" && this.room.game.round === 1) {
          this.botSay(b2, this.room.game.phrase, 400, 1200);
        }
      });
    } else if (kind === "charades") {
      this.room.game = {
        type: "charades", status: "active", round: 1, totalRounds: 2,
        drawer: b1, isDrawer: false, category: "food", word: "pizza",
        mask: "_ _ _ _ _", revealed: false,
        scores: this.room.members.map((m) => ({ ...m, score: 0 })),
        winner: null, note: `${b1.handle} is drawing with emojis!`,
      };
      this.emitGame();
      this.botSay(b1, "🍕🧀🔥🇮🇹", 700, 1600);
    }
  },
  handle(msg) {
    if (!this.active) return;
    if (msg.t === "next") {
      this.start(null);
      return;
    }
    if (msg.t === "msg" && this.room) {
      const text = String(msg.m || "").trim();
      const [you, b1, b2] = this.room.members;
      if (this.room.game?.type === "race" && this.room.game.status === "active") {
        this.checkRace(you, text);
        return;
      }
      if (this.room.game?.type === "charades" && this.room.game.status === "active" && !this.room.game.revealed) {
        if (text.toLowerCase() === this.room.game.word.toLowerCase()) {
          this.room.game.revealed = true;
          this.room.game.scores[0].score += 1;
          this.room.game.scores[1].score += 1;
          this.room.game.status = "finished";
          this.room.game.note = `You guessed it: ${this.room.game.word}!`;
          this.emitGame();
          handleServerMessage({ t: "system", m: `You guessed "${this.room.game.word}"!` });
          return;
        }
      }
      const bot = this.pick(this.room.members.slice(1));
      this.botSay(bot, this.pick([
        "haha true, 6-person rooms feel way more alive!",
        "try clicking Games up top — I'm down for Typing Race or Charades!",
        "respectfully, I agree 100%",
        "no way 😂 tell us more",
      ]), 700, 1800);
      return;
    }
    if (msg.t === "game" && this.room) {
      if (msg.a === "start") this.startGame(msg.game);
      else if (msg.a === "stop") {
        this.room.game = null;
        handleServerMessage({ t: "game", a: "stop" });
      } else if (msg.a === "move" && this.room.game?.type === "ttt") {
        this.localTttMove(msg.cell);
      } else if (msg.a === "pick" && this.room.game?.type === "rps") {
        this.localRpsPick(msg.choice);
      }
    }
  },
  checkRace(member, text) {
    const g = this.room.game;
    if (!g || text.trim().toLowerCase() !== g.phrase.trim().toLowerCase()) return;
    const sc = g.scores.find((s) => s.id === member.id);
    if (sc) sc.score += 1;
    if (g.round >= g.totalRounds) {
      g.status = "finished";
      g.note = `${member.handle} wins the typing race!`;
      this.emitGame();
      return;
    }
    g.round += 1;
    g.phrase = g.phrases[g.round - 1] || g.phrase;
    g.note = `Round ${g.round}/${g.totalRounds} — Go!`;
    handleServerMessage({ t: "system", m: `${member.handle} won Race round ${g.round - 1}!` });
    this.emitGame();
  },
  localTttMove(cell) {
    const g = this.room.game;
    if (!g || g.status !== "active" || g.turn !== "local_you" || g.board[cell]) return;
    g.board[cell] = "local_you";
    const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
    const check = () => lines.find(([a,b,c]) => g.board[a] && g.board[a] === g.board[b] && g.board[a] === g.board[c]);
    const w1 = check();
    if (w1) { g.status = "finished"; g.winLine = w1; g.note = "You win!"; this.emitGame(); return; }
    if (g.board.every(Boolean)) { g.status = "finished"; g.note = "It's a draw."; this.emitGame(); return; }
    g.turn = "local_b1";
    g.note = `${g.players[1].handle}'s turn.`;
    this.emitGame();
    this.later(850, () => {
      if (!this.room?.game || this.room.game.status !== "active") return;
      const empties = g.board.map((v, i) => (v ? -1 : i)).filter((i) => i >= 0);
      if (empties.length === 0) return;
      const pick = g.board[4] ? this.pick(empties) : 4;
      g.board[pick] = "local_b1";
      const w2 = check();
      if (w2) { g.status = "finished"; g.winLine = w2; g.note = `${g.players[1].handle} wins!`; this.emitGame(); return; }
      if (g.board.every(Boolean)) { g.status = "finished"; g.note = "It's a draw."; this.emitGame(); return; }
      g.turn = "local_you";
      g.note = "Your turn.";
      this.emitGame();
    });
  },
  localRpsPick(choice) {
    const g = this.room.game;
    if (!g || g.status !== "active" || g.phase !== "pick") return;
    const p1 = g.players[0];
    const p2 = g.players[1];
    p1.picked = true;
    p1.choice = choice;
    p2.picked = true;
    p2.choice = this.pick(["rock", "paper", "scissors"]);
    g.phase = "reveal";
    if (p1.choice === p2.choice) {
      g.note = `Tie! Both picked ${p1.choice}.`;
    } else {
      const win = (p1.choice === "rock" && p2.choice === "scissors") || (p1.choice === "paper" && p2.choice === "rock") || (p1.choice === "scissors" && p2.choice === "paper");
      if (win) { p1.score += 1; g.note = "You win the round!"; }
      else { p2.score += 1; g.note = `${p2.handle} wins the round!`; }
    }
    if (p1.score >= 2 || p2.score >= 2) {
      g.status = "finished";
      g.note = p1.score >= 2 ? "You win the match!" : `${p2.handle} wins the match!`;
      this.emitGame();
      return;
    }
    this.emitGame();
    this.later(2000, () => {
      if (!this.room?.game || this.room.game.status !== "active") return;
      g.round += 1; g.phase = "pick";
      p1.picked = p2.picked = false; p1.choice = p2.choice = null;
      g.note = `Round ${g.round} · Pick your move.`;
      this.emitGame();
    });
  },
};

function sendWs(payload) {
  if (localDemo.active) {
    localDemo.handle(payload);
    return;
  }
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function disconnectChat() {
  clearTimeout(state.reconnectTimer);
  clearTimeout(state.skipTimer);
  state.skipArmedUntil = 0;
  localDemo.stop();
  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    ws.onclose = null;
    ws.onerror = null;
    ws.close();
  }
  state.status = "idle";
  state.roomId = null;
  state.members = [];
  state.game = null;
  state.typingPeers.clear();
  clearReplyTarget();
  renderTyping();
  renderGameBar();
}

function connectChat() {
  disconnectChat();
  clearMessages();

  if (!hasLiveBackend()) {
    if (state.demoMode) {
      localDemo.start(state.preferredGame);
      state.preferredGame = null;
      return;
    }
    state.status = "waiting";
    renderHint("Static preview mode — connect a WebSocket server in public/config.json (wsUrl) for live matchmaking, or launch a 3-person demo room right now.", {
      showDemo: true,
      showRetry: false,
    });
    renderPeerBanner();
    updateComposerButtons();
    return;
  }

  state.status = "connecting";
  renderHint("Connecting…", { showDemo: false, showRetry: false });
  renderPeerBanner();
  updateComposerButtons();

  const ws = new WebSocket(getWsUrl());
  state.ws = ws;

  ws.addEventListener("open", async () => {
    state.reconnectAttempts = 0;
    const country = await detectMyCountry();
    if (state.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
    sendWs({
      t: "join",
      country,
      game: state.preferredGame,
      demo: state.demoMode,
    });
    state.preferredGame = null;
  });

  ws.addEventListener("message", (evt) => {
    let msg;
    try {
      msg = JSON.parse(evt.data);
    } catch {
      return;
    }
    handleServerMessage(msg);
  });

  ws.addEventListener("close", () => {
    if (state.ws !== ws || state.route !== "/chat") return;
    state.reconnectAttempts += 1;
    state.status = "error";
    renderHint("Connection hiccup. Reconnecting…", {
      showDemo: true,
      showRetry: state.reconnectAttempts >= 2,
    });
    updateComposerButtons();
    state.reconnectTimer = setTimeout(connectChat, Math.min(4000, 900 * state.reconnectAttempts));
  });

  ws.addEventListener("error", () => {
    // Close handler manages reconnect & retry button
  });
}

function handleServerMessage(msg) {
  switch (msg.t) {
    case "online":
      if (!state.config.simulateOnlineCount && typeof msg.n === "number") {
        setOnlineDisplay(msg.n);
      }
      break;

    case "waiting":
      state.status = "waiting";
      state.roomId = null;
      state.members = [];
      state.game = null;
      state.typingPeers.clear();
      clearReplyTarget();
      renderGameBar();
      renderTyping();
      renderPeerBanner();
      renderHint("Looking for 5 strangers…", { showDemo: true, showRetry: false });
      el.matchPromo.hidden = !isSponsorEnabled();
      updateComposerButtons();
      break;

    case "room": {
      const wasMatched = state.status === "matched" && state.roomId === msg.id;
      state.status = "matched";
      state.roomId = msg.id;
      state.youId = msg.you;
      state.members = Array.isArray(msg.members) ? msg.members : [];
      state.demoMode = Boolean(msg.demo);
      if (!wasMatched) {
        clearMessages();
        state.typingPeers.clear();
        clearReplyTarget();
      }
      el.chatHint.hidden = true;
      el.matchPromo.hidden = true;
      renderPeerBanner();
      renderTyping();
      updateComposerButtons();
      break;
    }

    case "msg":
      state.typingPeers.delete(msg.from);
      renderTyping();
      appendMessage({
        id: msg.id || null,
        kind: msg.from === state.youId ? "me" : "them",
        text: msg.m,
        handle: msg.handle,
        code: msg.code,
        accentHex: msg.accentHex,
        isBot: Boolean(msg.isBot),
        replyTo: msg.replyTo || null,
      });
      break;

    case "system":
      appendSystemNote(msg.m);
      break;

    case "typing":
      if (msg.from && msg.from !== state.youId) {
        state.typingPeers.set(msg.from, msg.handle || "Stranger");
        renderTyping();
      }
      break;

    case "stop":
      state.typingPeers.delete(msg.from);
      renderTyping();
      break;

    case "member-left":
      state.typingPeers.delete(msg.id);
      renderTyping();
      appendSystemNote(`${msg.handle || "A stranger"} left the chat.`);
      state.members = state.members.filter((m) => m.id !== msg.id);
      renderPeerBanner();
      if (state.members.filter((m) => m.id !== state.youId).length === 0) {
        state.status = "ended";
        el.matchPromo.hidden = !isSponsorEnabled();
      }
      updateComposerButtons();
      break;

    case "game":
      if (msg.a === "state") {
        state.game = msg.state;
        renderGameBar();
      } else if (msg.a === "stop") {
        state.game = null;
        renderGameBar();
      } else if (msg.a === "error" && msg.m) {
        showToast(msg.m);
      }
      break;

    case "busy":
      state.status = "error";
      renderHint("The server is full right now.", { showDemo: true, showRetry: true });
      updateComposerButtons();
      break;

    default:
      break;
  }
}

// =============================================================================
// Chat UI Rendering
// =============================================================================

function renderHint(text, { showDemo = false, showRetry = false } = {}) {
  el.chatHintText.textContent = text;
  el.demoFallbackBtn.hidden = !showDemo;
  el.retryButton.hidden = !showRetry;
  el.chatHint.hidden = false;
  el.matchPromo.hidden = !isSponsorEnabled() || (state.status !== "waiting" && state.status !== "ended");
}

function renderPeerBanner() {
  const banner = el.peerBanner;
  banner.innerHTML = "";

  if (state.status === "connecting") {
    banner.textContent = "Connecting to 6strangers…";
    return;
  }
  if (state.status === "waiting") {
    banner.innerHTML = `<strong>Queue open</strong> · matching up to 6 people`;
    return;
  }
  if (state.status === "error") {
    banner.textContent = "Offline — retrying connection…";
    return;
  }

  const me = state.members.find((m) => m.id === state.youId);
  const others = state.members.filter((m) => m.id !== state.youId);
  if (others.length === 0) {
    banner.innerHTML = `<strong>Nobody else is here right now.</strong>`;
    return;
  }

  const title = document.createElement("strong");
  title.textContent = `You + ${others.length} ${others.length === 1 ? "stranger" : "strangers"}`;
  banner.appendChild(title);

  if (me) {
    const mePill = document.createElement("span");
    mePill.className = "peer-pill";
    mePill.appendChild(makeFlagBadge(me.code, me.accentHex, false));
    mePill.appendChild(document.createTextNode(`${me.handle} (you)`));
    banner.appendChild(mePill);
  }

  for (const peer of others) {
    const pill = document.createElement("span");
    pill.className = "peer-pill";
    pill.appendChild(makeFlagBadge(peer.code, peer.accentHex, false));
    pill.appendChild(document.createTextNode(peer.handle));
    if (peer.isBot) {
      const bt = document.createElement("span");
      bt.className = "bot-tag";
      bt.textContent = "BOT";
      pill.appendChild(bt);
    }
    banner.appendChild(pill);
  }

  const botCount = others.filter((m) => m.isBot).length;
  if (state.demoMode) {
    const badge = document.createElement("span");
    badge.className = "demo-badge";
    badge.textContent = "Demo bots";
    banner.appendChild(badge);
  } else if (botCount > 0) {
    const note = document.createElement("span");
    note.textContent = "· bots step out as real people join";
    banner.appendChild(note);
  } else {
    const note = document.createElement("span");
    note.textContent = "· real country flags";
    banner.appendChild(note);
  }
}

function clearMessages() {
  el.messages.innerHTML = "";
}

function makeClientMsgId() {
  return `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function setReplyTarget(target) {
  if (!target || !target.id || !target.text) return;
  state.replyTo = {
    id: target.id,
    handle: target.handle || "Stranger",
    text: String(target.text).trim().slice(0, 140),
  };
  el.replyPreviewAuthor.textContent = `Replying to ${state.replyTo.handle}`;
  el.replyPreviewText.textContent = state.replyTo.text;
  el.replyPreview.hidden = false;
  el.messageInput.focus();
}

function clearReplyTarget() {
  state.replyTo = null;
  if (el.replyPreview) el.replyPreview.hidden = true;
}

function jumpToMessage(msgId) {
  if (!msgId) return;
  const target = el.messages.querySelector(`[data-msg-id="${CSS.escape(msgId)}"]`);
  if (!target) {
    showToast("Original message is no longer visible.");
    return;
  }
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("msg--flash");
  void target.offsetWidth;
  target.classList.add("msg--flash");
  setTimeout(() => target.classList.remove("msg--flash"), 1000);
}

function attachSwipeToReply(row, bubble, swipeIcon, getReplyData) {
  let startX = 0;
  let startY = 0;
  let currentDx = 0;
  let tracking = false;
  let lockedAxis = null; // "x" | "y"
  const TRIGGER_PX = 48;
  const MAX_DRAG_PX = 68;

  bubble.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1 || el.sendButton.disabled) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      currentDx = 0;
      lockedAxis = null;
      tracking = true;
      bubble.style.transition = "none";
    },
    { passive: true }
  );

  bubble.addEventListener(
    "touchmove",
    (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!lockedAxis) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        lockedAxis = Math.abs(dx) > Math.abs(dy) * 1.3 && dx > 0 ? "x" : "y";
      }
      if (lockedAxis !== "x") return;

      currentDx = Math.max(0, Math.min(MAX_DRAG_PX, dx * 0.85));
      bubble.style.transform = `translateX(${currentDx}px)`;
      const progress = Math.min(1, currentDx / TRIGGER_PX);
      swipeIcon.style.opacity = String(progress);
      swipeIcon.style.transform = `translateY(-50%) scale(${0.7 + progress * 0.3})`;
    },
    { passive: true }
  );

  const finish = () => {
    if (!tracking) return;
    tracking = false;
    bubble.style.transition = "transform 160ms ease";
    bubble.style.transform = "";
    swipeIcon.style.opacity = "0";
    swipeIcon.style.transform = "translateY(-50%) scale(0.7)";
    if (lockedAxis === "x" && currentDx >= TRIGGER_PX) {
      if (navigator.vibrate) {
        try { navigator.vibrate(14); } catch {}
      }
      setReplyTarget(getReplyData());
    }
    currentDx = 0;
    lockedAxis = null;
  };

  bubble.addEventListener("touchend", finish, { passive: true });
  bubble.addEventListener("touchcancel", finish, { passive: true });
}

function appendMessage({ id, kind, text, handle, code, accentHex, isBot, replyTo }) {
  while (el.messages.children.length >= MAX_MESSAGES) {
    el.messages.removeChild(el.messages.firstChild);
  }

  const msgId = id || makeClientMsgId();
  const displayHandle = kind === "me" ? "You" : (handle || "Stranger") + (isBot ? " (BOT)" : "");
  const replyPayload = { id: msgId, handle: displayHandle, text };

  const wrap = document.createElement("div");
  wrap.className = kind === "me" ? "msg msg--me" : "msg msg--them";
  wrap.dataset.msgId = msgId;

  if (kind === "them") {
    const meta = document.createElement("div");
    meta.className = "msg__meta";
    meta.appendChild(makeFlagBadge(code, accentHex, false));
    meta.appendChild(document.createTextNode(handle || "Stranger"));
    if (isBot) {
      const bt = document.createElement("span");
      bt.className = "bot-tag";
      bt.textContent = "BOT";
      meta.appendChild(bt);
    }
    wrap.appendChild(meta);
  }

  const row = document.createElement("div");
  row.className = "msg-row";

  const swipeIcon = document.createElement("span");
  swipeIcon.className = "msg-swipe-icon";
  swipeIcon.setAttribute("aria-hidden", "true");
  swipeIcon.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`;
  row.appendChild(swipeIcon);

  const bubble = document.createElement("div");
  bubble.className = "msg__bubble";

  if (replyTo && replyTo.text) {
    const quoteBtn = document.createElement("button");
    quoteBtn.type = "button";
    quoteBtn.className = "msg__quote";
    quoteBtn.setAttribute("aria-label", `Jump to message from ${replyTo.handle || "Stranger"}`);
    const qAuthor = document.createElement("span");
    qAuthor.className = "msg__quote-author";
    qAuthor.textContent = replyTo.handle || "Stranger";
    const qText = document.createElement("span");
    qText.className = "msg__quote-text";
    qText.textContent = replyTo.text;
    quoteBtn.appendChild(qAuthor);
    quoteBtn.appendChild(qText);
    quoteBtn.addEventListener("click", () => jumpToMessage(replyTo.id));
    bubble.appendChild(quoteBtn);
  }

  const textNode = document.createElement("div");
  textNode.textContent = text;
  bubble.appendChild(textNode);
  row.appendChild(bubble);

  const replyBtn = document.createElement("button");
  replyBtn.type = "button";
  replyBtn.className = "msg-reply-btn";
  replyBtn.setAttribute("aria-label", `Reply to ${displayHandle}`);
  replyBtn.title = "Reply";
  replyBtn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>`;
  replyBtn.addEventListener("click", () => setReplyTarget(replyPayload));
  row.appendChild(replyBtn);

  attachSwipeToReply(row, bubble, swipeIcon, () => replyPayload);
  wrap.appendChild(row);

  el.messages.appendChild(wrap);
  scrollChatBottom();
}

function appendSystemNote(text) {
  const div = document.createElement("div");
  div.className = "msg--end";
  div.textContent = text;
  el.messages.appendChild(div);
  scrollChatBottom();
}

function scrollChatBottom() {
  const container = el.messages.parentElement;
  if (container) {
    container.scrollTop = container.scrollHeight;
  }
}

function renderTyping() {
  const names = Array.from(state.typingPeers.values());
  if (names.length === 0) {
    el.typing.innerHTML = "";
    return;
  }
  const label =
    names.length === 1
      ? `${names[0]} is typing`
      : `${names.length} people are typing`;
  el.typing.innerHTML = `
    <span>${escapeHtml(label)}</span>
    <span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
  `;
}

function updateComposerButtons() {
  const othersCount = state.members.filter((m) => m.id !== state.youId).length;
  const armed = Date.now() < state.skipArmedUntil;

  if (state.status === "connecting" || state.status === "error") {
    el.nextButton.disabled = true;
    el.nextButton.classList.remove("next-btn--confirm");
    el.nextLabel.textContent = "Skip";
    el.sendButton.disabled = true;
    el.messageInput.disabled = true;
    return;
  }

  if (state.status === "waiting") {
    el.nextButton.disabled = true;
    el.nextButton.classList.remove("next-btn--confirm");
    el.nextLabel.textContent = "Skip";
    el.sendButton.disabled = true;
    el.messageInput.disabled = true;
    return;
  }

  el.nextButton.disabled = false;
  if (state.status === "ended" || othersCount <= 1) {
    el.nextButton.classList.remove("next-btn--confirm");
    el.nextLabel.textContent = "Next";
  } else if (armed) {
    el.nextButton.classList.add("next-btn--confirm");
    el.nextLabel.textContent = "Skip?";
  } else {
    el.nextButton.classList.remove("next-btn--confirm");
    el.nextLabel.textContent = "Skip";
  }

  const canSend = state.status === "matched" && othersCount > 0;
  el.sendButton.disabled = !canSend;
  el.messageInput.disabled = !canSend;
}

function triggerSkipOrNext() {
  if (el.nextButton.disabled) return;
  const othersCount = state.members.filter((m) => m.id !== state.youId).length;

  // 2-step confirm when matched with a full 3-person room (2 other strangers)
  if (state.status === "matched" && othersCount >= 2 && Date.now() >= state.skipArmedUntil) {
    state.skipArmedUntil = Date.now() + SKIP_CONFIRM_MS;
    updateComposerButtons();
    clearTimeout(state.skipTimer);
    state.skipTimer = setTimeout(() => {
      state.skipArmedUntil = 0;
      updateComposerButtons();
    }, SKIP_CONFIRM_MS);
    return;
  }

  clearTimeout(state.skipTimer);
  state.skipArmedUntil = 0;
  state.game = null;
  renderGameBar();
  sendWs({ t: "next", country: state.myCountry, demo: state.demoMode });
  updateComposerButtons();
}

// =============================================================================
// In-Room Mini-Games Renderer
// =============================================================================

function renderGameBar() {
  const g = state.game;
  if (!g) {
    el.gameBar.hidden = true;
    el.gameBar.innerHTML = "";
    return;
  }
  el.gameBar.hidden = false;
  el.gameBar.innerHTML = "";

  const head = document.createElement("div");
  head.className = "game-card__head";
  const titles = {
    ttt: "Tic-Tac-Toe",
    rps: "Rock Paper Scissors",
    race: "Typing Race",
    charades: "Emoji Charades",
  };
  const statusLabel =
    g.status === "finished"
      ? "finished"
      : g.status === "abandoned"
      ? "abandoned"
      : g.type === "rps"
      ? `Round ${g.round} · first to ${g.firstTo || 2}`
      : g.type === "race" || g.type === "charades"
      ? `Round ${g.round}/${g.totalRounds}`
      : "in play";
  head.innerHTML = `
    <span class="game-card__title">${escapeHtml(titles[g.type] || "Game")}</span>
    <span class="game-card__status">${escapeHtml(statusLabel)}</span>
  `;
  el.gameBar.appendChild(head);

  if (g.type === "ttt") {
    renderTttBody(g);
  } else if (g.type === "rps") {
    renderRpsBody(g);
  } else if (g.type === "race") {
    renderRaceBody(g);
  } else if (g.type === "charades") {
    renderCharadesBody(g);
  }

  if (g.note) {
    const note = document.createElement("p");
    note.className = "game-card__note";
    note.textContent = g.note;
    el.gameBar.appendChild(note);
  }

  const actions = document.createElement("div");
  actions.className = "game-card__actions";

  if ((g.type === "ttt" || g.type === "rps") && g.players.length < 2 && !g.players.some((p) => p.id === state.youId)) {
    const joinBtn = document.createElement("button");
    joinBtn.type = "button";
    joinBtn.className = "game-btn game-btn--primary";
    joinBtn.textContent = "Join game";
    joinBtn.addEventListener("click", () => sendWs({ t: "game", a: "join" }));
    actions.appendChild(joinBtn);
  }

  if (g.status === "finished" || g.status === "abandoned") {
    const againBtn = document.createElement("button");
    againBtn.type = "button";
    againBtn.className = "game-btn game-btn--primary";
    againBtn.textContent = "Play again";
    againBtn.addEventListener("click", () => sendWs({ t: "game", a: "start", game: g.type }));
    actions.appendChild(againBtn);
  }

  const stopBtn = document.createElement("button");
  stopBtn.type = "button";
  stopBtn.className = "game-btn game-btn--danger";
  stopBtn.textContent = "Stop game";
  stopBtn.addEventListener("click", () => sendWs({ t: "game", a: "stop" }));
  actions.appendChild(stopBtn);

  el.gameBar.appendChild(actions);
}

function renderTttBody(g) {
  const duel = document.createElement("div");
  duel.className = "game-duel";
  g.players.forEach((p, idx) => {
    const side = document.createElement("span");
    side.className = "game-duel__side" + (g.status === "active" && g.turn === p.id ? " game-duel__side--active" : "");
    side.appendChild(makeFlagBadge(p.code, p.accentHex, false));
    side.appendChild(document.createTextNode(p.id === state.youId ? `${p.handle} (you)` : p.handle));
    duel.appendChild(side);
    if (idx === 0 && g.players.length > 1) {
      const vs = document.createElement("span");
      vs.className = "game-duel__vs";
      vs.textContent = "VS";
      duel.appendChild(vs);
    }
  });
  el.gameBar.appendChild(duel);

  const board = document.createElement("div");
  board.className = "ttt";
  const myTurn = g.status === "active" && g.turn === state.youId;
  for (let i = 0; i < 9; i++) {
    const cellVal = g.board[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ttt__cell";
    if (cellVal === state.youId) btn.classList.add("ttt__cell--own");
    if (Array.isArray(g.winLine) && g.winLine.includes(i)) btn.classList.add("ttt__cell--win");

    if (cellVal) {
      const owner = g.players.find((p) => p.id === cellVal) || getMemberById(cellVal);
      btn.appendChild(makeFlagBadge(owner ? owner.code : "??", owner ? owner.accentHex : "#a3927f", true));
      btn.disabled = true;
    } else {
      btn.textContent = "·";
      btn.disabled = !myTurn;
      btn.setAttribute("aria-label", `Square ${i + 1}`);
      btn.addEventListener("click", () => sendWs({ t: "game", a: "move", cell: i }));
    }
    board.appendChild(btn);
  }
  el.gameBar.appendChild(board);
}

function renderRpsBody(g) {
  const duel = document.createElement("div");
  duel.className = "game-duel";
  g.players.forEach((p, idx) => {
    const side = document.createElement("span");
    side.className = "game-duel__side" + (p.picked && g.phase === "pick" ? " game-duel__side--active" : "");
    side.appendChild(makeFlagBadge(p.code, p.accentHex, false));
    side.appendChild(document.createTextNode(`${p.id === state.youId ? "You" : p.handle}: ${p.score}`));
    duel.appendChild(side);
    if (idx === 0 && g.players.length > 1) {
      const vs = document.createElement("span");
      vs.className = "game-duel__vs";
      vs.textContent = "VS";
      duel.appendChild(vs);
    }
  });
  el.gameBar.appendChild(duel);

  const me = g.players.find((p) => p.id === state.youId);
  if (g.phase === "reveal" || g.status === "finished") {
    const rev = document.createElement("div");
    rev.className = "rps__reveal";
    g.players.forEach((p) => {
      const card = document.createElement("div");
      card.className = "rps__pick-card";
      card.innerHTML = `
        <span class="rps__pick-emoji">${RPS_EMOJIS[p.choice] || "❓"}</span>
        <span>${escapeHtml(p.id === state.youId ? "You" : p.handle)}</span>
      `;
      rev.appendChild(card);
    });
    el.gameBar.appendChild(rev);
  } else if (me && g.status === "active") {
    if (me.picked) {
      const info = document.createElement("p");
      info.className = "game-card__note";
      info.textContent = `Choice locked (${RPS_EMOJIS[me.choice] || ""}). Waiting for opponent…`;
      el.gameBar.appendChild(info);
    } else {
      const row = document.createElement("div");
      row.className = "rps__choices";
      for (const [choice, label] of [
        ["rock", "✊ Rock"],
        ["paper", "✋ Paper"],
        ["scissors", "✌ Scissors"],
      ]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "game-btn game-btn--primary";
        b.textContent = label;
        b.addEventListener("click", () => sendWs({ t: "game", a: "pick", choice }));
        row.appendChild(b);
      }
      el.gameBar.appendChild(row);
    }
  }
}

function renderRaceBody(g) {
  const quote = document.createElement("blockquote");
  quote.className = "race__phrase";
  quote.textContent = g.phrase || "";
  el.gameBar.appendChild(quote);

  const scores = document.createElement("div");
  scores.className = "game-duel";
  for (const p of g.scores || []) {
    const pill = document.createElement("span");
    pill.className = "game-duel__side" + (g.winner === p.id ? " game-duel__side--active" : "");
    pill.appendChild(makeFlagBadge(p.code, p.accentHex, false));
    pill.appendChild(document.createTextNode(`${p.id === state.youId ? "You" : p.handle}: ${p.score}`));
    scores.appendChild(pill);
  }
  el.gameBar.appendChild(scores);
}

function renderCharadesBody(g) {
  const wordBox = document.createElement("p");
  if (g.isDrawer || g.revealed || g.status === "finished") {
    wordBox.className = "charades__word";
    wordBox.textContent = g.word || "";
  } else {
    wordBox.className = "charades__mask";
    wordBox.textContent = g.mask || "_ _ _";
  }
  el.gameBar.appendChild(wordBox);

  const sub = document.createElement("p");
  sub.className = "game-card__note";
  sub.textContent = g.isDrawer
    ? `You're drawing (${g.category}) — act it out in chat with emojis only!`
    : `Category: ${g.category} · guess in the chat box`;
  el.gameBar.appendChild(sub);

  const scores = document.createElement("div");
  scores.className = "game-duel";
  for (const p of g.scores || []) {
    const pill = document.createElement("span");
    pill.className = "game-duel__side" + (g.drawer && g.drawer.id === p.id ? " game-duel__side--active" : "");
    pill.appendChild(makeFlagBadge(p.code, p.accentHex, false));
    pill.appendChild(document.createTextNode(`${p.id === state.youId ? "You" : p.handle}: ${p.score}`));
    scores.appendChild(pill);
  }
  el.gameBar.appendChild(scores);
}

// =============================================================================
// Modals (Sponsor Inquiry & Report)
// =============================================================================

function openSponsorModal(slotTier = "Featured") {
  el.sponsorFeedback.hidden = true;
  el.sponsorForm.elements.slot.value = slotTier;
  el.sponsorModal.hidden = false;
}

function openReportModal() {
  el.reportFeedback.hidden = true;
  el.reportTargetSelect.innerHTML = `<option value="">General room report</option>`;
  for (const m of state.members) {
    if (m.id === state.youId) continue;
    const opt = document.createElement("option");
    opt.value = m.handle;
    opt.textContent = m.handle;
    el.reportTargetSelect.appendChild(opt);
  }
  el.reportModal.hidden = false;
}

// =============================================================================
// Event Listeners
// =============================================================================

document.addEventListener("click", (e) => {
  const nav = e.target.closest("[data-nav]");
  if (nav && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
    e.preventDefault();
    navigate(nav.getAttribute("data-nav"));
    return;
  }

  const playCard = e.target.closest("[data-play-game]");
  if (playCard) {
    const kind = playCard.dataset.playGame;
    navigate(`/chat?game=${encodeURIComponent(kind)}`);
    return;
  }

  const roomGameBtn = e.target.closest("[data-room-game]");
  if (roomGameBtn) {
    const kind = roomGameBtn.dataset.roomGame;
    el.gameMenu.hidden = true;
    el.gameButton.setAttribute("aria-expanded", "false");
    sendWs({ t: "game", a: "start", game: kind });
    return;
  }

  const sponsorTrigger = e.target.closest("[data-open-sponsor]");
  if (sponsorTrigger) {
    openSponsorModal(sponsorTrigger.dataset.openSponsor || "Featured");
    return;
  }

  const closeModal = e.target.closest("[data-close-modal]");
  if (closeModal) {
    const target = document.getElementById(closeModal.dataset.closeModal);
    if (target) target.hidden = true;
  }
});

document.getElementById("book-slot-btn").addEventListener("click", () => openSponsorModal("Saturn"));
document.getElementById("chat-promo-cta").addEventListener("click", () => openSponsorModal("Featured"));
document.getElementById("report-open-btn").addEventListener("click", () => {
  el.gameMenu.hidden = true;
  el.gameButton.setAttribute("aria-expanded", "false");
  openReportModal();
});

el.donateCta.addEventListener("click", () => {
  if (state.config.donateUrl) {
    window.open(state.config.donateUrl, "_blank", "noopener,noreferrer");
  } else {
    showToast("Set donateUrl in public/config.json to connect your Buy Me a Coffee or tip link.");
  }
});

el.gameButton.addEventListener("click", () => {
  const isOpen = !el.gameMenu.hidden;
  el.gameMenu.hidden = isOpen;
  el.gameButton.setAttribute("aria-expanded", String(!isOpen));
});

el.demoFallbackBtn.addEventListener("click", () => {
  state.demoMode = true;
  if (!hasLiveBackend() || !state.ws || state.ws.readyState !== WebSocket.OPEN) {
    clearTimeout(state.reconnectTimer);
    if (state.ws) {
      state.ws.onclose = null;
      state.ws.close();
      state.ws = null;
    }
    localDemo.start(state.preferredGame);
    state.preferredGame = null;
    return;
  }
  sendWs({ t: "join", country: state.myCountry, demo: true, game: state.preferredGame });
});

el.retryButton.addEventListener("click", () => connectChat());
el.nextButton.addEventListener("click", () => triggerSkipOrNext());

el.replyCancelBtn.addEventListener("click", () => {
  clearReplyTarget();
  el.messageInput.focus();
});

el.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = el.messageInput.value.trim();
  if (!text || el.sendButton.disabled) return;

  const me = getMemberById(state.youId);
  const msgId = makeClientMsgId();
  const replySnapshot = state.replyTo ? { ...state.replyTo } : null;

  sendWs({
    t: "msg",
    id: msgId,
    m: text,
    ...(replySnapshot ? { replyTo: replySnapshot } : {}),
  });
  sendWs({ t: "stop" });
  clearTimeout(state.typingStopTimer);

  appendMessage({
    id: msgId,
    kind: "me",
    text,
    handle: me ? me.handle : "You",
    code: me ? me.code : "gl",
    accentHex: me ? me.accentHex : "#f6c445",
    replyTo: replySnapshot,
  });

  clearReplyTarget();
  el.messageInput.value = "";
  el.messageInput.focus();
});

el.messageInput.addEventListener("input", () => {
  if (state.status !== "matched") return;
  const now = Date.now();
  if (el.messageInput.value.trim().length > 0) {
    if (now - state.typingSentAt > 1800) {
      sendWs({ t: "typing" });
      state.typingSentAt = now;
    }
    clearTimeout(state.typingStopTimer);
    state.typingStopTimer = setTimeout(() => sendWs({ t: "stop" }), 2200);
  } else {
    sendWs({ t: "stop" });
  }
});

el.sponsorForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const formData = new FormData(el.sponsorForm);
  try {
    const res = await fetch(`${getApiBase()}/api/sponsor-inquiry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        brand: formData.get("brand"),
        email: formData.get("email"),
        slot: formData.get("slot"),
      }),
    });
    const data = await res.json();
    el.sponsorFeedback.className = data.ok ? "modal__feedback" : "modal__feedback modal__feedback--error";
    el.sponsorFeedback.textContent = data.message || data.error || "Done.";
    el.sponsorFeedback.hidden = false;
    if (data.ok) el.sponsorForm.reset();
  } catch {
    el.sponsorFeedback.className = "modal__feedback modal__feedback--error";
    el.sponsorFeedback.textContent = "Could not reach server.";
    el.sponsorFeedback.hidden = false;
  }
});

el.reportForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const formData = new FormData(el.reportForm);
  const me = getMemberById(state.youId);
  try {
    const res = await fetch(`${getApiBase()}/api/report`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        roomId: state.roomId,
        reporterHandle: me ? me.handle : "Anonymous",
        targetHandle: formData.get("targetHandle") || null,
        reason: formData.get("reason"),
      }),
    });
    const data = await res.json();
    if (data.ok) {
      el.reportFeedback.className = "modal__feedback";
      el.reportFeedback.textContent = "Report saved to moderation queue.";
      el.reportFeedback.hidden = false;
      el.reportForm.reset();
      setTimeout(() => {
        el.reportModal.hidden = true;
      }, 1100);
    } else {
      el.reportFeedback.className = "modal__feedback modal__feedback--error";
      el.reportFeedback.textContent = data.error || "Could not submit report.";
      el.reportFeedback.hidden = false;
    }
  } catch {
    el.reportFeedback.className = "modal__feedback modal__feedback--error";
    el.reportFeedback.textContent = "Could not reach server.";
    el.reportFeedback.hidden = false;
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!el.sponsorModal.hidden) {
      el.sponsorModal.hidden = true;
      return;
    }
    if (!el.reportModal.hidden) {
      el.reportModal.hidden = true;
      return;
    }
    if (!el.gameMenu.hidden) {
      el.gameMenu.hidden = true;
      el.gameButton.setAttribute("aria-expanded", "false");
      return;
    }
    if (state.replyTo) {
      clearReplyTarget();
      return;
    }
    if (state.route === "/chat") {
      e.preventDefault();
      triggerSkipOrNext();
    }
  }
});

window.addEventListener("popstate", () => applyRoute(new URL(window.location.href)));
window.addEventListener("pagehide", () => disconnectChat());
window.addEventListener("beforeunload", () => disconnectChat());

// Boot
loadBootstrapData().then(() => applyRoute(new URL(window.location.href)));
