'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = Math.min(100, Number(process.env.MAX_PLAYERS) || 100); // per room (one of the 100 cards each)
const IDLE_MS = 10 * 60 * 1000; // empty rooms are deleted after this long
const STAKES = [10, 20, 50, 100]; // table stakes in ETB
const LOBBY_MS = 30 * 1000; // public table: countdown once 2+ players are seated
const CALL_MS = 4 * 1000;   // public table: time between numbers
const RESET_MS = 12 * 1000; // public table: pause after a win before the next round

const app = express();
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 20000, pingTimeout: 20000 });

// Render pings this to know the service is up
app.get('/healthz', (_req, res) => res.send('ok'));

// Serve the game page from public/index.html, or from index.html next to this file
const PAGE = [path.join(__dirname, 'public', 'index.html'), path.join(__dirname, 'index.html')].find((f) => fs.existsSync(f));
app.get('/', (_req, res) => (PAGE ? res.sendFile(PAGE) : res.status(500).send('index.html not found')));

app.use(express.static(path.join(__dirname, 'public')));

/* ---------- helpers ---------- */

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// Every row, column and both diagonals of a 5x5 card (indexes 0-24, row-major)
const LINES = [];
for (let i = 0; i < 5; i++) {
  LINES.push([0, 1, 2, 3, 4].map((c) => i * 5 + c));
  LINES.push([0, 1, 2, 3, 4].map((r) => r * 5 + i));
}
LINES.push([0, 6, 12, 18, 24], [4, 8, 12, 16, 20]);

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// 100 fixed cards, the same for every table, so "card 36" is always the same card.
// B 1-15, I 16-30, N 31-45, G 46-60, O 61-75. Center square (index 12) is free = 0.
function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededCard(seed) {
  const rnd = mulberry32(seed * 7919 + 13);
  const cols = [0, 1, 2, 3, 4].map((c) => {
    const nums = Array.from({ length: 15 }, (_, i) => c * 15 + i + 1);
    for (let i = nums.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [nums[i], nums[j]] = [nums[j], nums[i]];
    }
    return nums.slice(0, 5);
  });
  const card = [];
  for (let r = 0; r < 5; r++) for (let c = 0; c < 5; c++) card.push(cols[c][r]);
  card[12] = 0;
  return card;
}

const CARDS = [null];
for (let i = 1; i <= 100; i++) CARDS.push(seededCard(i));

function freeCardNo(room) {
  const used = new Set([...room.players.values()].map((p) => p.cardNo));
  const free = [];
  for (let n = 1; n <= 100; n++) if (!used.has(n)) free.push(n);
  return free.length ? free[crypto.randomInt(free.length)] : 0;
}

const cleanName = (v) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, 20);
const cleanCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);

// Numbers that count for a player: only those called after they joined.
const validSet = (room, p) => new Set(room.drawn.slice(p.joinIndex));

function findLine(card, called) {
  return LINES.find((line) => line.every((i) => card[i] === 0 || called.has(card[i]))) || null;
}

function newPlayer(room, name) {
  const cardNo = freeCardNo(room);
  const p = {
    id: crypto.randomUUID(),
    name,
    socketId: null,
    connected: false,
    cardNo,
    card: CARDS[cardNo],
    ready: false,
    marks: new Set(),
    joinIndex: room.drawn.length,
  };
  room.players.set(p.id, p);
  return p;
}

const youPayload = (p) => ({
  playerId: p.id,
  card: p.card,
  cardNo: p.cardNo,
  marks: [...p.marks],
  joinIndex: p.joinIndex,
});

function publicState(room) {
  return {
    code: room.code,
    stake: room.stake,
    isPublic: room.isPublic,
    timer: timerOf(room),
    hostId: room.hostId,
    state: room.state, // 'lobby' | 'playing' | 'ended'
    drawn: room.drawn,
    winner: room.winner,
    autoSeconds: room.autoTimer ? Math.round(room.autoMs / 1000) : 0,
    taken: [...room.players.values()].map((p) => p.cardNo),
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name, connected: p.connected, ready: p.ready })),
  };
}

function broadcast(room) {
  scheduleStart(room);
  room.lastActive = Date.now();
  io.to(room.code).emit('state', publicState(room));
}

function attach(socket, room, p) {
  p.socketId = socket.id;
  p.connected = true;
  socket.data.code = room.code;
  socket.data.playerId = p.id;
  socket.join(room.code);
}

function ensureHost(room) {
  const host = room.players.get(room.hostId);
  if (host && host.connected) return;
  const next = [...room.players.values()].find((p) => p.connected);
  if (next) room.hostId = next.id;
}

function stopAuto(room) {
  if (room.autoTimer) clearInterval(room.autoTimer);
  room.autoTimer = null;
  room.autoMs = 0;
  room.nextAt = 0;
}

function setAuto(room, ms) {
  stopAuto(room);
  room.autoMs = ms;
  room.nextAt = Date.now() + ms;
  room.autoTimer = setInterval(() => {
    room.nextAt = Date.now() + ms;
    drawNext(room);
  }, ms);
}

function connectedCount(room) {
  let n = 0;
  room.players.forEach((p) => { if (p.connected) n++; });
  return n;
}

// Which countdown (if any) the clients should show right now.
function timerOf(room) {
  const now = Date.now();
  if (room.state === 'lobby' && room.startAt) return { kind: 'start', ms: Math.max(0, room.startAt - now) };
  if (room.state === 'playing' && room.autoTimer && room.nextAt) return { kind: 'call', ms: Math.max(0, room.nextAt - now) };
  if (room.state === 'ended' && room.resetAt) return { kind: 'reset', ms: Math.max(0, room.resetAt - now) };
  return null;
}

// Public tables start by themselves once two or more players are seated.
function scheduleStart(room) {
  const wait = room.isPublic && room.state === 'lobby' && connectedCount(room) >= 2;
  if (wait && !room.startTimer) {
    room.startAt = Date.now() + LOBBY_MS;
    room.startTimer = setTimeout(() => {
      room.startTimer = null;
      room.startAt = 0;
      if (room.state === 'lobby' && connectedCount(room) >= 2) beginGame(room);
      else broadcast(room);
    }, LOBBY_MS);
  } else if (!wait && room.startTimer) {
    clearTimeout(room.startTimer);
    room.startTimer = null;
    room.startAt = 0;
  }
}

function beginGame(room) {
  if (room.startTimer) clearTimeout(room.startTimer);
  room.startTimer = null;
  room.startAt = 0;
  room.state = 'playing';
  room.pool = shuffle(Array.from({ length: 75 }, (_, i) => i + 1));
  room.drawn = [];
  room.winner = null;
  room.players.forEach((p) => {
    p.joinIndex = 0;
    p.ready = false;
    p.marks.clear();
  });
  if (room.isPublic) setAuto(room, CALL_MS);
  broadcast(room);
}

// A round is over. Public tables begin the next round on their own after a short pause.
function endRound(room) {
  room.state = 'ended';
  stopAuto(room);
  if (room.isPublic) {
    room.resetAt = Date.now() + RESET_MS;
    room.resetTimer = setTimeout(() => resetRoom(room), RESET_MS);
  }
}

// Back to the lobby with fresh cards for everyone.
function resetRoom(room) {
  if (room.resetTimer) clearTimeout(room.resetTimer);
  room.resetTimer = null;
  room.resetAt = 0;
  stopAuto(room);
  room.state = 'lobby';
  room.drawn = [];
  room.pool = [];
  room.winner = null;
  if (room.isPublic) room.players.forEach((p, id) => { if (!p.connected) room.players.delete(id); });
  if (!room.players.size) return deleteRoom(room);
  ensureHost(room);
  room.players.forEach((p) => {
    p.ready = false;
    p.marks.clear();
    p.joinIndex = 0;
    if (p.connected && p.socketId) io.to(p.socketId).emit('you', youPayload(p));
  });
  broadcast(room);
}

function drawNext(room) {
  if (room.state !== 'playing') return;
  if (!room.pool.length) {
    endRound(room);
    return broadcast(room);
  }
  room.drawn.push(room.pool.pop());
  broadcast(room);
}

function createRoom(stake, isPublic) {
  const code = makeCode();
  const room = {
    code,
    stake,
    isPublic,
    hostId: null,
    state: 'lobby',
    players: new Map(),
    drawn: [],
    pool: [],
    winner: null,
    autoMs: 0,
    autoTimer: null,
    nextAt: 0,
    startTimer: null,
    startAt: 0,
    resetTimer: null,
    resetAt: 0,
    lastActive: Date.now(),
  };
  rooms.set(code, room);
  return room;
}

function deleteRoom(room) {
  stopAuto(room);
  clearTimeout(room.startTimer);
  clearTimeout(room.resetTimer);
  rooms.delete(room.code);
}

/* ---------- sockets ---------- */

io.on('connection', (socket) => {
  const ctx = () => {
    const room = rooms.get(socket.data.code);
    const p = room && room.players.get(socket.data.playerId);
    return { room, p };
  };
  const hostCtx = () => {
    const { room, p } = ctx();
    return room && p && room.hostId === p.id ? { room, p } : {};
  };
  const ack = (cb) => (typeof cb === 'function' ? cb : () => {});

  socket.on('create_room', (d, cb) => {
    cb = ack(cb);
    const name = cleanName(d && d.name);
    if (!name) return cb({ ok: false, error: 'Enter a name first.' });

    const stake = STAKES.includes(Number(d && d.stake)) ? Number(d.stake) : STAKES[0];
    const room = createRoom(stake, false);
    const code = room.code;
    const p = newPlayer(room, name);
    room.hostId = p.id;
    attach(socket, room, p);
    cb({ ok: true, code, you: youPayload(p) });
    broadcast(room);
  });

  // Public tables: join an open lobby at this stake, or open a new one.
  socket.on('quick_join', (d, cb) => {
    cb = ack(cb);
    const name = cleanName(d && d.name);
    if (!name) return cb({ ok: false, error: 'Enter a name first.' });
    const stake = Number(d && d.stake);
    if (!STAKES.includes(stake)) return cb({ ok: false, error: 'Choose a stake first.' });

    let room = [...rooms.values()].find(
      (r) =>
        r.isPublic &&
        r.stake === stake &&
        r.state === 'lobby' &&
        r.players.size < MAX_PLAYERS &&
        [...r.players.values()].some((p) => p.connected)
    );
    const fresh = !room;
    if (!room) room = createRoom(stake, true);
    const p = newPlayer(room, name);
    if (fresh) room.hostId = p.id;
    attach(socket, room, p);
    ensureHost(room);
    cb({ ok: true, code: room.code, you: youPayload(p) });
    broadcast(room);
  });

  // How many people are waiting at each stake (shown on the stake screen).
  socket.on('table_counts', (_d, cb) => {
    const counts = {};
    STAKES.forEach((st) => (counts[st] = 0));
    rooms.forEach((r) => {
      if (r.isPublic && r.state === 'lobby') {
        counts[r.stake] += [...r.players.values()].filter((p) => p.connected).length;
      }
    });
    ack(cb)({ ok: true, counts });
  });

  socket.on('join_room', (d, cb) => {
    cb = ack(cb);
    const name = cleanName(d && d.name);
    if (!name) return cb({ ok: false, error: 'Enter a name first.' });
    const room = rooms.get(cleanCode(d && d.code));
    if (!room) return cb({ ok: false, error: 'No game found with that code.' });
    if (room.players.size >= MAX_PLAYERS) return cb({ ok: false, error: 'That game is full.' });

    const p = newPlayer(room, name);
    attach(socket, room, p);
    ensureHost(room);
    cb({ ok: true, code: room.code, you: youPayload(p) });
    broadcast(room);
  });

  // Lets a player come back after a dropped connection or a page refresh.
  socket.on('rejoin', (d, cb) => {
    cb = ack(cb);
    const room = rooms.get(cleanCode(d && d.code));
    const p = room && room.players.get(d && d.playerId);
    if (!p) return cb({ ok: false, error: 'That game has ended.' });
    attach(socket, room, p);
    ensureHost(room);
    cb({ ok: true, code: room.code, you: youPayload(p) });
    broadcast(room);
  });

  socket.on('leave_room', (_d, cb) => {
    cb = ack(cb);
    const { room, p } = ctx();
    if (room && p) {
      room.players.delete(p.id);
      socket.leave(room.code);
      socket.data.code = null;
      socket.data.playerId = null;
      if (!room.players.size) deleteRoom(room);
      else {
        ensureHost(room);
        if (room.hostId === p.id) room.hostId = room.players.keys().next().value;
        broadcast(room);
      }
    }
    cb({ ok: true });
  });

  // Choose one of the 100 cards. Only while waiting, and only if nobody else holds it.
  socket.on('pick_card', (d, cb) => {
    cb = ack(cb);
    const { room, p } = ctx();
    if (!room || !p || room.state !== 'lobby') return cb({ ok: false, error: 'Cards can only be changed before the game starts.' });
    const n = Number(d && d.n);
    if (!Number.isInteger(n) || n < 1 || n > 100) return cb({ ok: false, error: 'Pick a card from 1 to 100.' });
    if ([...room.players.values()].some((q) => q.id !== p.id && q.cardNo === n)) {
      return cb({ ok: false, error: `Card ${n} is taken.` });
    }
    p.cardNo = n;
    p.card = CARDS[n];
    p.marks.clear();
    p.ready = false;
    cb({ ok: true, you: youPayload(p) });
    broadcast(room);
  });

  // Public tables: press START to say you're ready. When everyone is, the game begins.
  socket.on('ready', (d) => {
    const { room, p } = ctx();
    if (!room || !p || !room.isPublic || room.state !== 'lobby') return;
    p.ready = !!(d && d.on);
    const seated = [...room.players.values()].filter((q) => q.connected);
    if (seated.length >= 2 && seated.every((q) => q.ready)) beginGame(room);
    else broadcast(room);
  });

  socket.on('start_game', () => {
    const { room } = hostCtx();
    if (!room || room.state !== 'lobby') return;
    if (room.isPublic && connectedCount(room) < 2) return;
    beginGame(room);
  });

  socket.on('draw', () => {
    const { room } = hostCtx();
    if (room && !room.isPublic) drawNext(room);
  });

  socket.on('set_auto', (d) => {
    const { room } = hostCtx();
    if (!room || room.isPublic || room.state !== 'playing') return;
    const seconds = Math.round(Number(d && d.seconds)) || 0;
    stopAuto(room);
    if (seconds >= 3 && seconds <= 60) setAuto(room, seconds * 1000);
    broadcast(room);
  });

  socket.on('new_game', () => {
    const { room } = hostCtx();
    if (room && !room.isPublic) resetRoom(room);
  });

  // Dab or un-dab a square. The server only accepts numbers that were actually called.
  socket.on('mark', (d, cb) => {
    cb = ack(cb);
    const { room, p } = ctx();
    if (!room || !p || room.state !== 'playing') return cb({ ok: false });
    const n = Number(d && d.n);
    if (!Number.isInteger(n) || n === 0 || !p.card.includes(n)) return cb({ ok: false });
    if (!validSet(room, p).has(n)) return cb({ ok: false, error: "That number hasn't been called yet." });
    if (d.on) p.marks.add(n);
    else p.marks.delete(n);
    cb({ ok: true, marks: [...p.marks] });
  });

  // The server checks the claim against the numbers actually called, never the client's word.
  socket.on('claim', (_d, cb) => {
    cb = ack(cb);
    const { room, p } = ctx();
    if (!room || !p || room.state !== 'playing') return cb({ ok: false, error: 'The game is not running.' });
    const line = findLine(p.card, validSet(room, p));
    if (!line) return cb({ ok: false, error: "Not a bingo yet. Keep dabbing." });
    room.winner = { id: p.id, name: p.name, card: p.card, line };
    endRound(room);
    cb({ ok: true });
    broadcast(room);
  });

  socket.on('disconnect', () => {
    const { room, p } = ctx();
    if (!room || !p || p.socketId !== socket.id) return; // a newer socket already took over
    p.connected = false;
    ensureHost(room);
    broadcast(room);
  });
});

// Remove rooms nobody has been in for a while.
setInterval(() => {
  const now = Date.now();
  rooms.forEach((room) => {
    const anyone = [...room.players.values()].some((p) => p.connected);
    if (!anyone && now - room.lastActive > IDLE_MS) deleteRoom(room);
  });
}, 60 * 1000).unref();

// Render provides PORT and expects the app to listen on all interfaces
server.listen(PORT, '0.0.0.0', () => console.log(`Bingo running on port ${PORT}`));
