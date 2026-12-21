"use strict";

// =============================================================================
// 3strangers SPA Client (Zero external JS dependencies)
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
    appName: "3 strangers",
    maxPlayers: 3,
    donateUrl: "",
    contactEmail: "",
    simulateOnlineCount: false,
  },
  sponsors: [],
  route: "/",
  preferredGame: null,
  demoMode: false,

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
  sponsorsGrid: document.getElementById("sponsors-grid"),
  playPromoSlot: document.getElementById("play-promo-slot"),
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

function makeFlagBadge(code, accentHex = "#5da9e9", large = false) {
  const span = document.createElement("span");
  span.className = large ? "flag-badge flag-badge--lg" : "flag-badge";
  span.style.backgroundColor = accentHex || "#5da9e9";
  span.textContent = (code || "??").slice(0, 2).toUpperCase();
  span.setAttribute("aria-hidden", "true");
  return span;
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

async function loadBootstrapData() {
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    if (res.ok) state.config = { ...state.config, ...(await res.json()) };
  } catch {
    try {
      const res = await fetch("/config.json", { cache: "no-store" });
      if (res.ok) state.config = { ...state.config, ...(await res.json()) };
    } catch {
      // Keep built-in defaults
    }
  }

  try {
    const res = await fetch("/api/ads", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      state.sponsors = Array.isArray(data.slots) ? data.slots : [];
    }
  } catch {
    state.sponsors = [];
  }

  try {
    const statsRes = await fetch("/api/stats", { cache: "no-store" });
    if (statsRes.ok) {
      const stats = await statsRes.json();
      if (stats.live && typeof stats.live.online === "number") {
        setOnlineDisplay(stats.live.online);
      }
    }
  } catch {
    // Ignore offline stats fetch
  }

  if (state.config.donateUrl) {
    el.donateNote.textContent = state.config.donateUrl.replace(/^https?:\/\//, "");
  }

  renderSponsors();
  if (state.config.simulateOnlineCount) {
    startSimulatedTicker();
  }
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

function renderSponsors() {
  const featured =
    state.sponsors.find((s) => s.slotKey === "featured") || {
      brandName: "3Strangers Plus",
      headline: "Sponsor this spotlight slot on 3strangers.",
      description:
        "Direct weekly placement with zero ad networks and zero trackers. Reach people right before they jump into a 3-person room or live mini-game.",
      ctaLabel: "Book a slot →",
      socialLabel: "View pricing",
      iconLabel: "3S",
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
    <div class="sponsor-icon" aria-hidden="true">${escapeHtml(featured.iconLabel || "3S")}</div>
    <div>
      <div class="sponsor-featured__badge-row">
        <span class="sponsor-tag">Sponsored</span>
      </div>
      <h3 class="sponsor-featured__title">${escapeHtml(featured.brandName || "3Strangers Plus")}</h3>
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
      <div class="inline-promo__icon" aria-hidden="true">${escapeHtml(featured.iconLabel || "3S")}</div>
      <div class="inline-promo__body">
        <p class="inline-promo__title">${escapeHtml(featured.brandName || "3Strangers Plus")} <span class="sponsor-tag">Sponsored</span></p>
        <p class="inline-promo__desc">Zero-tracker direct sponsorship right above the game picker.</p>
      </div>
      <button type="button" class="pill pill--yellow pill--sm" data-open-sponsor="Featured">Book</button>
    </div>
  `;

  // Match-waiting promo card
  el.matchPromo.innerHTML = `
    <p class="match-promo__title">${escapeHtml(featured.brandName || "3Strangers Plus")} · <span class="sponsor-tag">Sponsored</span></p>
    <p class="match-promo__desc">Direct weekly placement shown only while matching between rooms.</p>
    <button type="button" class="pill pill--yellow pill--sm" data-open-sponsor="Featured">Book this slot</button>
  `;
}

// =============================================================================
// SPA Router
// =============================================================================

const TITLES = {
  "/": "3 strangers — anonymous group chat with strangers",
  "/play": "Games — 3 strangers",
  "/donate": "Donate — 3 strangers",
  "/chat": "Chat — 3 strangers",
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

function getWsUrl() {
  if (state.config.wsUrl) {
    return state.config.wsUrl.replace(/^http/, "ws").replace(/\/+$/, "") + "/ws";
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws`;
}

function sendWs(payload) {
  if (state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify(payload));
  }
}

function disconnectChat() {
  clearTimeout(state.reconnectTimer);
  clearTimeout(state.skipTimer);
  state.skipArmedUntil = 0;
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
  renderTyping();
  renderGameBar();
}

function connectChat() {
  disconnectChat();
  clearMessages();
  state.status = "connecting";
  renderHint("Connecting…", { showDemo: false, showRetry: false });
  renderPeerBanner();
  updateComposerButtons();

  const ws = new WebSocket(getWsUrl());
  state.ws = ws;

  ws.addEventListener("open", () => {
    state.reconnectAttempts = 0;
    sendWs({
      t: "join",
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
      showDemo: false,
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
      renderGameBar();
      renderTyping();
      renderPeerBanner();
      renderHint("Looking for 2 strangers…", { showDemo: true, showRetry: false });
      el.matchPromo.hidden = false;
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
        kind: msg.from === state.youId ? "me" : "them",
        text: msg.m,
        handle: msg.handle,
        code: msg.code,
        accentHex: msg.accentHex,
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
        el.matchPromo.hidden = false;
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
  el.matchPromo.hidden = state.status !== "waiting" && state.status !== "ended";
}

function renderPeerBanner() {
  const banner = el.peerBanner;
  banner.innerHTML = "";

  if (state.status === "connecting") {
    banner.textContent = "Connecting to 3strangers…";
    return;
  }
  if (state.status === "waiting") {
    banner.innerHTML = `<strong>Queue open</strong> · matching up to 3 people`;
    return;
  }
  if (state.status === "error") {
    banner.textContent = "Offline — retrying connection…";
    return;
  }

  const others = state.members.filter((m) => m.id !== state.youId);
  if (others.length === 0) {
    banner.innerHTML = `<strong>Nobody else is here right now.</strong>`;
    return;
  }

  const title = document.createElement("strong");
  title.textContent = `You + ${others.length} ${others.length === 1 ? "stranger" : "strangers"}`;
  banner.appendChild(title);

  for (const peer of others) {
    const pill = document.createElement("span");
    pill.className = "peer-pill";
    pill.appendChild(makeFlagBadge(peer.code, peer.accentHex, false));
    pill.appendChild(document.createTextNode(peer.handle));
    banner.appendChild(pill);
  }

  if (state.demoMode) {
    const badge = document.createElement("span");
    badge.className = "demo-badge";
    badge.textContent = "Demo bots";
    banner.appendChild(badge);
  } else {
    const note = document.createElement("span");
    note.textContent = "· flags shuffled randomly for fun 🌍";
    banner.appendChild(note);
  }
}

function clearMessages() {
  el.messages.innerHTML = "";
}

function appendMessage({ kind, text, handle, code, accentHex }) {
  while (el.messages.children.length >= MAX_MESSAGES) {
    el.messages.removeChild(el.messages.firstChild);
  }

  const wrap = document.createElement("div");
  wrap.className = kind === "me" ? "msg msg--me" : "msg msg--them";

  if (kind === "them") {
    const meta = document.createElement("div");
    meta.className = "msg__meta";
    meta.appendChild(makeFlagBadge(code, accentHex, false));
    meta.appendChild(document.createTextNode(handle || "Stranger"));
    wrap.appendChild(meta);
  }

  const bubble = document.createElement("div");
  bubble.className = "msg__bubble";
  bubble.textContent = text;
  wrap.appendChild(bubble);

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
  sendWs({ t: "next", demo: state.demoMode });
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
  sendWs({ t: "join", demo: true, game: state.preferredGame });
});

el.retryButton.addEventListener("click", () => connectChat());
el.nextButton.addEventListener("click", () => triggerSkipOrNext());

el.composer.addEventListener("submit", (e) => {
  e.preventDefault();
  const text = el.messageInput.value.trim();
  if (!text || el.sendButton.disabled) return;

  const me = getMemberById(state.youId);
  sendWs({ t: "msg", m: text });
  sendWs({ t: "stop" });
  clearTimeout(state.typingStopTimer);

  appendMessage({
    kind: "me",
    text,
    handle: me ? me.handle : "You",
    code: me ? me.code : "us",
    accentHex: me ? me.accentHex : "#f6c445",
  });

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
    const res = await fetch("/api/sponsor-inquiry", {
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
    const res = await fetch("/api/report", {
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
    if (state.route === "/chat") {
      e.preventDefault();
      triggerSkipOrNext();
    }
  }
});

window.addEventListener("popstate", () => applyRoute(new URL(window.location.href)));

// Boot
loadBootstrapData().then(() => applyRoute(new URL(window.location.href)));
