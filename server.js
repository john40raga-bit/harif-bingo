const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { promisify } = require('util');
const { Server } = require('socket.io');
const { MongoClient } = require('mongodb');

const scrypt = promisify(crypto.scrypt);

const app = express();
app.set('trust proxy', 1);            // correct client IP behind a host's proxy (rate limiting)
const smallJson = express.json({ limit: '2kb' });
const receiptJson = express.json({ limit: '700kb' });   // deposit requests may carry a receipt photo
app.use((req, res, next) => (req.path === '/api/wallet/deposit' ? receiptJson : smallJson)(req, res, next));
const server = http.createServer(app);
const io = new Server(server);

// ---------- Database (MongoDB) ----------
// Set these in Render > your service > Environment. Never write them in the code.
const { MONGODB_USERNAME, MONGODB_PASSWORD, MONGODB_HOST } = process.env;
const MONGODB_DB = process.env.MONGODB_DB || 'bingo';
if (!MONGODB_USERNAME || !MONGODB_PASSWORD || !MONGODB_HOST) {
  console.error('Set MONGODB_USERNAME, MONGODB_PASSWORD and MONGODB_HOST.');
  process.exit(1);
}
const mongo = new MongoClient(
  `mongodb+srv://${encodeURIComponent(MONGODB_USERNAME)}:${encodeURIComponent(MONGODB_PASSWORD)}@${MONGODB_HOST}/?retryWrites=true&w=majority`
);
let store;                      // the connected database
const SESSION_DAYS = 30;
// The game works on this copy in memory; every change is then written to MongoDB.
const db = { users: Object.create(null), sessions: {}, tx: [], msgs: [] };
const adminData = { settings: {}, history: [], bots: [], botCfg: { testMode: false } };

// what each collection should contain right now: id -> JSON
function snapshot() {
  const docs = list => new Map(list.map(([id, v]) => [id, JSON.stringify({ ...v, _id: id })]));
  return {
    users: docs(Object.entries(db.users)),
    sessions: docs(Object.entries(db.sessions)),
    tx: docs(db.tx.map(t => [t.id, t])),
    messages: docs(db.msgs.map(m => [m.id, m])),
    rounds: docs(adminData.history.map(h => [`${h.time}-${h.room}-${h.game}`, h])),
    settings: docs([['game', adminData.settings], ['bots', adminData.botCfg]]),
    bots: docs(adminData.bots.map(b => [String(b.id), b]))
  };
}
const written = {};             // what MongoDB already has
async function flush() {
  for (const [name, now] of Object.entries(snapshot())) {
    const old = written[name] || new Map();
    const ops = [];
    for (const [id, json] of now) {
      if (old.get(id) !== json) ops.push({ replaceOne: { filter: { _id: id }, replacement: JSON.parse(json), upsert: true } });
    }
    for (const id of old.keys()) if (!now.has(id)) ops.push({ deleteOne: { filter: { _id: id } } });
    if (ops.length) await store.collection(name).bulkWrite(ops);
    written[name] = now;
  }
}
let chain = Promise.resolve(), retry = null;
function saveDb() {             // writes run one after another, never at the same time
  chain = chain.then(flush).catch(e => {
    console.error('Could not save to MongoDB:', e.message);
    if (!retry) retry = setTimeout(() => { retry = null; saveDb(); }, 5000);
  });
  return chain;
}

async function loadDb() {
  await mongo.connect();
  store = mongo.db(MONGODB_DB);
  const all = name => store.collection(name).find().toArray();
  const [users, sessions, tx, rounds, settings] = await Promise.all(['users', 'sessions', 'tx', 'rounds', 'settings'].map(all));
  for (const { _id, ...u } of users) db.users[_id] = u;
  for (const { _id, ...x } of sessions) db.sessions[_id] = x;
  db.tx = tx.map(({ _id, ...t }) => t).sort((a, b) => a.created - b.created);
  adminData.history = rounds.map(({ _id, ...h }) => h).sort((a, b) => a.time - b.time);
  const gameDoc = settings.find(x => x._id === 'game');
  if (gameDoc) { const { _id, ...v } = gameDoc; adminData.settings = v; }
  const botDoc = settings.find(x => x._id === 'bots');
  if (botDoc) { const { _id, ...v } = botDoc; adminData.botCfg = { testMode: false, ...v }; }
  db.msgs = (await all('messages')).map(({ _id, ...m }) => m).sort((a, b) => a.time - b.time);
  adminData.bots = (await all('bots')).map(({ _id, ...b }) => b).sort((a, b) => a.id - b.id);
  Object.assign(written, snapshot());
  await importOldFiles();
  ensureBots();            // creates Bot 1 ... Bot 100 the first time
}

// One time only: copy the old users.json / admin-data.json / receipts into MongoDB, if they are there.
async function importOldFiles() {
  if (await store.collection('meta').findOne({ _id: 'imported' })) return;
  const read = file => {
    try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  };
  const old = read('users.json'), oldAdmin = read('admin-data.json');
  if (old && !Object.keys(db.users).length) {
    Object.assign(db.users, old.users);
    db.sessions = old.sessions || {};
    db.tx = old.tx || [];
    for (const t of db.tx.filter(x => x.receipt)) {
      const file = path.join(DATA_DIR, 'receipts', t.id + '.jpg');
      if (fs.existsSync(file)) await store.collection('receipts').replaceOne({ _id: t.id }, { data: fs.readFileSync(file) }, { upsert: true });
    }
  }
  if (oldAdmin && !adminData.history.length) {
    adminData.settings = oldAdmin.settings || {};
    adminData.history = oldAdmin.history || [];
  }
  await flush();
  await store.collection('meta').insertOne({ _id: 'imported', time: Date.now() });
}
const DATA_DIR = process.env.DATA_DIR || __dirname;   // only used for that one-time import

// Admins are set with an environment variable, e.g. ADMIN_USERNAMES=yohannes,sara
const ADMINS = new Set((process.env.ADMIN_USERNAMES || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
const isAdminKey = key => ADMINS.has(key);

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
  if (!user || user.banned) return null;
  return { key: sess.user, username: user.username, isAdmin: isAdminKey(sess.user) };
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

const cleanPhone = v => { const p = String(v || '').replace(/[\s()-]/g, ''); return /^\+?[0-9]{9,15}$/.test(p) ? p : ''; };
app.post('/api/signup', async (req, res) => {
  if (limited('signup:' + req.ip, 10, 3600e3, true)) return res.status(429).json({ error: 'Too many attempts. Try again later.' });
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-16 letters, numbers or underscores.' });
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 100) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const phone = cleanPhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const key = username.toLowerCase();
  if (db.users[key]) return res.status(409).json({ error: 'That username is already taken.' });
  const { salt, hash } = await hashPassword(password);
  if (db.users[key]) return res.status(409).json({ error: 'That username is already taken.' });
  db.users[key] = { username, phone, salt, hash, created: Date.now(), lastLogin: Date.now() };
  res.json({ token: newSession(key), username, isAdmin: isAdminKey(key) });
});

app.post('/api/login', async (req, res) => {
  const lk = 'login:' + req.ip;
  if (limited(lk, 10, 15 * 60e3, false)) return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
  const { username, password } = req.body || {};
  const key = typeof username === 'string' ? username.toLowerCase() : '';
  const user = db.users[key];
  const ok = user && typeof password === 'string' && password.length <= 100 && await passwordMatches(password, user);
  if (!ok) { limited(lk, 10, 15 * 60e3, true); return res.status(401).json({ error: 'Wrong username or password.' }); }
  if (user.banned) return res.status(403).json({ error: 'This account has been banned.' });
  user.lastLogin = Date.now();
  res.json({ token: newSession(key), username: user.username, isAdmin: isAdminKey(key) });
});

app.get('/api/me', (req, res) => {
  const u = userFromToken(bearer(req));
  if (!u) return res.status(401).json({ error: 'Not logged in.' });
  res.json({ username: u.username, isAdmin: u.isAdmin });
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
// Settings an admin can change from /admin (saved in admin-data.json)
const DEFAULTS = {
  JOIN_SECONDS: 40,          // lobby countdown before a game starts
  CALL_MS: 3000,             // time between called balls
  RESET_MS: 2500,            // pause after a win before the next round
  MIN_PLAYERS: 2,            // players needed to start
  MAX_CARDS: 4,              // cards one player may hold in a game
  HOUSE_PERCENT: 20          // share of the prize pool the house keeps
};
const LIMITS = {
  JOIN_SECONDS: [10, 300], CALL_MS: [1000, 10000], RESET_MS: [1000, 15000],
  MIN_PLAYERS: [1, 20], MAX_CARDS: [1, CARD_COUNT], HOUSE_PERCENT: [0, 50]
};
const S = { ...DEFAULTS };
function applySettings() {
  for (const k of Object.keys(DEFAULTS)) {
    const v = Number(adminData.settings[k]);
    if (Number.isInteger(v) && v >= LIMITS[k][0] && v <= LIMITS[k][1]) S[k] = v;
  }
}
// one line per finished round, newest last (capped)
function recordRound(room, winner, cardId, money) {
  adminData.history.push({
    time: Date.now(), room: room.id, game: room.game,
    players: readyCount(room), bots: (room.botsInRound || []).length, balls: room.called.length,
    winner: winner || null, cardId: cardId || null,
    pot: (money && money.pot) || 0, prize: (money && money.prize) || 0, house: (money && money.house) || 0
  });
  if (adminData.history.length > 500) adminData.history.splice(0, adminData.history.length - 500);
  saveDb();
}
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

// ---------- Winning patterns ----------
// cells are [col, row]; a pattern is won by completing ANY one of its shapes
const I = [0, 1, 2, 3, 4];
const shape = f => I.flatMap(c => I.filter(r => f(c, r)).map(r => [c, r]));
const ROWS_ = I.map(n => shape((c, r) => r === n)), COLS_ = I.map(n => shape((c, r) => c === n));
const DIAGS = [shape((c, r) => c === r), shape((c, r) => c + r === 4)];
const CORNERS = [[0, 0], [4, 0], [0, 4], [4, 4]];          // counts as one line
const LINES_ = [...ROWS_, ...COLS_, ...DIAGS, CORNERS];
const edge = n => n === 0 || n === 4;
const one = f => [shape(f)];
const PATTERNS = [
  ['line', 'Any line', LINES_],
  ['stamp', 'Postage stamp (any corner)', [[0, 0], [3, 0], [0, 3], [3, 3]].map(([x, y]) => shape((c, r) => c >= x && c < x + 2 && r >= y && r < y + 2))],
  ['diamond', 'Small diamond', one((c, r) => Math.abs(c - 2) + Math.abs(r - 2) === 1)],
  ['twolines', 'Any two lines', LINES_.flatMap((a, i) => LINES_.slice(i + 1).map(b => [...a, ...b]))],
  ['plus', 'Plus sign', one((c, r) => c === 2 || r === 2)],
  ['ring', 'Small square', one((c, r) => Math.max(Math.abs(c - 2), Math.abs(r - 2)) === 1)],
  ['x', 'Letter X', one((c, r) => c === r || c + r === 4)],
  ['t', 'Letter T', one((c, r) => r === 0 || c === 2)],
  ['l', 'Letter L', one((c, r) => c === 0 || r === 4)],
  ['bigdiamond', 'Big diamond', one((c, r) => Math.abs(c - 2) + Math.abs(r - 2) === 2)],
  ['h', 'Letter H', one((c, r) => edge(c) || r === 2)],
  ['u', 'Letter U', one((c, r) => edge(c) || r === 4)],
  ['z', 'Letter Z', one((c, r) => edge(r) || c + r === 4)],
  ['frame', 'Picture frame', one((c, r) => edge(c) || edge(r))],
  ['checker', 'Checkerboard', one((c, r) => (c + r) % 2 === 0)],
  ['blackout', 'Blackout (full card)', one(() => true)]
].map(([id, name, shapes]) => ({ id, name, shapes }));

// difficulty = average number of balls one card needs, measured by trial games
for (let g = 0; g < 400; g++) {
  const at = I.map(() => shuffle(Array.from({ length: 15 }, (_, i) => i)));
  const order = shuffle(Array.from({ length: 75 }, (_, i) => i));
  const pos = []; order.forEach((n, i) => { pos[n] = i + 1; });
  const when = ([c, r]) => (c === 2 && r === 2) ? 0 : pos[c * 15 + at[c][r]];
  for (const p of PATTERNS) p.balls = (p.balls || 0) + Math.min(...p.shapes.map(sh => Math.max(...sh.map(when)))) / 400;
}
PATTERNS.sort((a, b) => a.balls - b.balls);

const activePatterns = () => {
  const ids = adminData.settings.PATTERNS || ['line'];
  const on = PATTERNS.filter(p => ids.includes(p.id));
  return on.length ? on : PATTERNS.filter(p => p.id === 'line');   // e.g. only the old 'corners' was saved
};
// which shapes to draw in the rules window when a pattern has many (indexes into its shapes)
const EXAMPLES = { line: [2, 7, 10, 12], twolines: [4, 75, 32], stamp: [0, 1, 2, 3] };
const rulesNow = () => {
  const a = activePatterns();
  return {
    names: a.map(p => p.name), lines: a.flatMap(p => p.shapes),
    patterns: a.map(p => ({ name: p.name, ways: p.shapes.length, examples: (EXAMPLES[p.id] || [0]).map(i => p.shapes[i]) }))
  };
};

// Returns the winning cells ([{r,c}]) or null. Every number must be both
// called by the server AND marked by the player.
function findWinningPattern(card, called, marks, lines) {
  const calledSet = new Set(called), markSet = new Set(marks);
  const hit = ([c, r]) => card[c][r] === 'FREE' || (calledSet.has(card[c][r]) && markSet.has(card[c][r]));
  const win = lines.find(sh => sh.every(hit));
  return win ? win.map(([c, r]) => ({ r, c })) : null;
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
    timer: S.JOIN_SECONDS,
    game: (i + 1) * 1000 + 1,
    called: [],
    pool: [],
    players: new Map(), // playerId -> { playerId, name, socketId, cardIds, paid }
    pot: 0,             // ETB collected from stakes this round
    taken: new Set(),
    bots: new Map(),      // botId -> card number it holds (labelled helpers, see Bots below)
    botsInRound: [],
    botTimers: new Map(), // botId -> timer that makes the bot sit down a little later
    callTimer: null
  };
});

const channel = id => `room_${id}`;
const readyPlayers = room => [...room.players.values()].filter(p => p.cardIds.length > 0);
// In TEST MODE the bots count as players everywhere (start, player numbers, pot). Otherwise only real players do.
const testMode = () => !!(adminData.botCfg && adminData.botCfg.testMode);
const botStake = room => (testMode() ? room.bots.size * Number(room.id) : 0);   // virtual stake the bots put in the pot
const readyCount = room => readyPlayers(room).length + (testMode() ? room.bots.size : 0);

function publicRoomState(room) {
  return {
    id: room.id,
    name: room.name,
    phase: room.phase,
    timer: room.timer,
    game: room.game,
    calledCount: room.called.length,
    players: room.players.size + (testMode() ? room.bots.size : 0),
    ready: readyCount(room),
    bots: room.bots.size,
    stake: Number(room.id),               // ETB per card
    botTest: testMode(),
    pot: room.pot + botStake(room),
    prize: prizeOf(room.pot + botStake(room))              // what the winner would get right now
  };
}

// ---------- Stakes ----------
// Each card costs the room's stake. The house keeps HOUSE_PERCENT of the pot; the winner gets the rest.
const prizeOf = pot => Math.floor(pot * (100 - S.HOUSE_PERCENT) / 100);

function refundPlayer(room, p) {
  if (!p || !p.paid) return;
  const u = db.users[p.playerId];
  room.pot -= p.paid;
  if (u) {
    u.balance = (u.balance || 0) + p.paid;
    addTx(p.playerId, 'refund', p.paid, { room: room.id, status: 'done' });
  }
  p.paid = 0;
  saveDb();
  notifyWallet(p.playerId);
}
function refundAll(room) { for (const p of room.players.values()) refundPlayer(room, p); }

// ---------- Bots ----------
// Clearly labelled helpers ("Bot 1" ... "Bot 100"); players see a robot on every card a bot holds.
// Normally they only hold card numbers. In TEST MODE (admin > Bots) they count as players, put a
// virtual stake in the pot, mark every called number, and win when a pattern completes on their card.
const BOT_COUNT = 100;
const FREE_FOR_PLAYERS = 20;          // this many cards always stay free for real players
function ensureBots() {
  const have = new Set(adminData.bots.map(b => b.id));
  let added = false;
  for (let i = 1; i <= BOT_COUNT; i++) {
    if (!have.has(i)) { adminData.bots.push({ id: i, name: `Bot ${i}`, room: null, games: 0, played: 0, paused: false }); added = true; }
  }
  adminData.bots.sort((a, b) => a.id - b.id);
  if (added) saveDb();
}
const botById = id => adminData.bots.find(b => b.id === id);
function announceBots(room) {
  io.to(channel(room.id)).emit('taken', [...room.taken]);
  io.to(channel(room.id)).emit('botCards', [...room.bots.values()]);
}
// Each bot sits down at its own random moment before the lobby timer runs out (never all at once).
function seatBots(room) {
  if (room.phase !== 'JOINING') return;
  for (const b of adminData.bots) {
    if (b.room !== room.id || b.paused || b.games <= 0 || room.bots.has(b.id) || room.botTimers.has(b.id)) continue;
    const span = Math.max(1500, (room.timer - 3) * 1000);
    const delay = 600 + Math.random() * (span - 600);
    room.botTimers.set(b.id, setTimeout(() => { room.botTimers.delete(b.id); sitBot(room, b); }, delay));
  }
}
function sitBot(room, b) {
  if (room.phase !== 'JOINING' || b.room !== room.id || b.paused || b.games <= 0 || room.bots.has(b.id)) return;
  if (room.taken.size >= CARD_COUNT - FREE_FOR_PLAYERS) return;
  const free = [];
  for (let i = 1; i <= CARD_COUNT; i++) if (!room.taken.has(i)) free.push(i);
  const cardId = free[Math.floor(Math.random() * free.length)];
  room.bots.set(b.id, cardId); room.taken.add(cardId);
  announceBots(room);
}
function clearBotTimers(room) { room.botTimers.forEach(clearTimeout); room.botTimers.clear(); }
function unseatBot(room, id) {
  const t = room.botTimers.get(id);
  if (t) { clearTimeout(t); room.botTimers.delete(id); }
  const cardId = room.bots.get(id);
  if (cardId === undefined) return;
  room.bots.delete(id); room.taken.delete(cardId);
  room.botsInRound = room.botsInRound.filter(x => x !== id);
  announceBots(room);
}
// one finished round = one game used up for every bot that sat in it
function countBotGames(room) {
  for (const id of room.botsInRound) {
    const b = botById(id);
    if (!b) continue;
    b.played++;
    b.games = Math.max(0, b.games - 1);
    if (b.games === 0) b.room = null;
  }
  if (room.botsInRound.length) saveDb();
}
function botStatus(b) {
  if (b.games <= 0) return b.played ? 'done' : 'idle';
  if (b.paused) return 'paused';
  const room = b.room && rooms[b.room];
  if (!room) return 'idle';
  if (!room.bots.has(b.id)) return 'queued';
  return room.phase === 'PLAYING' ? 'playing' : 'waiting';
}

// Pays out a finished round. who = { name, key } for a player, { name, bot: true } for a bot.
// The pot is the real stakes plus (in test mode) the bots' virtual stakes. Nobody is refunded.
function declareWinner(room, who, winId, pattern) {
  clearInterval(room.callTimer);
  room.phase = 'ENDED';
  const pot = room.pot + botStake(room), prize = prizeOf(pot), house = pot - prize;
  const winner = who.key && db.users[who.key];
  if (winner && prize > 0) {
    winner.balance = (winner.balance || 0) + prize;
    addTx(who.key, 'win', prize, { room: room.id, status: 'done' });
  }
  for (const q of room.players.values()) q.paid = 0;
  room.pot = 0;
  saveDb();
  recordRound(room, who.name, winId, { pot, prize, house });
  if (who.key) notifyWallet(who.key, `You won ${prize} ETB!`);
  io.to(channel(room.id)).emit('winner', {
    name: who.name, bot: !!who.bot, cardId: winId, card: cards[winId], pattern, called: room.called, prize
  });
  setTimeout(() => resetRoom(room), S.RESET_MS);
}
// Test mode: after each ball, a bot whose card just completed a pattern shouts BINGO a moment later.
// A real player who presses BINGO first still wins.
function botCheck(room) {
  const n = room.called.length, last = room.called[n - 1];
  const found = [];
  for (const [botId, cardId] of room.bots) {
    if (!room.botsInRound.includes(botId)) continue;
    const lines = room.rules.lines.filter(sh => sh.some(([c, r]) => cards[cardId][c][r] === last));
    const pattern = findWinningPattern(cards[cardId], room.called, room.called, lines);
    if (pattern) found.push({ botId, cardId, pattern });
  }
  if (!found.length) return;
  const w = found[Math.floor(Math.random() * found.length)];
  setTimeout(() => {
    if (room.phase !== 'PLAYING' || room.called.length !== n) return;   // someone else won, or the next ball came
    const b = botById(w.botId);
    declareWinner(room, { name: b ? b.name : `Bot ${w.botId}`, bot: true }, w.cardId, w.pattern);
  }, 800 + Math.random() * 1200);
}

function resetRoom(room) {
  clearInterval(room.callTimer);
  if (room.phase === 'ENDED') countBotGames(room);   // a finished round is one game for each bot that sat in it
  room.botsInRound = [];
  room.phase = 'JOINING';
  room.timer = S.JOIN_SECONDS;
  room.called = [];
  room.pool = [];
  room.taken.clear();
  clearBotTimers(room);
  room.bots.clear();
  room.pot = 0;
  // keep connected players, drop disconnected ones, clear everyone's card
  for (const [pid, p] of room.players) {
    if (!p.socketId) room.players.delete(pid);
    else { p.cardIds = []; p.paid = 0; p.blocked = new Set(); }
  }
  io.to(channel(room.id)).emit('newRound', { game: room.game, timer: room.timer, ...rulesNow() });
  seatBots(room);
}

function startGame(room) {
  room.phase = 'PLAYING';
  room.rules = rulesNow();           // fixed for the whole round
  room.botsInRound = [...room.bots.keys()];
  room.game++;
  room.called = [];
  room.pool = shuffle(Array.from({ length: 75 }, (_, i) => i + 1));
  io.to(channel(room.id)).emit('gameStarted', { game: room.game, players: readyCount(room), bots: room.botsInRound.length, botTest: testMode(), ...room.rules });

  room.callTimer = setInterval(() => {
    if (room.pool.length === 0) {
      clearInterval(room.callTimer);
      io.to(channel(room.id)).emit('noWinner');
      recordRound(room, null, null);
      refundAll(room);                                  // nobody won: everyone gets their stake back
      room.phase = 'ENDED';
      setTimeout(() => resetRoom(room), S.RESET_MS);
      return;
    }
    const ball = room.pool.pop(); // random draw (pool is shuffled)
    room.called.push(ball); room.lastBallAt = Date.now();
    io.to(channel(room.id)).emit('ball', {
      ball,
      gameNo: room.game,
      players: readyCount(room),
      bots: room.botsInRound.length,
      botTest: testMode(),
      count: room.called.length,
      history: room.called.slice(-5)
    });
    if (testMode() && room.bots.size) botCheck(room);      // test mode: bots can win too
  }, S.CALL_MS);
}

// lobby countdown, once per second
setInterval(() => {
  for (const room of Object.values(rooms)) {
    if (room.phase === 'JOINING') {
      room.timer--;
      const ready = readyCount(room);
      if (room.timer <= 0) {
        if (ready >= S.MIN_PLAYERS) startGame(room);
        else if (ready === 1) {
          io.to(channel(room.id)).emit('notice', 'Not enough players! Your stake was returned. Starting over.');
          refundAll(room);
          resetRoom(room);
        } else { room.timer = S.JOIN_SECONDS; seatBots(room); }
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
        if (room.phase === 'JOINING') refundPlayer(room, p);   // leaving a game that already started forfeits the stake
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
      p = { playerId, name: cleanName(name), socketId: socket.id, cardIds: [], paid: 0 };
      room.players.set(playerId, p);
    }

    socket.emit('roomJoined', {
      room: publicRoomState(room),
      taken: [...room.taken],
      botCards: [...room.bots.values()],
      called: room.called,
      cardIds: p.cardIds,
      blocked: [...(p.blocked || [])],
      cards: Object.fromEntries(p.cardIds.map(id => [id, cards[id]])),
      cardCount: CARD_COUNT,
      maxCards: S.MAX_CARDS,
      ...(room.phase === 'JOINING' ? rulesNow() : room.rules)
    });
  });

  socket.on('getRules', reply => { if (typeof reply === 'function') reply(rulesNow()); });

  socket.on('previewCard', id => {
    id = Number(id);
    if (cards[id]) socket.emit('cardPreview', { id, card: cards[id] });
  });

  socket.on('pickCards', ids => {
    const room = currentRoom();
    const p = currentPlayer();
    if (!room || !p || !Array.isArray(ids)) return;
    ids = [...new Set(ids.map(Number))].filter(id => cards[id]).slice(0, S.MAX_CARDS);
    if (!ids.length) return;
    if (room.phase !== 'JOINING') return socket.emit('notice', 'A game is already running. You will join the next round.');
    if (ids.some(id => room.taken.has(id) && !p.cardIds.includes(id))) {
      return socket.emit('notice', 'One of those cards was just taken. Pick again.');
    }
    // pay for new cards (or get money back for dropped ones)
    const stake = Number(room.id);
    const delta = (ids.length - p.cardIds.length) * stake;
    const user = db.users[p.playerId];
    if (!user) return;
    if (delta > 0 && (user.balance || 0) < delta) {
      return socket.emit('notice', `Not enough balance. ${ids.length - p.cardIds.length} card(s) cost ${delta} ETB. Deposit first.`);
    }
    if (delta !== 0) {
      user.balance = (user.balance || 0) - delta;
      p.paid += delta; room.pot += delta;
      addTx(p.playerId, delta > 0 ? 'bet' : 'refund', Math.abs(delta), { room: room.id, status: 'done' });
      saveDb();
      notifyWallet(p.playerId);
    }
    p.cardIds.forEach(id => room.taken.delete(id)); // changing picks before the game starts is allowed
    p.cardIds = ids;
    ids.forEach(id => room.taken.add(id));
    socket.emit('cardsLocked', { cardIds: ids, cards: Object.fromEntries(ids.map(id => [id, cards[id]])) });
    io.to(channel(room.id)).emit('taken', [...room.taken]);
  });

  // the X on a locked card: give it back and refund it, only before the game starts
  socket.on('cancelCard', cardId => {
    const room = currentRoom();
    const p = currentPlayer();
    const id = Number(cardId);
    if (!room || !p || room.phase !== 'JOINING' || !p.cardIds.includes(id)) return;
    const user = db.users[p.playerId];
    if (!user) return;
    const stake = Number(room.id);
    user.balance = (user.balance || 0) + stake;
    p.paid -= stake; room.pot -= stake;
    p.cardIds = p.cardIds.filter(x => x !== id);
    room.taken.delete(id);
    addTx(p.playerId, 'refund', stake, { room: room.id, status: 'done' });
    saveDb();
    notifyWallet(p.playerId);
    socket.emit('cardCancelled', p.cardIds);
    io.to(channel(room.id)).emit('taken', [...room.taken]);
  });

  socket.on('claimBingo', payload => {
    const room = currentRoom();
    const p = currentPlayer();
    if (!room || !p || room.phase !== 'PLAYING' || !p.cardIds.length) return;
    // new clients send { cardId, marks } (bingo on one card); an array means "check all my cards"
    const marks = Array.isArray(payload) ? payload : payload && payload.marks;
    if (!Array.isArray(marks)) return;
    const wanted = Array.isArray(payload) ? null : Number(payload && payload.cardId);
    p.blocked = p.blocked || new Set();
    const toCheck = (wanted ? p.cardIds.filter(id => id === wanted) : p.cardIds).filter(id => !p.blocked.has(id));
    if (!toCheck.length) return;

    // BINGO only counts if the LAST called number completes it. A press made just as a new
    // number arrived (under 1.5 s, not yet on the player's screen) is judged without that number.
    let list = room.called;
    if (payload && payload.seen === list.length - 1 && Date.now() - room.lastBallAt < 1500) list = list.slice(0, -1);
    const last = list[list.length - 1];
    const fresh = id => room.rules.lines.filter(sh => sh.some(([c, r]) => cards[id][c][r] === last));
    let winId = null, pattern = null;
    for (const id of toCheck) {
      pattern = findWinningPattern(cards[id], list, marks.map(Number), fresh(id));
      if (pattern) { winId = id; break; }
    }
    const card = winId && cards[winId];
    if (!pattern) {
      // the numbers were called but not all tapped: only remind the player
      if (toCheck.some(id => findWinningPattern(cards[id], list, list, fresh(id)))) {
        return socket.emit('notice', 'Not a bingo yet. Check that your squares are called and marked.');
      }
      // wrong BINGO: lock the card for this round and tell the whole room
      if (wanted) {
        p.blocked.add(wanted);
        io.to(channel(room.id)).emit('cardBlocked', { cardId: wanted });
      }
      return;
    }

    declareWinner(room, { name: p.name, key: p.playerId }, winId, pattern);
  });

  socket.on('leaveRoom', () => detach(true));

  socket.on('disconnect', () => {
    const room = currentRoom();
    detach(false);
    // if everybody left mid-game, don't keep calling numbers into the void
    if (room && room.phase === 'PLAYING' && [...room.players.values()].every(p => !p.socketId) && !(testMode() && room.bots.size)) {
      refundAll(room);
      resetRoom(room);
    }
  });
});

// ---------- Telegram ----------
// Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in Render > Environment.
const TG_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const TG_CHAT = (process.env.TELEGRAM_CHAT_ID || '').trim();
async function telegram(method, body, wait = 15000) {
  const json = !(body instanceof FormData);
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: 'POST',
    headers: json ? { 'Content-Type': 'application/json' } : undefined,
    body: json ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(wait)
  });
  const data = await r.json();
  if (!data.ok) throw new Error(data.description || 'Telegram error');
  return data.result;
}
// Posts one request to the admin chat. Returns the photo's Telegram file id, if a photo was sent.
async function notifyTelegram(t, photo) {
  if (!TG_TOKEN || !TG_CHAT) return null;
  const user = db.users[t.user];
  const text = [
    t.type === 'deposit' ? '🟢 DEPOSIT request' : '🔴 WITHDRAW request',
    `Name: ${user ? user.username : t.user}`,
    user && user.phone ? `Phone: ${user.phone}` : null,
    `Amount: ${t.amount} ETB`,
    t.ref ? `Ref No: ${t.ref}` : null,
    t.method ? `Bank: ${BANKS[t.method]}` : null,
    t.holder ? `Account name: ${t.holder}` : null,
    t.account ? `Account: ${t.account}` : null,
    `Request ID: ${t.id}`
  ].filter(Boolean).join('\n');
  const reply_markup = { inline_keyboard: [[
    { text: '✅ Approve', callback_data: 'approve:' + t.id },
    { text: '❌ Dismiss', callback_data: 'reject:' + t.id }
  ]] };
  try {
    if (!photo) { await telegram('sendMessage', { chat_id: TG_CHAT, text, reply_markup }); return null; }

    const form = new FormData();
    form.append('chat_id', TG_CHAT);
    form.append('caption', text);
    form.append('reply_markup', JSON.stringify(reply_markup));
    form.append('photo', new Blob([photo], { type: 'image/jpeg' }), `${t.id}.jpg`);
    const sent = await telegram('sendPhoto', form);
    return sent.photo[sent.photo.length - 1].file_id;   // largest size
  } catch (e) {
    console.error('Telegram send failed:', e.message);
    return null;
  }
}

// ---------- Wallet ----------
// Money moves outside the game (mobile money). Players ask to deposit/withdraw; an admin confirms in /admin.
const BANKS = { telebirr: 'telebirr', cbe: 'CBE', boa: 'Bank of Abyssinia' };
const DEPOSIT_NUMBER = process.env.DEPOSIT_NUMBER || '0945842581';
const MAX_AMOUNT = 100000;     // largest single deposit/withdrawal
const MIN_DEPOSIT = 20;        // smallest deposit (ETB)
const MAX_PENDING = 3;         // open requests of each kind per player
const parseAmount = (v, min = 1) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= MAX_AMOUNT ? n : null; };

function requireUser(req, res, next) {
  const u = userFromToken(bearer(req));
  if (!u) return res.status(401).json({ error: 'Not logged in.' });
  req.user = u;
  next();
}
function addTx(key, type, amount, extra) {
  const t = { id: crypto.randomBytes(6).toString('hex'), user: key, type, amount, status: 'pending', created: Date.now(), ...extra };
  db.tx.push(t);
  if (db.tx.length > 5000) { const keep = db.tx.length - 4000; db.tx = db.tx.filter((x, i) => x.status === 'pending' || i >= keep); }
  return t;
}
const historyOf = key => db.tx.filter(t => t.user === key).slice(-10).reverse()
  .map(t => ({ reason: t.reason || null, id: t.id, type: t.type, amount: t.amount, status: t.status, created: t.created, room: t.room || null }));
// tell the player's open tabs their balance changed
function notifyWallet(key, message) {
  const u = db.users[key];
  if (!u) return;
  for (const sock of io.sockets.sockets.values()) {
    if (sock.data && sock.data.user && sock.data.user.key === key) sock.emit('wallet', { balance: u.balance || 0, message });
  }
}

app.get('/api/wallet', requireUser, (req, res) => {
  res.json({ balance: db.users[req.user.key].balance || 0, pay: payInfo(), needPhone: !db.users[req.user.key].phone, history: historyOf(req.user.key) });
});

app.post('/api/wallet/deposit', requireUser, async (req, res) => {
  const key = req.user.key;
  if (limited('wallet:' + key, 20, 3600e3, true)) return res.status(429).json({ error: 'Too many requests. Try again later.' });
  const amount = parseAmount(req.body && req.body.amount, MIN_DEPOSIT);
  if (!amount) return res.status(400).json({ error: `Enter a whole amount from ${MIN_DEPOSIT} to ${MAX_AMOUNT} ETB.` });
  const ref = String((req.body && req.body.ref) || '').replace(/[^A-Za-z0-9 _-]/g, '').trim().slice(0, 40);
  // optional receipt photo, sent by the page as a JPEG data URL
  let receipt = null;
  const rc = req.body && req.body.receipt;
  if (rc) {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(rc));
    const buf = m && Buffer.from(m[1], 'base64');
    if (!buf || buf.length > 500 * 1024 || buf[0] !== 0xFF || buf[1] !== 0xD8 || buf[2] !== 0xFF) {
      return res.status(400).json({ error: 'The receipt picture could not be used. Try another screenshot.' });
    }
    receipt = buf;
  }
  if (!ref && !receipt) return res.status(400).json({ error: 'Enter the Ref No or attach the receipt screenshot.' });
  if (db.tx.filter(t => t.user === key && t.type === 'deposit' && t.status === 'pending').length >= MAX_PENDING) {
    return res.status(400).json({ error: 'You already have pending deposits. Wait for them to be confirmed.' });
  }
  const method = String(req.body.method || '');
  if (!Object.hasOwn(BANKS, method)) return res.status(400).json({ error: 'Choose a bank.' });
  const t = addTx(key, 'deposit', amount, { ref, method });
  saveDb();
  const fileId = await notifyTelegram(t, receipt);
  if (receipt) {
    if (fileId) { t.tg = fileId; t.receipt = true; }      // photo stays on Telegram
    else {
      // Telegram is off or down: keep the photo in MongoDB so the proof is not lost
      try { await store.collection('receipts').insertOne({ _id: t.id, data: receipt }); t.receipt = true; }
      catch (e) { console.error('Could not save receipt:', e.message); }
    }
    saveDb();
  }
  res.json({ ok: true, balance: (db.users[key] && db.users[key].balance) || 0, history: historyOf(key) });
});

app.post('/api/wallet/withdraw', requireUser, (req, res) => {
  const key = req.user.key, user = db.users[key];
  if (limited('wallet:' + key, 20, 3600e3, true)) return res.status(429).json({ error: 'Too many requests. Try again later.' });
  const amount = parseAmount(req.body && req.body.amount);
  if (!amount) return res.status(400).json({ error: `Enter a whole amount from 1 to ${MAX_AMOUNT}.` });
  const account = String((req.body && req.body.account) || '').replace(/[\s-]/g, '');
  if (!/^[0-9]{6,20}$/.test(account)) return res.status(400).json({ error: 'Enter a valid account number (digits only).' });
  const method = String(req.body.method || '');
  if (!Object.hasOwn(BANKS, method)) return res.status(400).json({ error: 'Choose a bank.' });
  const holder = String(req.body.name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!holder) return res.status(400).json({ error: 'Enter the account name.' });
  if (amount > (user.balance || 0)) return res.status(400).json({ error: 'Not enough balance.' });
  if (db.tx.filter(t => t.user === key && t.type === 'withdraw' && t.status === 'pending').length >= MAX_PENDING) {
    return res.status(400).json({ error: 'You already have pending withdrawals. Wait for them to be processed.' });
  }
  user.balance = (user.balance || 0) - amount;        // held until an admin pays it out (refunded if rejected)
  const t = addTx(key, 'withdraw', amount, { account, method, holder });
  saveDb();
  notifyTelegram(t);   // no need to make the player wait
  res.json({ ok: true, balance: user.balance, history: historyOf(key) });
});

// ---------- Admin panel ----------
// Page: /admin   API: /api/admin/*   (every route checks the login token AND admin status)
app.get('/admin', (_req, res) => {
  res.set('X-Robots-Tag', 'noindex');
  res.sendFile(path.join(__dirname, 'admin.html'));
});

function requireAdmin(req, res, next) {
  const u = userFromToken(bearer(req));
  if (!u) return res.status(401).json({ error: 'Not logged in.' });
  if (!u.isAdmin) return res.status(403).json({ error: 'Admin access only.' });
  req.admin = u;
  next();
}
const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => { console.error(e); res.status(500).json({ error: 'Server error.' }); });

// who is connected right now: key -> { roomId }
function onlineMap() {
  const m = new Map();
  for (const sock of io.sockets.sockets.values()) {
    if (sock.data && sock.data.user) m.set(sock.data.user.key, { roomId: sock.data.roomId || null });
  }
  return m;
}
function dropSessions(key) {
  for (const [h, sess] of Object.entries(db.sessions)) if (sess.user === key) delete db.sessions[h];
}
// take a player out of a room (frees their cards) and optionally tell them
function removePlayer(room, key, kickMessage, refund) {
  const p = room.players.get(key);
  if (!p) return false;
  if (refund || room.phase === 'JOINING') refundPlayer(room, p);   // bans/deletes during a running game forfeit the stake
  p.cardIds.forEach(id => room.taken.delete(id));
  room.players.delete(key);
  const sock = p.socketId && io.sockets.sockets.get(p.socketId);
  if (sock) {
    sock.leave(channel(room.id));
    sock.data.roomId = null;
    if (kickMessage) sock.emit('kicked', { message: kickMessage });
  }
  io.to(channel(room.id)).emit('taken', [...room.taken]);
  // nobody left to play for? stop calling numbers into the void
  if (room.phase === 'PLAYING' && [...room.players.values()].every(x => !x.socketId)) { refundAll(room); resetRoom(room); }
  return true;
}
// log the account out everywhere: out of rooms, sessions dropped, sockets closed
function forceLogout(key, message) {
  for (const room of Object.values(rooms)) removePlayer(room, key, null);
  dropSessions(key);
  saveDb();
  for (const sock of [...io.sockets.sockets.values()]) {
    if (sock.data && sock.data.user && sock.data.user.key === key) {
      sock.emit('forceLogout', { message });
      sock.disconnect(true);
    }
  }
}
const findUser = name => {
  const key = typeof name === 'string' ? name.toLowerCase() : '';
  return db.users[key] ? { key, user: db.users[key] } : null;
};

// ----- overview -----
app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const online = onlineMap();
  const users = Object.values(db.users);
  const dayAgo = Date.now() - 864e5;
  res.json({
    users: users.length,
    banned: users.filter(u => u.banned).length,
    online: online.size,
    inRooms: [...online.values()].filter(o => o.roomId).length,
    pendingPayments: db.tx.filter(t => t.status === 'pending').length,
    gamesToday: adminData.history.filter(h => h.time > dayAgo).length,
    gamesTotal: adminData.history.length,
    houseTotal: adminData.history.reduce((a, h) => a + (h.house || 0), 0),
    house24h: adminData.history.filter(h => h.time > dayAgo).reduce((a, h) => a + (h.house || 0), 0)
  });
});

// ----- payments (deposit / withdrawal requests) -----
app.get('/api/admin/payments', requireAdmin, (_req, res) => {
  const row = t => ({
    id: t.id, type: t.type, amount: t.amount, status: t.status, created: t.created, updated: t.updated || null,
    username: db.users[t.user] ? db.users[t.user].username : t.user + ' (deleted)',
    account: t.account || null, method: BANKS[t.method] || null, holder: t.holder || null, ref: t.ref || null, by: t.by || null, receipt: !!t.receipt
  });
  res.json({
    pending: db.tx.filter(t => t.status === 'pending').map(row),
    recent: db.tx.filter(t => t.status !== 'pending' && (t.type === 'deposit' || t.type === 'withdraw')).slice(-30).reverse().map(row)
  });
});
app.get('/api/admin/receipt/:id', requireAdmin, async (req, res) => {
  try {
    const id = String(req.params.id || '');
    const t = db.tx.find(x => x.id === id);
    if (!t || !t.receipt) return res.status(404).json({ error: 'No receipt.' });
    let image;
    if (t.tg) {
      // fetched through the server, so the bot token never reaches the browser
      const file = await telegram('getFile', { file_id: t.tg });
      const r = await fetch(`https://api.telegram.org/file/bot${TG_TOKEN}/${file.file_path}`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error('Telegram download failed');
      image = Buffer.from(await r.arrayBuffer());
    } else {
      const doc = await store.collection('receipts').findOne({ _id: id });
      if (!doc) return res.status(404).json({ error: 'No receipt.' });
      image = Buffer.from(doc.data.buffer);
    }
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('image/jpeg').send(image);
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error.' }); }
});
function resolvePayment(id, action, by, reason) {
  const t = db.tx.find(x => x.id === id && (x.type === 'deposit' || x.type === 'withdraw'));
  if (!t || t.status !== 'pending') return { code: 404, error: 'That request is already handled or does not exist.' };
  if (action !== 'approve' && action !== 'reject') return { code: 400, error: 'Bad action.' };
  const user = db.users[t.user];
  if (!user && action !== 'reject') return { code: 400, error: 'That account no longer exists. Reject the request.' };
  if (user && (t.type === 'deposit') === (action === 'approve')) user.balance = (user.balance || 0) + t.amount;
  t.status = action === 'approve' ? 'approved' : 'rejected';
  t.updated = Date.now(); t.by = by;
  if (action === 'reject') t.reason = String(reason || '').trim().slice(0, 200) || null;
  saveDb();
  notifyWallet(t.user, `Your ${t.type === 'deposit' ? 'deposit' : 'withdrawal'} of ${t.amount} was ${t.status}.`);
  return { status: t.status };
}
app.post('/api/admin/payments/resolve', requireAdmin, (req, res) => {
  const r = resolvePayment(req.body && req.body.id, req.body && req.body.action, req.admin.username, req.body && req.body.reason);
  if (r.error) return res.status(r.code).json({ error: r.error });
  res.json({ ok: true, status: r.status });
});

// Approve / Dismiss buttons pressed in the Telegram group
async function onButton(q) {
  if (!q.message || String(q.message.chat.id) !== TG_CHAT) return;
  const [action, id] = String(q.data).split(':');
  const who = q.from.username || q.from.first_name;
  if (action === 'reject' && db.tx.some(x => x.id === id && x.status === 'pending')) {
    await telegram('answerCallbackQuery', { callback_query_id: q.id });
    return telegram('sendMessage', { chat_id: TG_CHAT, text: `Reply to this message with the reason for rejecting #${id}`,
      reply_markup: { force_reply: true } });
  }
  const r = resolvePayment(id, action, 'Telegram: ' + who);
  const text = r.error || (r.status === 'approved' ? `✅ Approved by ${who}` : `❌ Dismissed by ${who}`);
  await telegram('answerCallbackQuery', { callback_query_id: q.id, text });
  if (r.error && r.code !== 404) return;
  const where = { chat_id: TG_CHAT, message_id: q.message.message_id };
  await telegram('editMessageReplyMarkup', { ...where, reply_markup: { inline_keyboard: [] } });
  if (!r.error) await telegram('sendMessage', { chat_id: TG_CHAT, text, reply_parameters: { message_id: where.message_id } });
}
async function onReply(m) {
  const asked = m.reply_to_message;
  if (String(m.chat.id) !== TG_CHAT || !m.text || !asked || !asked.from || !asked.from.is_bot) return;
  const found = /reason for rejecting #([0-9a-f]{12})/.exec(asked.text || '');
  if (!found) return;
  const r = resolvePayment(found[1], 'reject', 'Telegram: ' + (m.from.username || m.from.first_name), m.text);
  await telegram('sendMessage', { chat_id: TG_CHAT, text: r.error || `❌ Rejected #${found[1]}`, reply_parameters: { message_id: m.message_id } });
}
async function listenTelegram() {
  let offset = 0;
  while (TG_TOKEN && TG_CHAT) {
    try {
      const updates = await telegram('getUpdates', { offset, timeout: 30, allowed_updates: ['callback_query', 'message'] }, 40000);
      for (const u of updates) {
        offset = u.update_id + 1;
        if (u.message) await onReply(u.message).catch(e => console.error('Telegram reply:', e.message));
        if (u.callback_query) await onButton(u.callback_query).catch(e => console.error('Telegram button:', e.message));
      }
    } catch (e) {
      console.error('Telegram listen:', e.message);
      await new Promise(done => setTimeout(done, 5000));
    }
  }
}

// ----- payment accounts (editable by the admin) -----
const BANK_IDS = ['telebirr', 'cbe', 'boa'];
function payInfo() {
  const p = { holder: 'Yohannes Tedros', telebirr: DEPOSIT_NUMBER, cbe: '1000264388914', boa: '205702083', ...adminData.settings.PAY };
  for (const k of BANK_IDS) p[k + 'Name'] = p[k + 'Name'] || p.holder;
  return p;
}
app.get('/api/admin/pay', requireAdmin, (_req, res) => res.json(payInfo()));
app.post('/api/admin/pay', requireAdmin, (req, res) => {
  const { bank } = req.body || {};
  const name = String(req.body.name || '').trim().slice(0, 60), number = String(req.body.number || '').replace(/[\s-]/g, '');
  if (!BANK_IDS.includes(bank) || !name || !/^\+?[0-9]{6,20}$/.test(number)) return res.status(400).json({ error: 'Enter a name and an account number (digits only).' });
  adminData.settings = { ...adminData.settings, PAY: { ...payInfo(), [bank]: number, [bank + 'Name']: name } };
  saveDb();
  res.json({ ok: true });
});

// ----- admin adds or removes money -----
app.post('/api/admin/users/balance', requireAdmin, (req, res) => {
  const key = String(req.body.username || '').toLowerCase(), user = db.users[key];
  const amount = parseAmount(req.body.amount), add = req.body.action === 'add';
  if (!user) return res.status(404).json({ error: 'No such account.' });
  if (!amount || !['add', 'remove'].includes(req.body.action)) return res.status(400).json({ error: 'Enter a whole amount.' });
  if (!add && amount > (user.balance || 0)) return res.status(400).json({ error: 'The balance is lower than that.' });
  user.balance = (user.balance || 0) + (add ? amount : -amount);
  addTx(key, add ? 'credit' : 'debit', amount, { status: 'done', by: req.admin.username });
  saveDb();
  notifyWallet(key, `Admin ${add ? 'added' : 'removed'} ${amount} ETB.`);
  res.json({ ok: true, balance: user.balance });
});

// ----- phone number (asked once from accounts that have none) -----
app.post('/api/phone', requireUser, (req, res) => {
  const user = db.users[req.user.key], phone = cleanPhone(req.body && req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Enter a valid phone number.' });
  if (!user.phone) { user.phone = phone; saveDb(); }
  res.json({ ok: true });
});

// ----- private messages between a player and the admin -----
const KEEP_MS = 3 * 24 * 3600e3;          // messages and payment history are deleted after 3 days
const threadOf = key => db.msgs.filter(m => m.user === key && m.time > Date.now() - KEEP_MS);
function addMsg(user, from, text) {
  db.msgs.push({ id: crypto.randomBytes(8).toString('hex'), user, from, text, time: Date.now(), read: false });
  saveDb();
}
const cleanText = v => String(v || '').trim().slice(0, 500);
app.get('/api/messages', requireUser, (req, res) => {
  const list = threadOf(req.user.key), unread = list.filter(m => m.from === 'admin' && !m.read);
  if (req.query && req.query.peek) {
    const mine = isAdminKey(req.user.key) ? db.msgs.filter(m => m.from === 'user' && !m.read) : unread;
    return res.json({ unread: mine.length });
  }
  unread.forEach(m => { m.read = true; });
  if (unread.length) saveDb();
  res.json({ list });
});
app.post('/api/messages', requireUser, (req, res) => {
  const text = cleanText(req.body && req.body.text);
  if (!text) return res.status(400).json({ error: 'Write a message.' });
  if (limited('msg:' + req.user.key, 30, 3600e3, true)) return res.status(429).json({ error: 'Too many requests. Try again later.' });
  addMsg(req.user.key, 'user', text);
  res.json({ ok: true });
});
app.get('/api/admin/chats', requireAdmin, (_req, res) => {
  res.json(Object.entries(db.users).map(([key, u]) => {
    const list = threadOf(key), last = list[list.length - 1];
    return { username: u.username, phone: u.phone || '', time: last ? last.time : 0, text: last ? last.text : '',
      unread: list.filter(m => m.from === 'user' && !m.read).length };
  }).sort((x, y) => y.time - x.time || x.username.localeCompare(y.username)));
});
app.get('/api/admin/messages', requireAdmin, (req, res) => {
  const list = threadOf(String(req.query.user || '').toLowerCase());
  const unread = list.filter(m => m.from === 'user' && !m.read);
  unread.forEach(m => { m.read = true; });
  if (unread.length) saveDb();
  res.json({ list });
});
app.post('/api/admin/messages', requireAdmin, (req, res) => {
  const key = String((req.body && req.body.username) || '').trim().toLowerCase(), text = cleanText(req.body && req.body.text);
  if (!db.users[key]) return res.status(404).json({ error: 'No such account.' });
  if (!text) return res.status(400).json({ error: 'Write a message.' });
  addMsg(key, 'admin', text);
  res.json({ ok: true });
});

// Deletes anything older than 3 days. Balances are not touched; pending requests stay until handled.
function deleteOld() {
  const cutoff = Date.now() - KEEP_MS;
  const gone = db.tx.filter(t => t.status !== 'pending' && (t.updated || t.created) < cutoff);
  db.msgs = db.msgs.filter(m => m.time > cutoff);
  db.tx = db.tx.filter(t => !gone.includes(t));
  for (const t of gone) if (t.receipt && !t.tg) store.collection('receipts').deleteOne({ _id: t.id }).catch(() => {});
  saveDb();
}

// ----- winning patterns -----
app.get('/api/admin/patterns', requireAdmin, (_req, res) => {
  const on = new Set(activePatterns().map(p => p.id));
  res.json(PATTERNS.map(p => ({ id: p.id, name: p.name, balls: Math.round(p.balls), shape: p.shapes[0], ways: p.shapes.length, on: on.has(p.id) })));
});
app.post('/api/admin/patterns', requireAdmin, (req, res) => {
  const ids = [].concat((req.body && req.body.ids) || []).filter(id => PATTERNS.some(p => p.id === id));
  if (!ids.length) return res.status(400).json({ error: 'Choose at least one pattern.' });
  adminData.settings = { ...adminData.settings, PATTERNS: ids };
  saveDb();
  // players waiting for the next round see the new rules straight away
  Object.values(rooms).filter(r => r.phase === 'JOINING').forEach(r => io.to(channel(r.id)).emit('rules', rulesNow()));
  res.json({ ok: true });
});

// ----- 1. accounts -----
app.get('/api/admin/users', requireAdmin, (req, res) => {
  const q = String(req.query.q || '').toLowerCase().trim();
  const online = onlineMap();
  let list = Object.entries(db.users)
    .filter(([key]) => !q || key.includes(q))
    .map(([key, u]) => ({
      username: u.username, phone: u.phone || null, created: u.created, lastLogin: u.lastLogin || null,
      banned: !!u.banned, isAdmin: isAdminKey(key), balance: u.balance || 0,
      online: online.has(key), room: online.has(key) ? online.get(key).roomId : null
    }))
    .sort((a, b) => (b.online - a.online) || a.username.localeCompare(b.username));
  const total = list.length;
  res.json({ total, users: list.slice(0, 200) });
});

function guardTarget(req, res) {
  const t = findUser(req.body && req.body.username);
  if (!t) { res.status(404).json({ error: 'No such account.' }); return null; }
  if (isAdminKey(t.key)) { res.status(400).json({ error: 'Admin accounts cannot be changed here. Remove the name from ADMIN_USERNAMES first.' }); return null; }
  return t;
}
app.post('/api/admin/users/ban', requireAdmin, (req, res) => {
  const t = guardTarget(req, res); if (!t) return;
  const banned = !!req.body.banned;
  t.user.banned = banned;
  if (banned) forceLogout(t.key, 'This account has been banned.'); else saveDb();
  res.json({ ok: true, banned });
});
app.post('/api/admin/users/delete', requireAdmin, (req, res) => {
  const t = guardTarget(req, res); if (!t) return;
  forceLogout(t.key, 'This account was removed.');
  delete db.users[t.key];
  saveDb();
  res.json({ ok: true });
});
app.post('/api/admin/users/reset-password', requireAdmin, wrap(async (req, res) => {
  const t = guardTarget(req, res); if (!t) return;
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';   // no look-alike characters
  const temp = Array.from(crypto.randomBytes(10), b => alphabet[b % alphabet.length]).join('');
  const { salt, hash } = await hashPassword(temp);
  t.user.salt = salt; t.user.hash = hash;
  forceLogout(t.key, 'Your password was reset by an admin. Log in with the new password.');
  res.json({ ok: true, username: t.user.username, tempPassword: temp });
}));

// ----- 2. live rooms -----
app.get('/api/admin/rooms', requireAdmin, (_req, res) => {
  res.json(Object.values(rooms).map(r => ({
    id: r.id, name: r.name, phase: r.phase, timer: r.timer, game: r.game,
    called: r.called, taken: r.taken.size,
    players: [...r.players.values()].map(p => ({ username: p.name, cards: p.cardIds.length, connected: !!p.socketId }))
  })));
});
app.post('/api/admin/rooms/reset', requireAdmin, (req, res) => {
  const room = rooms[req.body && req.body.roomId];
  if (!room) return res.status(404).json({ error: 'No such room.' });
  io.to(channel(room.id)).emit('notice', room.phase === 'ENDED' ? 'This room was reset by an admin.' : 'This room was reset by an admin. Your stake was returned.');
  if (room.phase !== 'ENDED') refundAll(room);       // a cancelled round gives everyone their stake back
  resetRoom(room);
  res.json({ ok: true });
});
app.post('/api/admin/rooms/kick', requireAdmin, (req, res) => {
  const room = rooms[req.body && req.body.roomId];
  const t = findUser(req.body && req.body.username);
  if (!room || !t) return res.status(404).json({ error: 'Room or player not found.' });
  const ok = removePlayer(room, t.key, 'You were removed from the room by an admin. Your stake was returned.', true);
  res.json({ ok });
});

// ----- 3. announcements -----
app.post('/api/admin/announce', requireAdmin, (req, res) => {
  const message = String((req.body && req.body.message) || '').trim().slice(0, 200);
  const target = String((req.body && req.body.roomId) || 'all');
  if (!message) return res.status(400).json({ error: 'Write a message first.' });
  let reached;
  if (target === 'all') {
    io.emit('announcement', { message });
    reached = io.sockets.sockets.size;
  } else {
    const room = rooms[target];
    if (!room) return res.status(404).json({ error: 'No such room.' });
    io.to(channel(room.id)).emit('announcement', { message });
    reached = [...room.players.values()].filter(p => p.socketId).length;
  }
  res.json({ ok: true, reached });
});

// ----- 4. settings -----
app.get('/api/admin/settings', requireAdmin, (_req, res) => {
  res.json({ settings: S, defaults: DEFAULTS, limits: LIMITS });
});
app.post('/api/admin/settings', requireAdmin, (req, res) => {
  const input = (req.body && req.body.settings) || {};
  const next = { ...S };
  for (const k of Object.keys(DEFAULTS)) {
    if (input[k] === undefined) continue;
    const v = Number(input[k]);
    if (!Number.isInteger(v) || v < LIMITS[k][0] || v > LIMITS[k][1]) {
      return res.status(400).json({ error: `${k} must be a whole number from ${LIMITS[k][0]} to ${LIMITS[k][1]}.` });
    }
    next[k] = v;
  }
  Object.assign(S, next);
  adminData.settings = { ...adminData.settings, ...S };
  saveDb();
  // a lobby already counting down should not wait longer than the new limit
  for (const room of Object.values(rooms)) if (room.phase === 'JOINING') room.timer = Math.min(room.timer, S.JOIN_SECONDS);
  res.json({ ok: true, settings: S });
});

// ----- 5b. bots (labelled helpers; in test mode they count as players and can win) -----
const botView = b => ({ id: b.id, name: b.name, room: b.room, games: b.games, played: b.played, paused: !!b.paused, status: botStatus(b) });
app.get('/api/admin/bots', requireAdmin, (_req, res) => {
  res.json({ testMode: testMode(), bots: adminData.bots.map(botView), rooms: Object.values(rooms).map(r => ({ id: r.id, bots: r.bots.size })) });
});
// test mode on/off: bots count as players, pay a virtual stake and can win
app.post('/api/admin/bots/test', requireAdmin, (req, res) => {
  adminData.botCfg.testMode = !!(req.body && req.body.on);
  saveDb();
  res.json({ ok: true, testMode: testMode() });
});
// add N free bots to a room, each to play a number of games
app.post('/api/admin/bots/add', requireAdmin, (req, res) => {
  const { room: roomId, count, games } = req.body || {};
  const room = rooms[roomId], n = Number(count), g = Number(games);
  if (!room) return res.status(400).json({ error: 'Choose a room.' });
  if (!Number.isInteger(n) || n < 1 || n > BOT_COUNT) return res.status(400).json({ error: 'How many bots: 1 to 100.' });
  if (!Number.isInteger(g) || g < 1 || g > 1000) return res.status(400).json({ error: 'Games each: 1 to 1000.' });
  const free = adminData.bots.filter(b => !b.room || b.games <= 0);
  if (free.length < n) return res.status(400).json({ error: `Only ${free.length} bots are free.` });
  const picked = free.slice(0, n);
  picked.forEach(b => { b.room = room.id; b.games = g; b.paused = false; });
  seatBots(room);
  saveDb();
  res.json({ ok: true, added: picked.map(b => b.id) });
});
// pause or resume one bot ({ id }), or every bot that has a room ({ all: true, paused: true/false })
app.post('/api/admin/bots/pause', requireAdmin, (req, res) => {
  const { id, paused, all } = req.body || {};
  const targets = all ? adminData.bots.filter(b => b.room) : adminData.bots.filter(b => b.id === Number(id));
  if (!targets.length) return res.status(404).json({ error: 'No such bot.' });
  const touched = new Set();
  for (const b of targets) {
    b.paused = typeof paused === 'boolean' ? paused : !b.paused;
    const room = b.room && rooms[b.room];
    if (!room) continue;
    if (b.paused && room.phase === 'JOINING') unseatBot(room, b.id);   // a running game finishes first
    touched.add(room);
  }
  touched.forEach(seatBots);
  saveDb();
  res.json({ ok: true });
});
// rename a bot, change how many games it has left (add or remove), or move it to another room
app.post('/api/admin/bots/edit', requireAdmin, (req, res) => {
  const { id, name, games, room: roomId } = req.body || {};
  const b = adminData.bots.find(x => x.id === Number(id));
  if (!b) return res.status(404).json({ error: 'No such bot.' });
  const nm = String(name === undefined ? b.name : name).replace(/[^\p{L}\p{N} _.-]/gu, '').trim().slice(0, 16);
  if (!nm) return res.status(400).json({ error: 'Enter a name.' });
  const g = games === undefined ? b.games : Number(games);
  if (!Number.isInteger(g) || g < 0 || g > 1000) return res.status(400).json({ error: 'Games must be 0 to 1000.' });
  const target = roomId === undefined ? b.room : (roomId === '' ? null : String(roomId));
  if (target && !rooms[target]) return res.status(400).json({ error: 'No such room.' });
  if (g > 0 && !target) return res.status(400).json({ error: 'Pick a room for a bot that has games to play.' });
  const oldRoom = b.room && rooms[b.room];
  b.name = nm; b.games = g; b.room = g > 0 ? target : null;
  if (oldRoom && (oldRoom.id !== b.room)) unseatBot(oldRoom, b.id);
  [oldRoom, b.room && rooms[b.room]].filter(Boolean).forEach(seatBots);
  saveDb();
  res.json({ ok: true, bot: botView(b) });
});

// ----- 5. round history -----
app.get('/api/admin/history', requireAdmin, (_req, res) => {
  res.json(adminData.history.slice(-100).reverse());
});

const PORT = process.env.PORT || 3000;
let ready = false;
async function start() {
  await loadDb();               // never accept players before the data is loaded
  applySettings();
  for (const room of Object.values(rooms)) { room.timer = S.JOIN_SECONDS; seatBots(room); }
  ready = true;
  deleteOld();
  setInterval(deleteOld, 10 * 60e3);
  listenTelegram();
  server.listen(PORT, '0.0.0.0', () => console.log(`Bingo running on port ${PORT}`));
}
start().catch(e => { console.error('Could not start:', e.message); process.exit(1); });

// Render sends SIGTERM before a restart: return the stakes of unfinished games, then save.
process.once('SIGTERM', async () => {
  if (ready) {
    for (const room of Object.values(rooms)) {
      clearInterval(room.callTimer);
      if (room.phase !== 'ENDED') refundAll(room);
      room.phase = 'ENDED';
    }
    await saveDb();
  }
  await mongo.close().catch(() => {});
  process.exit(0);
});
