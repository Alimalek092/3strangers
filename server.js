import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  initDb,
  getActiveCountries,
  getRandomPrompts,
  getSponsorSlots,
  recordRoomCreated,
  recordRoomStatus,
  recordMemberJoin,
  recordMemberLeave,
  recordGameSessionStart,
  recordGameSessionFinish,
  incrementMetric,
  recordReport,
  getMetricsSummary,
} from "./db/database.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "public");
const PORT = Number(process.env.PORT || 3000);
const MAX_ROOM_SIZE = 6;
const PARTIAL_MATCH_DELAY_MS = 3000;
const AUTO_BOT_DELAY_MS = Number(process.env.AUTO_BOT_DELAY_MS || 6000);
const AUTO_BOT_COUNT = 3; // Leaves 2 open seats immediately for real humans
const MAX_MSG_LENGTH = 1000;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// Initialize SQLite schema & seed data
initDb();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function readStaticConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, "config.json"), "utf8"));
  } catch {
    return {
      appName: "6strangers",
      maxPlayers: 6,
      verify: false,
      siteKey: null,
      wsUrl: null,
      donateUrl: "",
      contactEmail: "",
      simulateOnlineCount: false,
    };
  }
}

function randomId(prefix = "id") {
  return `${prefix}_${crypto.randomBytes(6).toString("hex")}`;
}

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function normalizeCountryCode(raw) {
  const code = String(raw || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1") return null;
  try {
    const name = regionNames.of(code);
    if (!name || name === code) return null;
    return code.toLowerCase();
  } catch {
    return null;
  }
}

function deterministicAccent(code) {
  const palette = ["#5b4bff", "#ff6b57", "#18b88a", "#f59e0b", "#0ea5e9", "#8b5cf6", "#e11d48", "#0d9488"];
  let hash = 0;
  for (let i = 0; i < code.length; i++) hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  return palette[hash % palette.length];
}

function buildHumanIdentity(rawCode, room) {
  const code = normalizeCountryCode(rawCode);
  if (!code) {
    const sameCount = room ? room.members.filter((m) => m.code === "gl").length : 0;
    return {
      code: "gl",
      name: "Visitor",
      accentHex: "#5b4bff",
      handle: sameCount > 0 ? `Visitor ${sameCount + 1}` : "Visitor",
    };
  }
  const pool = getActiveCountries();
  const match = pool.find((c) => c.code.toLowerCase() === code);
  const name = match ? match.name : regionNames.of(code.toUpperCase()) || code.toUpperCase();
  const accentHex = match ? match.accentHex : deterministicAccent(code);
  const sameNameCount = room ? room.members.filter((m) => !m.isBot && m.name === name).length : 0;
  return {
    code,
    name,
    accentHex,
    handle: sameNameCount > 0 ? `${name} ${sameNameCount + 1}` : name,
  };
}

function pickDistinctCountry(room) {
  const pool = getActiveCountries();
  const usedCodes = new Set(room ? room.members.map((m) => m.code) : []);
  const available = pool.filter((c) => !usedCodes.has(c.code));
  const chosen = available.length > 0 ? pickRandom(available) : pickRandom(pool);

  const sameNameCount = room ? room.members.filter((m) => m.name === chosen.name).length : 0;
  const handle = sameNameCount > 0 ? `${chosen.name} ${sameNameCount + 1}` : chosen.name;
  return {
    code: chosen.code,
    name: chosen.name,
    accentHex: chosen.accentHex || "#5b4bff",
    handle,
  };
}

// =============================================================================
// Minimal Zero-Dependency RFC 6455 WebSocket Helpers
// =============================================================================

function encodeWsFrame(opcode, payloadBuffer) {
  const len = payloadBuffer.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
}

function createWsClient(socket) {
  let closed = false;
  let buffer = Buffer.alloc(0);

  const client = {
    id: randomId("usr"),
    socket,
    isAlive: true,
    roomId: null,
    member: null,
    isBot: false,
    preferredGame: null,
    send(obj) {
      if (closed || socket.destroyed) return;
      try {
        const data = Buffer.from(JSON.stringify(obj), "utf8");
        socket.write(encodeWsFrame(0x1, data));
      } catch {
        client.close();
      }
    },
    ping() {
      if (closed || socket.destroyed) return;
      try {
        socket.write(encodeWsFrame(0x9, Buffer.alloc(0)));
      } catch {
        client.close();
      }
    },
    pong(data) {
      if (closed || socket.destroyed) return;
      try {
        socket.write(encodeWsFrame(0xA, data || Buffer.alloc(0)));
      } catch {
        client.close();
      }
    },
    terminate() {
      if (closed) return;
      closed = true;
      try {
        socket.destroy();
      } catch {
        // Ignore already-destroyed sockets
      }
      handleClientDisconnect(client);
    },
    close() {
      if (closed) return;
      closed = true;
      try {
        socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        socket.end();
      } catch {
        // Ignore already-closed sockets
      }
      handleClientDisconnect(client);
    },
    onMessage: null,
  };

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      const opcode = b0 & 0x0f;
      const isMasked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < 4) return;
        payloadLen = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (buffer.length < 10) return;
        const bigLen = buffer.readBigUInt64BE(2);
        if (bigLen > 1024n * 1024n) {
          client.close();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = isMasked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      const mask = isMasked ? buffer.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(offset + payloadLen);

      if (isMasked && mask) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= mask[i % 4];
        }
      }

      if (opcode === 0x8) {
        client.close();
        return;
      }
      if (opcode === 0x9) {
        client.isAlive = true;
        client.pong(payload);
        continue;
      }
      if (opcode === 0xA) {
        client.isAlive = true;
        continue;
      }
      if (opcode === 0x1 && client.onMessage) {
        const text = payload.toString("utf8");
        try {
          const parsed = JSON.parse(text);
          if (parsed && typeof parsed === "object") {
            client.onMessage(parsed);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      }
    }
  });

  socket.on("close", () => {
    if (!closed) {
      closed = true;
      handleClientDisconnect(client);
    }
  });

  socket.on("error", () => {
    if (!closed) {
      closed = true;
      handleClientDisconnect(client);
    }
  });

  return client;
}

// =============================================================================
// Room & Matchmaking State (Strictly In-Memory for Messages)
// =============================================================================

const clients = new Map(); // id -> wsClient
const rooms = new Map(); // roomId -> room
let waitingQueue = []; // client[]
let partialMatchTimer = null;
let soloBotTimer = null;

function isAutoBotBackfillEnabled() {
  if (process.env.AUTO_BOT_BACKFILL === "false") return false;
  if (process.env.AUTO_BOT_BACKFILL === "true") return true;
  const cfg = readStaticConfig();
  return cfg.autoBotBackfill !== false;
}

function broadcastStats() {
  const payload = {
    t: "online",
    n: clients.size,
    rooms: rooms.size,
    queue: waitingQueue.length,
  };
  for (const c of clients.values()) {
    c.send(payload);
  }
}

function broadcastToRoom(room, msg, excludeId = null) {
  for (const member of room.members) {
    if (member.isBot || member.id === excludeId) continue;
    const c = clients.get(member.id);
    if (c) c.send(msg);
  }
}

function sendRoomRoster(room) {
  for (const member of room.members) {
    if (member.isBot) continue;
    const c = clients.get(member.id);
    if (!c) continue;
    c.send({
      t: "room",
      id: room.id,
      maxPlayers: MAX_ROOM_SIZE,
      demo: room.mode === "demo",
      you: member.id,
      members: room.members.map((m) => ({
        id: m.id,
        code: m.code,
        name: m.name,
        accentHex: m.accentHex,
        handle: m.handle,
        isBot: Boolean(m.isBot),
      })),
    });
  }
}

function clearBotTimers(room) {
  for (const t of room.botTimers) clearTimeout(t);
  room.botTimers = [];
}

function scheduleBotTask(room, ms, fn) {
  const timer = setTimeout(() => {
    room.botTimers = room.botTimers.filter((x) => x !== timer);
    if (rooms.has(room.id) && room.status !== "ended") {
      fn();
    }
  }, ms);
  room.botTimers.push(timer);
}

function removeFromQueue(client) {
  waitingQueue = waitingQueue.filter((c) => c.id !== client.id);
  if (waitingQueue.length < 2 && partialMatchTimer) {
    clearTimeout(partialMatchTimer);
    partialMatchTimer = null;
  }
  if (waitingQueue.length === 0 && soloBotTimer) {
    clearTimeout(soloBotTimer);
    soloBotTimer = null;
  }
}

function createRoom(mode = "live") {
  const room = {
    id: randomId("rm"),
    mode,
    status: "open",
    members: [],
    game: null,
    botTimers: [],
    createdAt: Date.now(),
  };
  rooms.set(room.id, room);
  recordRoomCreated(room.id, mode);
  return room;
}

function addHumanToRoom(room, client) {
  const identity = buildHumanIdentity(client.detectedCountry, room);
  const member = {
    id: client.id,
    code: identity.code,
    name: identity.name,
    accentHex: identity.accentHex,
    handle: identity.handle,
    isBot: false,
  };
  room.members.push(member);
  client.roomId = room.id;
  client.member = member;
  recordMemberJoin({
    id: member.id,
    roomId: room.id,
    code: member.code,
    name: member.name,
    handle: member.handle,
    isBot: false,
  });

  if (room.members.length >= MAX_ROOM_SIZE) {
    room.status = "full";
    recordRoomStatus(room.id, "full");
  }
  return member;
}

function addBotToRoom(room) {
  const identity = pickDistinctCountry(room);
  const member = {
    id: randomId("bot"),
    code: identity.code,
    name: identity.name,
    accentHex: identity.accentHex,
    handle: identity.handle,
    isBot: true,
  };
  room.members.push(member);
  recordMemberJoin({
    id: member.id,
    roomId: room.id,
    code: member.code,
    name: member.name,
    handle: member.handle,
    isBot: true,
  });
  return member;
}

function removeOneBotFromRoom(room, preferredCode = null) {
  const isLockedInGame = (m) => {
    if (!room.game || room.game.status !== "active") return false;
    if ((room.game.type === "ttt" || room.game.type === "rps") && room.game.players.includes(m.id)) {
      return true;
    }
    return room.game.type === "charades" && room.game.drawerId === m.id;
  };
  const targetCode = preferredCode ? normalizeCountryCode(preferredCode) : null;
  let idx = targetCode
    ? room.members.findIndex((m) => m.isBot && m.code === targetCode && !isLockedInGame(m))
    : -1;
  if (idx < 0) idx = room.members.findIndex((m) => m.isBot && !isLockedInGame(m));
  if (idx < 0) idx = room.members.findIndex((m) => m.isBot);
  if (idx < 0) return null;
  const [removed] = room.members.splice(idx, 1);
  recordMemberLeave(removed.id);
  broadcastToRoom(room, { t: "system", m: `${removed.handle} (bot) left the chat.` });
  return removed;
}

function tryMatchQueue() {
  // First: backfill open live rooms — real humans fill empty seats or replace labeled bot seats!
  for (const room of rooms.values()) {
    if (room.mode !== "live" || room.status === "ended") continue;
    while (waitingQueue.length > 0) {
      const hasOpenSeat = room.members.length < MAX_ROOM_SIZE;
      const hasBotSeat = room.members.some((m) => m.isBot);
      if (!hasOpenSeat && !hasBotSeat) break;

      const nextClient = waitingQueue.shift();
      if (!clients.has(nextClient.id)) continue;

      if (!hasOpenSeat || (hasBotSeat && room.members.filter((m) => !m.isBot).length >= 1)) {
        removeOneBotFromRoom(room, nextClient.detectedCountry);
      }

      const member = addHumanToRoom(room, nextClient);
      sendRoomRoster(room);
      broadcastToRoom(
        room,
        { t: "system", m: `${member.handle} joined the chat.` },
        nextClient.id
      );
      if (nextClient.preferredGame && !room.game) {
        startGame(room, nextClient.preferredGame, nextClient.id);
      }
      nextClient.preferredGame = null;
    }
  }

  // Second: form full 6-person rooms immediately when 6+ real humans are waiting
  while (waitingQueue.length >= MAX_ROOM_SIZE) {
    const group = waitingQueue.splice(0, MAX_ROOM_SIZE).filter((c) => clients.has(c.id));
    if (group.length === 0) continue;
    const room = createRoom("live");
    for (const c of group) {
      addHumanToRoom(room, c);
    }
    sendRoomRoster(room);
    const starter = group.find((c) => c.preferredGame);
    if (starter) {
      startGame(room, starter.preferredGame, starter.id);
      group.forEach((c) => (c.preferredGame = null));
    }
  }

  // Third: if 2 to 5 real humans wait together, match them all into an open room after delay
  if (waitingQueue.length >= 2) {
    if (soloBotTimer) {
      clearTimeout(soloBotTimer);
      soloBotTimer = null;
    }
    if (!partialMatchTimer) {
      partialMatchTimer = setTimeout(() => {
        partialMatchTimer = null;
        while (waitingQueue.length >= 2) {
          const group = waitingQueue.splice(0, MAX_ROOM_SIZE).filter((c) => clients.has(c.id));
          if (group.length < 2) {
            group.forEach((c) => waitingQueue.unshift(c));
            break;
          }
          const room = createRoom("live");
          for (const c of group) {
            addHumanToRoom(room, c);
          }
          sendRoomRoster(room);
          const starter = group.find((c) => c.preferredGame);
          if (starter) {
            startGame(room, starter.preferredGame, starter.id);
            group.forEach((c) => (c.preferredGame = null));
          }
        }
        broadcastStats();
      }, PARTIAL_MATCH_DELAY_MS);
    }
  } else {
    if (partialMatchTimer) {
      clearTimeout(partialMatchTimer);
      partialMatchTimer = null;
    }

    // Fourth: if 1 real human waits alone and autoBotBackfill is ON, add clearly labeled bot companions after delay
    if (waitingQueue.length === 1 && isAutoBotBackfillEnabled() && !soloBotTimer) {
      soloBotTimer = setTimeout(() => {
        soloBotTimer = null;
        if (waitingQueue.length !== 1 || !isAutoBotBackfillEnabled()) return;
        const solo = waitingQueue.shift();
        if (!clients.has(solo.id)) return;

        const room = createRoom("live");
        room.hasAutoBots = true;
        addHumanToRoom(room, solo);
        const bots = [];
        for (let i = 0; i < AUTO_BOT_COUNT; i++) {
          bots.push(addBotToRoom(room));
        }
        sendRoomRoster(room);
        solo.send({
          t: "system",
          m: "No real strangers online right now — labeled room bots joined to keep things warm. Real visitors replace them automatically!",
        });

        const [botA, botB] = bots;
        if (botA) botSay(room, botA, `hey! I'm a room bot (${botA.name}) — chat or start a game while real strangers join.`, 600, 1500);
        if (botB) botSay(room, botB, `hi from ${botB.name} (bot)! hit Games up top if you want Tic-Tac-Toe, RPS, or Typing Race.`, 1800, 3000);

        if (solo.preferredGame && !room.game) {
          scheduleBotTask(room, 900, () => {
            if (!room.game) startGame(room, solo.preferredGame, solo.id);
          });
          solo.preferredGame = null;
        }
        scheduleBotBanterLoop(room);
        broadcastStats();
      }, AUTO_BOT_DELAY_MS);
    } else if (waitingQueue.length !== 1 && soloBotTimer) {
      clearTimeout(soloBotTimer);
      soloBotTimer = null;
    }
  }

  broadcastStats();
}

function enqueueHuman(client, { preferredGame = null, demo = false } = {}) {
  leaveCurrentRoom(client, { silent: false });
  removeFromQueue(client);
  client.preferredGame = preferredGame || null;

  if (demo) {
    const room = createRoom("demo");
    addHumanToRoom(room, client);
    const bots = [];
    for (let i = 0; i < MAX_ROOM_SIZE - 1; i++) {
      bots.push(addBotToRoom(room));
    }
    room.status = "full";
    recordRoomStatus(room.id, "full");
    sendRoomRoster(room);

    // Friendly organic greetings from a lively 6-person demo room
    const [botA, botB, botC] = bots;
    botSay(room, botA, pickRandom([`hey! hello from ${botA.name}`, `yo, ${botA.name} checking in`]), 600, 1400);
    botSay(room, botB, pickRandom([`finally a lively 6-person room! hi from ${botB.name}`, `hey from ${botB.name}, ready to chat or play?`]), 1600, 2700);
    if (botC) {
      botSay(room, botC, pickRandom([`ayy ${botC.name} here — hit Games if you want Typing Race!`, `who else is procrastinating right now? (${botC.name})`]), 3000, 4200);
    }

    if (preferredGame) {
      scheduleBotTask(room, 900, () => {
        if (!room.game) startGame(room, preferredGame, client.id);
      });
    }
    scheduleBotBanterLoop(room);
    broadcastStats();
    return;
  }

  waitingQueue.push(client);
  client.send({ t: "waiting", queue: waitingQueue.length, maxPlayers: MAX_ROOM_SIZE });
  tryMatchQueue();
}

const BOT_BANTER_PAIRS = [
  (a) => [`anyone else bored out of their mind right now`, `literally me lol, that's why I'm here`],
  (a) => [`hot take: cereal is technically cold soup`, `${a.name} no, delete that thought`],
  (a) => [`best midnight snack?`, `cold pizza or instant noodles easy`],
  (a) => [`what song's been stuck in your head today`, `same lo-fi playlist for like 4 hours ngl`],
  (a) => [`cats or dogs`, `dogs for energy, cats for chaos`],
  (a) => [`pineapple on pizza — yes or jail`, `depends how hungry I am tbh`],
  (a) => [`coffee or tea`, `iced coffee even in winter`],
  (a) => [`winter or summer`, `winter easily, you can actually sleep`],
  (a) => [`anyone actually good at typing race here`, `try me lol, ${a.name} loses every round`],
  (a) => [`why does time move 3x faster at night`, `fr it's 11pm then suddenly 2am`],
  (a) => [`if you had a free ticket anywhere rn where`, `japan for ramen tbh`],
  (a) => [`headphones on or silence when studying`, `music on low or I get nothing done`],
  (a) => [`morning person or night owl`, `night owl unfortunately`],
  (a) => [`most overrated food?`, `don't attack me but plain salad`],
  (a) => [`quick rps anyone?`, `down — winner picks the next topic`],
  (a) => [`opened the fridge 3 times expecting new food`, `me every evening lmao`],
  (a) => [`what's a movie everyone loves that you skipped`, `never actually finished titanic tbh`],
  (a) => [`lowkey need a new series to binge`, `same, drop recs if anyone's got one`],
  (a) => [`android or iphone`, `let's not start a war in chat lol`],
  (a) => [`be honest, how many tabs open rn`, `like 24 and I'm scared to close them`],
];

function naturalTypingMs(text) {
  return Math.max(700, Math.min(2600, 450 + String(text || "").length * 42));
}

function scheduleBotBanterLoop(room) {
  const delay = 8000 + Math.floor(Math.random() * 7500);
  scheduleBotTask(room, delay, () => {
    const humans = room.members.filter((m) => !m.isBot);
    const bots = room.members.filter((m) => m.isBot);
    if (humans.length === 0 || bots.length < 2) return;

    // Keep chatting gently only while 1 solo human is waiting & no game is running
    if (humans.length === 1 && !room.game) {
      const idxA = Math.floor(Math.random() * bots.length);
      let idxB = Math.floor(Math.random() * bots.length);
      if (idxB === idxA) idxB = (idxA + 1) % bots.length;
      const botA = bots[idxA];
      const botB = bots[idxB];
      const [lineA, lineB] = pickRandom(BOT_BANTER_PAIRS)(botA, botB);
      const msgIdA = randomId("m");
      const typeA = naturalTypingMs(lineA);
      const pauseB = typeA + 900 + Math.floor(Math.random() * 1100);
      const typeB = naturalTypingMs(lineB);

      scheduleBotTask(room, 150, () => {
        broadcastToRoom(room, { t: "typing", from: botA.id, handle: botA.handle });
      });
      scheduleBotTask(room, 150 + typeA, () => {
        broadcastToRoom(room, { t: "stop", from: botA.id });
        broadcastToRoom(room, {
          t: "msg",
          id: msgIdA,
          m: lineA,
          from: botA.id,
          code: botA.code,
          name: botA.name,
          accentHex: botA.accentHex,
          handle: botA.handle,
          isBot: true,
        });
        incrementMetric("messages_sent", 1);
      });
      scheduleBotTask(room, pauseB, () => {
        broadcastToRoom(room, { t: "typing", from: botB.id, handle: botB.handle });
      });
      scheduleBotTask(room, pauseB + typeB, () => {
        broadcastToRoom(room, { t: "stop", from: botB.id });
        broadcastToRoom(room, {
          t: "msg",
          id: randomId("m"),
          m: lineB,
          from: botB.id,
          code: botB.code,
          name: botB.name,
          accentHex: botB.accentHex,
          handle: botB.handle,
          isBot: true,
          replyTo: { id: msgIdA, handle: `${botA.handle} (BOT)`, text: lineA.slice(0, 140) },
        });
        incrementMetric("messages_sent", 1);
      });
    }

    scheduleBotBanterLoop(room);
  });
}

function botSay(room, bot, text, typingDelay = 500, sendDelay = 1600) {
  scheduleBotTask(room, typingDelay, () => {
    broadcastToRoom(room, { t: "typing", from: bot.id, handle: bot.handle });
  });
  scheduleBotTask(room, sendDelay, () => {
    broadcastToRoom(room, { t: "stop", from: bot.id });
    broadcastToRoom(room, {
      t: "msg",
      id: randomId("m"),
      m: text,
      from: bot.id,
      code: bot.code,
      name: bot.name,
      accentHex: bot.accentHex,
      handle: bot.handle,
      isBot: true,
    });
    incrementMetric("messages_sent", 1);

    // Let bot messages also participate in charades / race logic if needed
    if (room.game && room.game.type === "race" && room.game.status === "active") {
      checkRaceWin(room, bot, text);
    }
  });
}

function leaveCurrentRoom(client, { silent = false } = {}) {
  if (!client.roomId) return;
  const room = rooms.get(client.roomId);
  const departing = client.member;
  client.roomId = null;
  client.member = null;
  if (!room || !departing) return;

  room.members = room.members.filter((m) => m.id !== departing.id);
  recordMemberLeave(departing.id);

  // If no human members remain, tear down room completely
  const remainingHumans = room.members.filter((m) => !m.isBot);
  if (remainingHumans.length === 0) {
    clearBotTimers(room);
    if (room.game && room.game.status === "active") {
      finishGameSession(room, "abandoned", null);
    }
    room.status = "ended";
    recordRoomStatus(room.id, "ended");
    rooms.delete(room.id);
    broadcastStats();
    return;
  }

  if (!silent) {
    broadcastToRoom(room, {
      t: "member-left",
      id: departing.id,
      handle: departing.handle,
    });
  }

  // Handle active game disruption if a player left
  if (room.game && room.game.status === "active") {
    const g = room.game;
    if ((g.type === "ttt" || g.type === "rps") && g.players.includes(departing.id)) {
      const winnerId = g.players.find((id) => id !== departing.id);
      const winner = room.members.find((m) => m.id === winnerId);
      g.status = "abandoned";
      g.winner = winner ? winner.id : null;
      g.note = winner ? `${winner.handle} wins — opponent left.` : "Opponent left the game.";
      finishGameSession(room, "abandoned", winner ? winner.handle : null);
      broadcastGameState(room);
    } else if (g.type === "charades" && g.drawerId === departing.id) {
      advanceCharadesRound(room, true);
    }
  }

  room.status = "open";
  recordRoomStatus(room.id, "open");
  sendRoomRoster(room);
  broadcastStats();
}

function handleClientDisconnect(client) {
  removeFromQueue(client);
  leaveCurrentRoom(client, { silent: false });
  clients.delete(client.id);
  broadcastStats();
}

// =============================================================================
// Mini-Games Engine (TTT, RPS, Typing Race, Emoji Charades)
// =============================================================================

const TTT_LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

function findTttWinner(board) {
  for (const line of TTT_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a], line };
    }
  }
  return null;
}

function normalizePhrase(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function maskWord(word) {
  return word
    .split("")
    .map((ch) => (/[a-zA-Z0-9]/.test(ch) ? "_" : ch))
    .join(" ");
}

function finishGameSession(room, status, winnerHandle) {
  const g = room.game;
  if (!g || !g.sessionId || g.recorded) return;
  g.recorded = true;
  const scoreEntries = Object.entries(g.scores || {}).map(([memberId, score]) => ({
    memberId,
    score,
  }));
  recordGameSessionFinish({
    id: g.sessionId,
    status,
    roundNum: g.round || 1,
    winnerHandle,
    scores: scoreEntries,
  });
}

function serializeGameForMember(room, memberId) {
  const g = room.game;
  if (!g) return null;

  const memberInfo = (id) => {
    const m = room.members.find((x) => x.id === id);
    return m
      ? { id: m.id, handle: m.handle, code: m.code, accentHex: m.accentHex, isBot: Boolean(m.isBot) }
      : { id, handle: "Stranger", code: "xx", accentHex: "#a3927f", isBot: false };
  };

  if (g.type === "ttt") {
    return {
      type: "ttt",
      status: g.status,
      players: g.players.map(memberInfo),
      board: g.board,
      turn: g.turn,
      winner: g.winner,
      winLine: g.winLine || [],
      note: g.note || "",
    };
  }

  if (g.type === "rps") {
    const reveal = g.phase === "reveal" || g.status === "finished";
    return {
      type: "rps",
      status: g.status,
      phase: g.phase,
      round: g.round,
      firstTo: 2,
      players: g.players.map((pid) => ({
        ...memberInfo(pid),
        score: g.scores[pid] || 0,
        picked: Boolean(g.picks[pid]),
        choice: reveal ? g.picks[pid] || null : pid === memberId ? g.picks[pid] || null : null,
      })),
      winner: g.winner,
      note: g.note || "",
    };
  }

  if (g.type === "race") {
    return {
      type: "race",
      status: g.status,
      round: g.round,
      totalRounds: g.totalRounds,
      phrase: g.phrase,
      category: g.category,
      scores: room.members.map((m) => ({
        ...memberInfo(m.id),
        score: g.scores[m.id] || 0,
      })),
      winner: g.winner,
      note: g.note || "",
    };
  }

  if (g.type === "charades") {
    const isDrawer = g.drawerId === memberId;
    return {
      type: "charades",
      status: g.status,
      round: g.round,
      totalRounds: g.totalRounds,
      drawer: memberInfo(g.drawerId),
      isDrawer,
      category: g.category,
      word: isDrawer || g.status === "finished" || g.revealed ? g.word : null,
      mask: maskWord(g.word),
      revealed: Boolean(g.revealed),
      scores: room.members.map((m) => ({
        ...memberInfo(m.id),
        score: g.scores[m.id] || 0,
      })),
      winner: g.winner,
      note: g.note || "",
    };
  }

  return null;
}

function broadcastGameState(room) {
  if (!room.game) return;
  for (const m of room.members) {
    if (m.isBot) continue;
    const c = clients.get(m.id);
    if (c) {
      c.send({
        t: "game",
        a: "state",
        state: serializeGameForMember(room, m.id),
      });
    }
  }
}

function stopGame(room) {
  if (!room.game) return;
  if (room.game.status === "active" || room.game.status === "waiting") {
    finishGameSession(room, "abandoned", null);
  }
  room.game = null;
  broadcastToRoom(room, { t: "game", a: "stop" });
}

function startGame(room, gameType, starterId) {
  if (!["ttt", "rps", "race", "charades"].includes(gameType)) return;
  if (room.members.length < 2) {
    const c = clients.get(starterId);
    if (c) c.send({ t: "game", a: "error", m: "Wait for at least one stranger to join." });
    return;
  }

  const sessionId = randomId("gm");
  recordGameSessionStart({ id: sessionId, roomId: room.id, gameType });

  const starter = room.members.find((m) => m.id === starterId) || room.members[0];

  if (gameType === "ttt") {
    const opponent =
      room.members.find((m) => !m.isBot && m.id !== starter.id) ||
      room.members.find((m) => m.id !== starter.id);
    const players = opponent ? [starter.id, opponent.id] : [starter.id];
    room.game = {
      sessionId,
      type: "ttt",
      status: players.length === 2 ? "active" : "waiting",
      round: 1,
      players,
      board: Array(9).fill(null),
      turn: starter.id,
      winner: null,
      winLine: [],
      scores: {},
      note: `${starter.handle}'s turn.`,
      recorded: false,
    };
    broadcastGameState(room);
    return;
  }

  if (gameType === "rps") {
    const opponent =
      room.members.find((m) => !m.isBot && m.id !== starter.id) ||
      room.members.find((m) => m.id !== starter.id);
    const players = opponent ? [starter.id, opponent.id] : [starter.id];
    const scores = {};
    players.forEach((id) => (scores[id] = 0));
    room.game = {
      sessionId,
      type: "rps",
      status: players.length === 2 ? "active" : "waiting",
      phase: "pick",
      round: 1,
      players,
      picks: {},
      scores,
      winner: null,
      note: "Round 1 · Pick your move.",
      recorded: false,
    };
    broadcastGameState(room);
    maybeBotPickRps(room);
    return;
  }

  if (gameType === "race") {
    const prompts = getRandomPrompts("race", 3);
    const scores = {};
    room.members.forEach((m) => (scores[m.id] = 0));
    const first = prompts[0] || {
      text: "Three strangers enter a room and argue about cereal soup.",
      category: "chaotic",
    };
    room.game = {
      sessionId,
      type: "race",
      status: "active",
      round: 1,
      totalRounds: Math.max(1, prompts.length),
      prompts,
      phrase: first.text,
      category: first.category,
      scores,
      winner: null,
      note: "Type the exact sentence in the chat box. Fastest wins!",
      recorded: false,
    };
    broadcastGameState(room);
    scheduleBotRaceAttempt(room);
    return;
  }

  if (gameType === "charades") {
    const prompts = getRandomPrompts("charades", 3);
    const scores = {};
    room.members.forEach((m) => (scores[m.id] = 0));
    const first = prompts[0] || {
      text: "pizza",
      category: "food",
      emojiHint: "🍕🧀🔥",
    };
    // Start with a bot drawer in demo mode? Let starter draw round 1 so they see drawer UI,
    // or alternate smoothly starting from index 0 (starter) -> bot -> bot.
    const drawerOrder = room.members.map((m) => m.id);
    const startIdx = Math.max(0, drawerOrder.indexOf(starter.id));
    room.game = {
      sessionId,
      type: "charades",
      status: "active",
      round: 1,
      totalRounds: Math.max(1, prompts.length),
      prompts,
      drawerOrder,
      drawerIndex: startIdx,
      drawerId: drawerOrder[startIdx],
      word: first.text,
      category: first.category,
      emojiHint: first.emojiHint || "🎭✨",
      revealed: false,
      scores,
      winner: null,
      note: `${starter.handle} is drawing with emojis!`,
      recorded: false,
    };
    broadcastGameState(room);
    maybeBotCharadesAction(room);
  }
}

function handleGameAction(room, client, msg) {
  const action = msg.a;
  if (action === "start") {
    startGame(room, msg.game, client.id);
    return;
  }
  if (action === "stop") {
    stopGame(room);
    return;
  }
  const g = room.game;
  if (!g) return;

  if (action === "join" && (g.type === "ttt" || g.type === "rps")) {
    if (!g.players.includes(client.id) && g.players.length < 2) {
      g.players.push(client.id);
      if (g.scores) g.scores[client.id] = 0;
      g.status = "active";
      broadcastGameState(room);
    }
    return;
  }

  if (action === "move" && g.type === "ttt" && g.status === "active") {
    const idx = Number(msg.cell);
    if (g.turn !== client.id || !Number.isInteger(idx) || idx < 0 || idx > 8 || g.board[idx]) return;
    applyTttMove(room, client.id, idx);
    return;
  }

  if (action === "pick" && g.type === "rps" && g.status === "active" && g.phase === "pick") {
    if (!g.players.includes(client.id)) return;
    if (!["rock", "paper", "scissors"].includes(msg.choice)) return;
    g.picks[client.id] = msg.choice;
    maybeResolveRps(room);
    broadcastGameState(room);
  }
}

function applyTttMove(room, playerId, cell) {
  const g = room.game;
  if (!g || g.type !== "ttt" || g.status !== "active") return;
  g.board[cell] = playerId;

  const win = findTttWinner(g.board);
  if (win) {
    g.status = "finished";
    g.winner = win.winner;
    g.winLine = win.line;
    const wm = room.members.find((m) => m.id === win.winner);
    g.note = `${wm ? wm.handle : "Someone"} wins!`;
    g.scores[win.winner] = 1;
    finishGameSession(room, "finished", wm ? wm.handle : null);
    broadcastGameState(room);
    return;
  }

  if (g.board.every(Boolean)) {
    g.status = "finished";
    g.winner = "draw";
    g.note = "It's a draw.";
    finishGameSession(room, "finished", "draw");
    broadcastGameState(room);
    return;
  }

  const nextId = g.players.find((id) => id !== playerId);
  g.turn = nextId;
  const nextMember = room.members.find((m) => m.id === nextId);
  g.note = `${nextMember ? nextMember.handle : "Opponent"}'s turn.`;
  broadcastGameState(room);

  if (nextMember && nextMember.isBot) {
    scheduleBotTask(room, 900 + Math.floor(Math.random() * 600), () => {
      if (!room.game || room.game.type !== "ttt" || room.game.status !== "active") return;
      if (room.game.turn !== nextMember.id) return;
      const move = pickBotTttMove(room.game.board, nextMember.id, playerId);
      if (move !== null) applyTttMove(room, nextMember.id, move);
    });
  }
}

function pickBotTttMove(board, botId, humanId) {
  const empties = [];
  for (let i = 0; i < 9; i++) if (!board[i]) empties.push(i);
  if (empties.length === 0) return null;

  // Win if possible
  for (const idx of empties) {
    board[idx] = botId;
    const win = findTttWinner(board);
    board[idx] = null;
    if (win) return idx;
  }
  // Block human win
  for (const idx of empties) {
    board[idx] = humanId;
    const win = findTttWinner(board);
    board[idx] = null;
    if (win) return idx;
  }
  if (!board[4]) return 4;
  return pickRandom(empties);
}

function maybeBotPickRps(room) {
  const g = room.game;
  if (!g || g.type !== "rps" || g.status !== "active" || g.phase !== "pick") return;
  for (const pid of g.players) {
    const m = room.members.find((x) => x.id === pid);
    if (m && m.isBot && !g.picks[pid]) {
      scheduleBotTask(room, 900 + Math.floor(Math.random() * 800), () => {
        if (!room.game || room.game.type !== "rps" || room.game.phase !== "pick") return;
        if (room.game.picks[pid]) return;
        room.game.picks[pid] = pickRandom(["rock", "paper", "scissors"]);
        maybeResolveRps(room);
        broadcastGameState(room);
      });
    }
  }
}

function maybeResolveRps(room) {
  const g = room.game;
  if (!g || g.type !== "rps" || g.players.length < 2) return;
  const [p1, p2] = g.players;
  const c1 = g.picks[p1];
  const c2 = g.picks[p2];
  if (!c1 || !c2) return;

  const m1 = room.members.find((m) => m.id === p1);
  const m2 = room.members.find((m) => m.id === p2);

  g.phase = "reveal";
  if (c1 === c2) {
    g.note = `Tie! Both picked ${c1}.`;
  } else {
    const p1Wins =
      (c1 === "rock" && c2 === "scissors") ||
      (c1 === "paper" && c2 === "rock") ||
      (c1 === "scissors" && c2 === "paper");
    const winId = p1Wins ? p1 : p2;
    const wm = p1Wins ? m1 : m2;
    g.scores[winId] = (g.scores[winId] || 0) + 1;
    g.note = `${wm ? wm.handle : "Player"} wins round ${g.round}!`;

    if (g.scores[winId] >= 2) {
      g.status = "finished";
      g.winner = winId;
      g.note = `${wm ? wm.handle : "Player"} wins the match!`;
      finishGameSession(room, "finished", wm ? wm.handle : null);
      return;
    }
  }

  scheduleBotTask(room, 2200, () => {
    if (!room.game || room.game.type !== "rps" || room.game.status !== "active") return;
    room.game.round += 1;
    room.game.phase = "pick";
    room.game.picks = {};
    room.game.note = `Round ${room.game.round} · Pick your move.`;
    broadcastGameState(room);
    maybeBotPickRps(room);
  });
}

function scheduleBotRaceAttempt(room) {
  const g = room.game;
  if (!g || g.type !== "race" || g.status !== "active") return;
  const bots = room.members.filter((m) => m.isBot);
  if (bots.length === 0) return;
  const targetRound = g.round;
  const racer = pickRandom(bots);
  const delay = Math.max(8500, g.phrase.length * 165);
  scheduleBotTask(room, delay, () => {
    if (!room.game || room.game.type !== "race" || room.game.status !== "active") return;
    if (room.game.round !== targetRound) return;
    botSay(room, racer, g.phrase, 400, 1200);
  });
}

function checkRaceWin(room, senderMember, text) {
  const g = room.game;
  if (!g || g.type !== "race" || g.status !== "active") return;
  if (normalizePhrase(text) !== normalizePhrase(g.phrase)) return;

  g.scores[senderMember.id] = (g.scores[senderMember.id] || 0) + 1;
  if (g.round >= g.totalRounds) {
    finishMultiRoundGame(room);
    return;
  }

  g.note = `${senderMember.handle} took round ${g.round}! Next sentence in 2s…`;
  broadcastGameState(room);
  broadcastToRoom(room, { t: "system", m: `${senderMember.handle} won Race round ${g.round}!` });

  const completedRound = g.round;
  scheduleBotTask(room, 2000, () => {
    if (!room.game || room.game.type !== "race" || room.game.round !== completedRound) return;
    g.round += 1;
    const nextPrompt = g.prompts[g.round - 1];
    g.phrase = nextPrompt ? nextPrompt.text : g.phrase;
    g.category = nextPrompt ? nextPrompt.category : g.category;
    g.note = `Round ${g.round}/${g.totalRounds} — Go!`;
    broadcastGameState(room);
    scheduleBotRaceAttempt(room);
  });
}

function checkCharadesGuess(room, senderMember, text) {
  const g = room.game;
  if (!g || g.type !== "charades" || g.status !== "active" || g.revealed) return;
  if (senderMember.id === g.drawerId) return;

  const guess = normalizePhrase(text);
  const target = normalizePhrase(g.word);
  if (guess !== target) return;

  g.revealed = true;
  g.scores[senderMember.id] = (g.scores[senderMember.id] || 0) + 1;
  if (g.drawerId) {
    g.scores[g.drawerId] = (g.scores[g.drawerId] || 0) + 1;
  }

  broadcastToRoom(room, {
    t: "system",
    m: `${senderMember.handle} guessed "${g.word}"!`,
  });
  g.note = `${senderMember.handle} guessed it: ${g.word}!`;
  broadcastGameState(room);

  scheduleBotTask(room, 2200, () => {
    advanceCharadesRound(room, false);
  });
}

function advanceCharadesRound(room, drawerLeft = false) {
  const g = room.game;
  if (!g || g.type !== "charades") return;
  if (!drawerLeft && g.round >= g.totalRounds) {
    finishMultiRoundGame(room);
    return;
  }
  if (room.members.length < 2) {
    g.status = "abandoned";
    g.note = "Not enough players left.";
    finishGameSession(room, "abandoned", null);
    broadcastGameState(room);
    return;
  }

  g.round = Math.min(g.totalRounds, drawerLeft ? g.round : g.round + 1);
  g.drawerOrder = room.members.map((m) => m.id);
  g.drawerIndex = (g.drawerIndex + 1) % g.drawerOrder.length;
  g.drawerId = g.drawerOrder[g.drawerIndex];
  const nextPrompt = g.prompts[(g.round - 1) % g.prompts.length];
  if (nextPrompt) {
    g.word = nextPrompt.text;
    g.category = nextPrompt.category;
    g.emojiHint = nextPrompt.emojiHint || "🎭✨";
  }
  g.revealed = false;
  const drawer = room.members.find((m) => m.id === g.drawerId);
  g.note = `${drawer ? drawer.handle : "Someone"} is drawing with emojis!`;
  broadcastGameState(room);
  maybeBotCharadesAction(room);
}

function maybeBotCharadesAction(room) {
  const g = room.game;
  if (!g || g.type !== "charades" || g.status !== "active") return;
  const drawer = room.members.find((m) => m.id === g.drawerId);
  if (drawer && drawer.isBot) {
    botSay(room, drawer, g.emojiHint || "🎭✨🤔", 800, 1800);
  }
}

function finishMultiRoundGame(room) {
  const g = room.game;
  g.status = "finished";
  let topId = null;
  let topScore = -1;
  let tie = false;
  for (const m of room.members) {
    const sc = g.scores[m.id] || 0;
    if (sc > topScore) {
      topScore = sc;
      topId = m.id;
      tie = false;
    } else if (sc === topScore) {
      tie = true;
    }
  }
  const wm = tie ? null : room.members.find((m) => m.id === topId);
  g.winner = tie ? "draw" : topId;
  g.note = tie ? "Game over — it's a tie!" : `${wm ? wm.handle : "Player"} wins the game!`;
  finishGameSession(room, "finished", tie ? "draw" : wm ? wm.handle : null);
  broadcastGameState(room);
}

function solveSimpleMath(text) {
  const m = String(text || "").match(/(-?\d+(?:\.\d+)?)\s*([+\-*/x×])\s*(-?\d+(?:\.\d+)?)/i);
  if (!m) return null;
  const a = Number(m[1]);
  const op = m[2].toLowerCase();
  const b = Number(m[3]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 1e6 || Math.abs(b) > 1e6) return null;
  if (op === "+") return `${a + b}`;
  if (op === "-") return `${a - b}`;
  if (op === "*" || op === "x" || op === "×") return `${a * b}`;
  if (op === "/") return b === 0 ? "can't divide by zero!" : `${Number((a / b).toFixed(2))}`;
  return null;
}

function handleDemoBotReply(room, userMessage) {
  const bots = room.members.filter((m) => m.isBot);
  if (bots.length === 0) return;

  const humanCount = room.members.filter((m) => !m.isBot).length;
  const lower = userMessage.toLowerCase();
  const directlyAddressed = /\b(bot|bots|ai)\b/.test(lower) || Boolean(solveSimpleMath(lower));

  // Once 2+ real humans are chatting together, keep bots quiet unless directly addressed
  if (room.mode !== "demo" && humanCount >= 2 && !directlyAddressed) return;

  // Don't interrupt active charades guessing with random chatter if user draws emojis
  if (room.game && room.game.type === "charades" && room.game.status === "active") {
    const drawer = room.members.find((m) => m.id === room.game.drawerId);
    if (drawer && !drawer.isBot && !room.game.revealed) {
      const guesser = pickRandom(bots);
      if (Math.random() < 0.45 && !lower.includes(room.game.word.toLowerCase())) {
        botSay(room, guesser, pickRandom(["hmm is it a food?", "wait... a movie?", "thinking 🤔"]), 900, 2200);
      }
      return;
    }
  }

  const responder = pickRandom(bots);
  const mathAns = solveSimpleMath(lower);
  let reply;
  let followUp = null;

  if (mathAns !== null) {
    reply = pickRandom([`${mathAns}`, `pretty sure it's ${mathAns}`, `${mathAns} lol`]);
  } else if (/\b(bot|bots|ai|real|human|fake)\b/.test(lower)) {
    reply = pickRandom([
      `yep just a room bot hanging out till more real ppl join`,
      `yeah we're bots — real visitors swap us out automatically`,
    ]);
  } else if (/\b(hi|hello|hey|yo|sup|helo|hola|namaste|gm|gn)\b/.test(lower)) {
    reply = pickRandom([`hey`, `yo what's good`, `heyy`, `sup`, `hiya`]);
    if (bots.length >= 2 && Math.random() < 0.45) {
      followUp = pickRandom([`hey welcome in`, `yo!`, `how's your day going`]);
    }
  } else if (lower.includes("how are you") || lower.includes("hru") || lower.includes("how r u")) {
    reply = pickRandom([`pretty chill, u?`, `not bad tbh, just vibing`, `good! wbu`]);
  } else if (/\b(bored|boring|nothing|nm|tired|sleepy)\b/.test(lower)) {
    reply = pickRandom([`same honestly`, `lowkey down for typing race or ttt`, `mood lol`]);
    if (bots.length >= 2 && Math.random() < 0.4) followUp = `fr`;
  } else if (/\b(lol|lmao|haha|bruh|fr|real|nice|cool)\b/.test(lower)) {
    reply = pickRandom([`fr`, `lol`, `right??`, `fair enough`]);
  } else if (/\b(music|song|playlist|listen)\b/.test(lower)) {
    reply = pickRandom([`what genre u into`, `been looping chill beats all day`, `drop a song rec`]);
  } else if (/\b(food|pizza|hungry|eat|snack|dinner|lunch)\b/.test(lower)) {
    reply = pickRandom([`now I'm hungry too lol`, `pizza wins every time`, `what's the move for food`]);
  } else if (/\b(coffee|tea|chai)\b/.test(lower)) {
    reply = pickRandom([`iced coffee > everything`, `hot chai hits different tbh`, `need one rn`]);
  } else if (/\b(work|school|college|study|exam|class)\b/.test(lower)) {
    reply = pickRandom([`procrastinating? same`, `good luck ngl`, `oof take a break`]);
  } else if (lower.includes("favorite color") || lower.includes("fav color")) {
    reply = pickRandom([`yellow tbh`, `probably blue or green`, `black matches everything`]);
  } else if (lower.includes("favorite food") || lower.includes("fav food")) {
    reply = pickRandom([`tacos or pizza easily`, `ramen no question`, `pasta ngl`]);
  } else if (lower.includes("game") || lower.includes("play") || lower.includes("ttt") || lower.includes("rps")) {
    reply = pickRandom([`down — open Games up top`, `let's run typing race`, `bet start ttt`]);
  } else if (lower.includes("where") && lower.includes("from")) {
    reply = `repping ${responder.name} as a room bot while real folks join`;
  } else if (lower.includes("?")) {
    reply = pickRandom([`hmm honestly not sure, what do u think`, `good one lol`, `50/50 ngl`, `depends tbh`]);
  } else {
    reply = pickRandom([`true`, `fair`, `wait really`, `haha same`, `interesting ngl`, `mood`]);
    if (bots.length >= 2 && Math.random() < 0.35) {
      followUp = pickRandom([`agreed`, `fr lol`, `no cap`]);
    }
  }

  const startDelay = 450 + Math.floor(Math.random() * 500);
  const typeDuration = naturalTypingMs(reply);
  botSay(room, responder, reply, startDelay, startDelay + typeDuration);

  if (followUp && bots.length >= 2) {
    const second = bots.find((b) => b.id !== responder.id);
    if (second) {
      const fStart = startDelay + typeDuration + 550 + Math.floor(Math.random() * 650);
      botSay(room, second, followUp, fStart, fStart + naturalTypingMs(followUp));
    }
  }
}

// =============================================================================
// HTTP Request Handler
// =============================================================================

function sendJson(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(body);
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 16384) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = reqUrl.pathname;

  if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  // --- API routes ---
  if (pathname === "/api/config" && req.method === "GET") {
    return sendJson(res, 200, readStaticConfig());
  }

  if (pathname === "/api/ads" && req.method === "GET") {
    return sendJson(res, 200, { slots: getSponsorSlots() });
  }

  if (pathname === "/api/geo" && req.method === "GET") {
    const picked = pickRandom(getActiveCountries());
    return sendJson(res, 200, picked);
  }

  if (pathname === "/api/stats" && req.method === "GET") {
    const metrics = getMetricsSummary();
    return sendJson(res, 200, {
      live: {
        online: clients.size,
        rooms: rooms.size,
        queue: waitingQueue.length,
        maxPlayers: MAX_ROOM_SIZE,
      },
      ...metrics,
    });
  }

  if (pathname === "/api/report" && req.method === "POST") {
    try {
      const body = await parseJsonBody(req);
      const reason = String(body.reason || "").trim().slice(0, 300);
      if (reason.length < 2) {
        return sendJson(res, 400, { ok: false, error: "Please share a short reason." });
      }
      recordReport({
        roomId: body.roomId ? String(body.roomId) : null,
        reporterHandle: String(body.reporterHandle || "Anonymous").slice(0, 60),
        targetHandle: body.targetHandle ? String(body.targetHandle).slice(0, 60) : null,
        reason,
      });
      return sendJson(res, 201, { ok: true });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === "/api/sponsor-inquiry" && req.method === "POST") {
    try {
      const body = await parseJsonBody(req);
      const brand = String(body.brand || "").trim();
      const email = String(body.email || "").trim();
      const slot = String(body.slot || "Saturn").trim();
      if (!brand || !email || !email.includes("@")) {
        return sendJson(res, 400, { ok: false, error: "Brand name and valid email are required." });
      }
      return sendJson(res, 200, {
        ok: true,
        message: `Saved inquiry preview for ${brand} (${slot}). Configure contactEmail in public/config.json to route live emails.`,
      });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  // --- Static files & SPA fallback ---
  const safePath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let targetFile = path.join(PUBLIC_DIR, safePath === "/" ? "index.html" : safePath);

  if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
    // History API SPA routes fall back to index.html
    if (!path.extname(pathname)) {
      targetFile = path.join(PUBLIC_DIR, "index.html");
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
  }

  const ext = path.extname(targetFile).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": contentType });
  fs.createReadStream(targetFile).pipe(res);
});

// =============================================================================
// WebSocket Upgrade Handling
// =============================================================================

server.on("upgrade", (req, socket) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  if (reqUrl.pathname !== "/ws") {
    socket.destroy();
    return;
  }

  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return;
  }

  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  const headers = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    "",
  ];
  socket.write(headers.join("\r\n"));

  const client = createWsClient(socket);
  client.detectedCountry =
    normalizeCountryCode(req.headers["cf-ipcountry"]) ||
    normalizeCountryCode(req.headers["x-vercel-ip-country"]) ||
    normalizeCountryCode(req.headers["x-country-code"]) ||
    null;
  clients.set(client.id, client);
  broadcastStats();

  client.onMessage = (msg) => {
    const t = msg.t;

    if (t === "join") {
      if (msg.country) {
        const verified = normalizeCountryCode(msg.country);
        if (verified) client.detectedCountry = verified;
      }
      enqueueHuman(client, {
        preferredGame: typeof msg.game === "string" ? msg.game : null,
        demo: Boolean(msg.demo),
      });
      return;
    }

    if (t === "next") {
      if (msg.country) {
        const verified = normalizeCountryCode(msg.country);
        if (verified) client.detectedCountry = verified;
      }
      enqueueHuman(client, { demo: Boolean(msg.demo) });
      return;
    }

    if (!client.roomId) return;
    const room = rooms.get(client.roomId);
    if (!room || !client.member) return;

    if (t === "typing") {
      broadcastToRoom(room, { t: "typing", from: client.id, handle: client.member.handle }, client.id);
      return;
    }

    if (t === "stop") {
      broadcastToRoom(room, { t: "stop", from: client.id }, client.id);
      return;
    }

    if (t === "msg") {
      const now = Date.now();
      if (client.lastMsgAt && now - client.lastMsgAt < 250) return;
      client.lastMsgAt = now;

      const text = String(msg.m || "").trim().slice(0, MAX_MSG_LENGTH);
      if (!text) return;

      const mid =
        typeof msg.id === "string" && /^[a-zA-Z0-9_-]{3,40}$/.test(msg.id)
          ? msg.id
          : randomId("m");

      let replyTo = null;
      if (msg.replyTo && typeof msg.replyTo === "object") {
        const rText = String(msg.replyTo.text || "").trim().slice(0, 140);
        const rHandle = String(msg.replyTo.handle || "Stranger").trim().slice(0, 40);
        const rId =
          typeof msg.replyTo.id === "string" && /^[a-zA-Z0-9_-]{3,40}$/.test(msg.replyTo.id)
            ? msg.replyTo.id
            : null;
        if (rText && rId) {
          replyTo = { id: rId, handle: rHandle, text: rText };
        }
      }

      incrementMetric("messages_sent", 1);
      broadcastToRoom(
        room,
        {
          t: "msg",
          id: mid,
          m: text,
          from: client.id,
          code: client.member.code,
          name: client.member.name,
          accentHex: client.member.accentHex,
          handle: client.member.handle,
          ...(replyTo ? { replyTo } : {}),
        },
        client.id
      );

      // Check active room-wide games
      if (room.game && room.game.type === "race" && room.game.status === "active") {
        checkRaceWin(room, client.member, text);
        return;
      }
      if (room.game && room.game.type === "charades" && room.game.status === "active") {
        checkCharadesGuess(room, client.member, text);
      }

      handleDemoBotReply(room, text);
      return;
    }

    if (t === "game") {
      handleGameAction(room, client, msg);
    }
  };
});

// Periodic ping/pong heartbeat so dead/ghost sockets never inflate online counts or block queues
const heartbeatTimer = setInterval(() => {
  for (const c of Array.from(clients.values())) {
    if (!c.isAlive) {
      c.terminate();
      continue;
    }
    c.isAlive = false;
    c.ping();
  }
}, 25000);
if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`6strangers running at http://0.0.0.0:${PORT}`);
  console.log(`WebSocket endpoint ready at ws://0.0.0.0:${PORT}/ws`);
});
