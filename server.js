const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { promisify } = require('util');
const { Server } = require('socket.io');

const scrypt = promisify(crypto.scrypt);

const app = express();
app.set('trust proxy', 1);            // correct client IP behind a host's proxy (rate limiting)
app.use(express.json({ limit: '2kb' }));
const server = http.createServer(app);
const io = new Server(server);

// ---------- Accounts ----------
// Accounts live in users.json. Set DATA_DIR to a persistent disk/volume on your host,
// otherwise accounts are lost whenever the host wipes its filesystem (e.g. on redeploy).
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DB_FILE = path.join(DATA_DIR, 'users.json');
const SESSION_DAYS = 30;
let db = { users: {}, sessions: {} };
try {
  const saved = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  db.users = saved.users || {};
  db.sessions = saved.sessions || {};
} catch (_) { /* first run: start empty */ }

function saveDb() {
  try {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) { console.error('Could not save users.json:', e.message); }
}

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const USERNAME_RE = /^[A-Za-z0-9_]{3,16}$/;

async function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = (await scrypt(pw, salt, 64)).toString('hex');
  return { salt, hash };
}
async function passwordMatches(pw, user) {
  const { hash } = await hashPassword(pw, user.salt);
  const a = Buffer.from(hash, 'hex'), b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function newSession(userKey) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(token)] = { user: userKey, created: Date.now() };
  saveDb();
  return token;
}
function userFromToken(token) {
  if (typeof token !== 'string' || token.length > 100) return null;
  const sess = db.sessions[sha(token)];
  if (!sess) return null;
  if (Date.now() - sess.created > SESSION_DAYS * 864e5) { delete db.sessions[sha(token)]; saveDb(); return null; }
  const user = db.users[sess.user];
  return user ? { key: sess.user, username: user.username } : null;
}
const bearer = req => (req.headers.authorization || '').replace(/^Bearer /, '');

// very small in-memory rate limiter (per IP)
const hits = new Map();
function limited(key, max, windowMs, add) {
  const now = Date.now();
  let h = hits.get(key);
  if (!h || h.reset < now) h = { n: 0, reset: now + windowMs };
  if (add) h.n++;
  hits.set(key, h);
  return h.n > max;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset < now) hits.delete(k); }, 60000);

app.post('/api/signup', async (req, res) => {
  if (limited('signup:' + req.ip, 10, 3600e3, true)) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-16 letters, numbers or underscores.' });
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 100) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const key = username.toLowerCase();
  if (db.users[key]) return res.status(409).json({ error: 'That username is already taken.' });
  const { salt, hash } = await hashPassword(password);
  if (db.users[key]) return res.status(409).json({ error: 'That username is already taken.' });
  db.users[key] = { username, salt, hash, created: Date.now() };
  res.json({ token: newSession(key), username });
});

app.post('/api/login', async (req, res) => {
  const lk = 'login:' + req.ip;
  if (limited(lk, 10, 15 * 60e3, false)) return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
  const { username, password } = req.body || {};
  const key = typeof username === 'string' ? username.toLowerCase() : '';
  const user = db.users[key];
  const ok = user && typeof password === 'string' && password.length <= 100 && await passwordMatches(password, user);
  if (!ok) { limited(lk, 10, 15 * 60e3, true); return res.status(401).json({ error: 'Wrong username or password.' }); }
  res.json({ token: newSession(key), username: user.username });
});

app.get('/api/me', (req, res) => {
  const u = userFromToken(bearer(req));
  if (!u) return res.status(401).json({ error: 'Not logged in.' });
  res.json({ username: u.username });
});

app.post('/api/logout', (req, res) => {
  delete db.sessions[sha(bearer(req))];
  saveDb();
  res.json({ ok: true });
});

// index.html sits in the same folder as server.js (repo root)
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/health', (_req, res) => res.send('ok'));

// ---------- Settings ----------
const CARD_COUNT = 100;      // pickable cards per game
const JOIN_SECONDS = 40;     // lobby countdown before a game starts
const CALL_MS = 3000;        // time between called balls
const RESET_MS = 2500;       // pause after a win before the next round
const MIN_PLAYERS = 2;       // players needed to start
const MAX_CARDS = CARD_COUNT; // no limit: a player may hold any number of cards
const RANGES = [[1, 15], [16, 30], [31, 45], [46, 60], [61, 75]]; // B I N G O

// ---------- Helpers ----------
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// card[col][row]; centre square is FREE
function makeCard() {
  const card = RANGES.map(([lo, hi]) => {
    const nums = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    return shuffle(nums).slice(0, 5);
  });
  card[2][2] = 'FREE';
  return card;
}

const cards = {};
for (let i = 1; i <= CARD_COUNT; i++) cards[i] = makeCard();

// Returns the winning cells ([{r,c}]) or null. Every number must be both
// called by the server AND marked by the player.
function findWinningPattern(card, called, marks) {
  const calledSet = new Set(called);
  const markSet = new Set(marks);
  const hit = (c, r) => {
    const v = card[c][r];
    return v === 'FREE' || (calledSet.has(v) && markSet.has(v));
  };
  const idx = [0, 1, 2, 3, 4];

  for (const r of idx) if (idx.every(c => hit(c, r))) return idx.map(c => ({ r, c }));
  for (const c of idx) if (idx.every(r => hit(c, r))) return idx.map(r => ({ r, c }));
  if (idx.every(i => hit(i, i))) return idx.map(i => ({ r: i, c: i }));
  if (idx.every(i => hit(i, 4 - i))) return idx.map(i => ({ r: 4 - i, c: i }));
  if (hit(0, 0) && hit(4, 0) && hit(0, 4) && hit(4, 4)) {
    return [{ r: 0, c: 0 }, { r: 0, c: 4 }, { r: 4, c: 0 }, { r: 4, c: 4 }];
  }
  return null;
}

function cleanName(raw) {
  const n = String(raw || '').replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16);
  return n || 'Player';
}

// ---------- Rooms ----------
const rooms = {};
['10', '20', '50', '100'].forEach((id, i) => {
  rooms[id] = {
    id,
    name: `Room ${id}`,
    phase: 'JOINING', // JOINING -> PLAYING -> ENDED -> JOINING
    timer: JOIN_SECONDS,
    game: (i + 1) * 1000 + 1,
    called: [],
    pool: [],
    players: new Map(), // playerId -> { playerId, name, socketId, cardId }
    taken: new Set(),
    callTimer: null
  };
});

const channel = id => `room_${id}`;
const readyPlayers = room => [...room.players.values()].filter(p => p.cardIds.length > 0);

function publicRoomState(room) {
  return {
    id: room.id,
    name: room.name,
    phase: room.phase,
    timer: room.timer,
    game: room.game,
    calledCount: room.called.length,
    players: room.players.size,
    ready: readyPlayers(room).length
  };
}

function resetRoom(room) {
  clearInterval(room.callTimer);
  room.phase = 'JOINING';
  room.timer = JOIN_SECONDS;
  room.called = [];
  room.pool = [];
  room.taken.clear();
  // keep connected players, drop disconnected ones, clear everyone's card
  for (const [pid, p] of room.players) {
    if (!p.socketId) room.players.delete(pid);
    else p.cardIds = [];
  }
  io.to(channel(room.id)).emit('newRound', { game: room.game, timer: room.timer });
}

function startGame(room) {
  room.phase = 'PLAYING';
  room.game++;
  room.called = [];
  room.pool = shuffle(Array.from({ length: 75 }, (_, i) => i + 1));
  io.to(channel(room.id)).emit('gameStarted', { game: room.game, players: readyPlayers(room).length });

  room.callTimer = setInterval(() => {
    if (room.pool.length === 0) {
      clearInterval(room.callTimer);
      io.to(channel(room.id)).emit('noWinner');
      room.phase = 'ENDED';
      setTimeout(() => resetRoom(room), RESET_MS);
      return;
    }
    const ball = room.pool.pop(); // random draw (pool is shuffled)
    room.called.push(ball);
    io.to(channel(room.id)).emit('ball', {
      ball,
      gameNo: room.game,
      players: readyPlayers(room).length,
      count: room.called.length,
      history: room.called.slice(-5)
    });
  }, CALL_MS);
}

// lobby countdown, once per second
setInterval(() => {
  for (const room of Object.values(rooms)) {
    if (room.phase === 'JOINING') {
      room.timer--;
      const ready = readyPlayers(room).length;
      if (room.timer <= 0) {
        if (ready >= MIN_PLAYERS) startGame(room);
        else if (ready === 1) {
          io.to(channel(room.id)).emit('notice', 'Not enough players! Starting over.');
          resetRoom(room);
        } else room.timer = JOIN_SECONDS;
      }
    }
  }
  io.emit('rooms', Object.values(rooms).map(publicRoomState));
}, 1000);

// ---------- Sockets ----------
// only logged-in players may connect
io.use((socket, next) => {
  const u = userFromToken(socket.handshake.auth && socket.handshake.auth.token);
  if (!u) return next(new Error('unauthorized'));
  socket.data.user = u;
  next();
});

io.on('connection', socket => {
  socket.emit('rooms', Object.values(rooms).map(publicRoomState));

  const currentRoom = () => rooms[socket.data.roomId];
  const currentPlayer = () => {
    const room = currentRoom();
    return room ? room.players.get(socket.data.playerId) : null;
  };

  function detach(removeFully) {
    const room = currentRoom();
    if (!room) return;
    const p = room.players.get(socket.data.playerId);
    if (p && p.socketId === socket.id) {
      // during a game, keep the seat so a refresh can reconnect
      if (room.phase === 'JOINING' || removeFully) {
        p.cardIds.forEach(id => room.taken.delete(id));
        room.players.delete(p.playerId);
        io.to(channel(room.id)).emit('taken', [...room.taken]);
      } else {
        p.socketId = null;
      }
    }
    socket.leave(channel(room.id));
    socket.data.roomId = null;
  }

  socket.on('joinRoom', ({ roomId } = {}) => {
    const room = rooms[roomId];
    if (!room) return;
    const playerId = socket.data.user.key;      // identity comes from the account, not the client
    const name = socket.data.user.username;
    detach(false);

    socket.data.playerId = playerId;
    socket.data.roomId = roomId;
    socket.join(channel(roomId));

    let p = room.players.get(playerId);
    if (p) { p.socketId = socket.id; p.name = cleanName(name); }
    else {
      p = { playerId, name: cleanName(name), socketId: socket.id, cardIds: [] };
      room.players.set(playerId, p);
    }

    socket.emit('roomJoined', {
      room: publicRoomState(room),
      taken: [...room.taken],
      called: room.called,
      cardIds: p.cardIds,
      cards: Object.fromEntries(p.cardIds.map(id => [id, cards[id]])),
      cardCount: CARD_COUNT,
      maxCards: MAX_CARDS
    });
  });

  socket.on('previewCard', id => {
    id = Number(id);
    if (cards[id]) socket.emit('cardPreview', { id, card: cards[id] });
  });

  socket.on('pickCards', ids => {
    const room = currentRoom();
    const p = currentPlayer();
    if (!room || !p || !Array.isArray(ids)) return;
    ids = [...new Set(ids.map(Number))].filter(id => cards[id]).slice(0, MAX_CARDS);
    if (!ids.length) return;
    if (room.phase !== 'JOINING') return socket.emit('notice', 'A game is already running. You will join the next round.');
    if (ids.some(id => room.taken.has(id) && !p.cardIds.includes(id))) {
      return socket.emit('notice', 'One of those cards was just taken. Pick again.');
    }
    p.cardIds.forEach(id => room.taken.delete(id)); // changing picks before the game starts is allowed
    p.cardIds = ids;
    ids.forEach(id => room.taken.add(id));
    socket.emit('cardsLocked', { cardIds: ids, cards: Object.fromEntries(ids.map(id => [id, cards[id]])) });
    io.to(channel(room.id)).emit('taken', [...room.taken]);
  });

  socket.on('claimBingo', marks => {
    const room = currentRoom();
    const p = currentPlayer();
    if (!room || !p || room.phase !== 'PLAYING' || !p.cardIds.length) return;
    if (!Array.isArray(marks)) return;

    // check every card this player holds; the first one with a pattern wins
    let winId = null, pattern = null;
    for (const id of p.cardIds) {
      pattern = findWinningPattern(cards[id], room.called, marks.map(Number));
      if (pattern) { winId = id; break; }
    }
    const card = winId && cards[winId];
    if (!pattern) return socket.emit('notice', 'Not a bingo yet. Check that your squares are called and marked.');

    clearInterval(room.callTimer);
    room.phase = 'ENDED';
    io.to(channel(room.id)).emit('winner', {
      name: p.name,
      cardId: winId,
      card,
      pattern,
      called: room.called
    });
    setTimeout(() => resetRoom(room), RESET_MS);
  });

  socket.on('leaveRoom', () => detach(true));

  socket.on('disconnect', () => {
    const room = currentRoom();
    detach(false);
    // if everybody left mid-game, don't keep calling numbers into the void
    if (room && room.phase === 'PLAYING' && [...room.players.values()].every(p => !p.socketId)) {
      resetRoom(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => console.log(`Bingo running on port ${PORT}`));
