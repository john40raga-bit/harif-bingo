<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Harif Bingo</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cinzel:wght@700&family=Figtree:wght@400;600;800&display=swap" rel="stylesheet">
<style>
:root {
  --hall: #14091f;
  --hall-2: #26143a;
  --plum: #1b0e2b;
  --paper: #fbf7ee;
  --ink: #1a1024;
  --mute: #b3a6cc;
  --dab: #e6258f;
  --gold: #e3b85a;
  --gold-d: #8f6b1f;
  --b: #2f6bff; --i: #ee3d48; --n: #e3b85a; --g: #1fa971; --o: #a65cf5;
  --display: "Cinzel", Georgia, "Times New Roman", serif;
  --body: "Figtree", system-ui, -apple-system, "Segoe UI", sans-serif;
  --goldfill: linear-gradient(180deg, #f3d686, #c9992f);
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { background: var(--hall); color: #fff; font-family: var(--body); font-size: 16px; line-height: 1.4; }
.hidden { display: none !important; }
button, input, select { font: inherit; }
:focus-visible { outline: 3px solid var(--gold); outline-offset: 2px; }
.gold { background: linear-gradient(180deg, #f9e8ae, #dcb04c 55%, #9c7424); -webkit-background-clip: text; background-clip: text; color: transparent; }

/* balls */
.ball { --sz: 60px; width: var(--sz); height: var(--sz); border-radius: 50%; background: var(--c); display: grid; place-items: center; flex: none; box-shadow: inset 0 -4px 0 rgba(0,0,0,.18); }
.disc { width: 64%; height: 64%; border-radius: 50%; background: #fff; color: var(--ink); display: grid; place-content: center; text-align: center; line-height: 1; }
.disc small { font-weight: 800; font-size: calc(var(--sz) * .16); }
.disc b { font-family: var(--display); font-weight: 700; font-size: calc(var(--sz) * .3); }
.ball.drop { animation: drop .7s cubic-bezier(.3,1.5,.5,1) backwards; }
@keyframes drop { from { transform: translateY(-120px) scale(.6); opacity: 0; } to { transform: none; opacity: 1; } }

/* shared form bits */
.btn { border: 0; cursor: pointer; border-radius: 12px; padding: 13px 22px; font-weight: 800; font-size: 17px; background: var(--goldfill); color: #1a1005; }
.btn:disabled { opacity: .45; cursor: not-allowed; }
.btn.alt { background: transparent; color: #fff; box-shadow: inset 0 0 0 2px var(--mute); }
.btn.block { width: 100%; }
.link { background: none; border: 0; color: var(--mute); cursor: pointer; text-decoration: underline; padding: 8px; }
.lede { color: var(--mute); margin: 0; }
label { display: block; font-weight: 600; margin: 0 0 6px; }
input[type=text], select.field-select { width: 100%; padding: 13px 14px; border-radius: 12px; border: 0; background: var(--paper); color: var(--ink); font-size: 18px; font-weight: 600; }
.field { margin-bottom: 18px; }
.or { text-align: center; color: var(--mute); margin: 22px 0; }
.joinrow { display: flex; gap: 10px; }
.joinrow input { text-transform: uppercase; letter-spacing: .25em; text-align: center; flex: 1; min-width: 0; }
#boot { text-align: center; padding: 80px 20px; color: var(--mute); }
.sh { font-family: var(--display); font-weight: 700; font-size: clamp(28px, 7vw, 40px); margin: 0 0 8px; }

/* welcome */
#welcome { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 48px 28px; gap: 26px; }
#welcome::before { content: ""; position: fixed; inset: 14px; border: 1px solid var(--gold); pointer-events: none; opacity: .75; }
#welcome::after { content: ""; position: fixed; inset: 22px; border: 1px solid rgba(227,184,90,.3); pointer-events: none; }
.crest { display: flex; gap: 10px; }
.crest .ball { --sz: 58px; box-shadow: 0 0 0 3px var(--gold), inset 0 -4px 0 rgba(0,0,0,.2); }
#welcome h1 { font-family: var(--display); font-weight: 700; font-size: clamp(46px, 13vw, 104px); line-height: 1.02; margin: 0; letter-spacing: .03em; }
#welcome h1 span { display: block; font-size: clamp(18px, 4.5vw, 26px); letter-spacing: .12em; margin-bottom: 10px; }
.tag { margin: 0; color: var(--mute); font-size: 18px; max-width: 30ch; }
.nameinput { width: min(320px, 100%); text-align: center; }

/* stakes */
#stakes { max-width: 560px; margin: 0 auto; padding: 44px 20px; text-align: center; }
.stakegrid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 28px 0 20px; }
.stake { cursor: pointer; border: 0; border-radius: 16px; background: var(--hall-2); color: #fff; padding: 24px 10px 18px; display: grid; justify-items: center; gap: 2px; box-shadow: 0 0 0 1px var(--gold-d); }
.stake b { font-family: var(--display); font-size: 48px; line-height: 1; color: var(--gold); }
.stake span { font-weight: 800; letter-spacing: .2em; }
.stake small { color: var(--mute); margin-top: 8px; }
.stake:active { transform: scale(.98); }
.stake[data-stake="20"] { box-shadow: 0 0 0 2px var(--gold-d); }
.stake[data-stake="50"] { box-shadow: 0 0 0 2px var(--gold), 0 0 0 6px rgba(227,184,90,.22); }
.stake[data-stake="100"] { background: var(--goldfill); color: #1a1005; box-shadow: 0 0 0 2px var(--gold), 0 0 0 6px rgba(227,184,90,.3); }
.stake[data-stake="100"] b { color: #1a1005; }
.stake[data-stake="100"] small { color: #4a3510; }

/* friends */
#friends { max-width: 420px; margin: 0 auto; padding: 40px 20px; }

/* game */
#game { max-width: 520px; margin: 0 auto; padding: 12px 12px 48px; }
.stats { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; margin-bottom: 10px; }
.stat { background: var(--hall-2); border-radius: 14px; padding: 8px 2px 7px; text-align: center; box-shadow: 0 0 0 1px var(--gold-d); min-width: 0; }
.stat span { display: block; font-size: 13px; font-weight: 600; }
.stat b { display: block; font-size: 12px; font-weight: 800; white-space: nowrap; }
.stat:nth-child(1) b, .stat:nth-child(2) b { color: var(--gold); }
.stat:nth-child(3) b { color: #5fe0a0; }
.stat:nth-child(4) b { color: #fff; }
.stat:nth-child(5) b { color: #ff7ab8; }

.board { display: grid; grid-template-columns: repeat(10, 1fr); gap: 5px; margin-bottom: 12px; }
.bn { border: 0; cursor: default; font-weight: 800; font-size: 13px; padding: 5px 0; border-radius: 8px; background: var(--plum); color: #cdbfe6; box-shadow: inset 0 0 0 1px var(--gold-d); }
.board.pick .bn { cursor: pointer; }
.bn.taken { opacity: .3; cursor: not-allowed; text-decoration: line-through; }
.bn.mine, .bn.on { background: var(--goldfill); color: #1a1005; box-shadow: none; }
.bn.last { background: var(--dab); color: #fff; box-shadow: 0 0 0 2px #fff; }

.strip { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; min-height: 66px; }
.caller { display: flex; align-items: center; gap: 8px; flex: none; }
.recent { display: flex; gap: 6px; }
.empty-ball { width: 64px; height: 64px; border-radius: 50%; border: 2px dashed var(--mute); display: grid; place-items: center; color: var(--mute); font-size: 22px; flex: none; }
.status { margin: 0; color: var(--mute); font-size: 14px; flex: 1; min-width: 0; }

.play { display: flex; gap: 14px; align-items: flex-start; }
.cardcol { flex: 1 1 0; min-width: 0; }
.tabs { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; padding: 0 8px; }
.tabs div { background: var(--t); color: #fff; text-align: center; font-family: var(--display); font-weight: 700; font-size: 15px; padding: 4px 0 3px; border-radius: 8px 8px 0 0; }
.tabs div.dark { color: #1a1005; }
.cardno { margin: 8px 0 0; text-align: center; color: var(--mute); font-size: 14px; }
.card { border: 2px solid var(--gold); border-radius: 12px; padding: 8px; background: var(--plum); }
.grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; }
.cell { position: relative; aspect-ratio: 1; border: 0; border-radius: 8px; background: #fff; color: var(--ink); font-weight: 800; font-size: clamp(13px, 4vw, 18px); cursor: pointer; padding: 0; display: grid; place-items: center; }
.cell span { position: relative; z-index: 1; }
.cell::after { content: ""; position: absolute; inset: 6%; border-radius: 50%; background: var(--dab); mix-blend-mode: multiply; opacity: 0; transform: translate(var(--dx), var(--dy)) scale(.3); transition: opacity .12s, transform .18s cubic-bezier(.3,1.6,.5,1); pointer-events: none; }
.cell.marked::after { opacity: .8; transform: translate(var(--dx), var(--dy)) scale(var(--s)); }
.cell.free { background: #f6e7b8; color: var(--gold-d); cursor: default; }
.cell.win { box-shadow: 0 0 0 3px var(--gold); }

.actions { width: 38%; max-width: 170px; display: grid; gap: 12px; padding-top: 30px; }
.act { border: 0; border-radius: 14px; padding: 14px 6px; font-weight: 800; font-size: 19px; cursor: pointer; background: var(--goldfill); color: #1a1005; }
.act:disabled { opacity: .45; cursor: not-allowed; }
.act.bingo { background: var(--dab); color: #fff; font-family: var(--display); font-size: 24px; letter-spacing: .04em; }
.act.ghost { background: var(--hall-2); color: #fff; box-shadow: inset 0 0 0 1px var(--gold-d); }
.act.small { font-size: 15px; padding: 11px 6px; }
.actions select { padding: 11px 8px; border-radius: 14px; border: 0; background: var(--hall-2); color: #fff; font-weight: 600; box-shadow: inset 0 0 0 1px var(--gold-d); }

.below { margin-top: 20px; display: grid; gap: 16px; }
.invite { display: flex; align-items: center; justify-content: space-between; gap: 10px; background: var(--paper); color: var(--ink); border-radius: 12px; padding: 8px 14px; border: 0; cursor: pointer; width: 100%; }
.invite span { font-family: var(--display); font-weight: 700; font-size: 24px; letter-spacing: .12em; }
.invite small { font-weight: 600; color: #6d6a8f; }
.auto { display: flex; gap: 8px; align-items: center; font-weight: 400; margin: 0; }
h2.pl { font-size: 16px; margin: 0 0 8px; }
.players { display: flex; flex-wrap: wrap; gap: 6px; max-height: 180px; overflow: auto; }
.players span { background: var(--hall-2); padding: 5px 11px; border-radius: 99px; font-weight: 600; font-size: 14px; }
.players span.off { opacity: .45; }
.players span.host::before { content: "\2605  "; color: var(--gold); }

/* winner */
#winner { position: fixed; inset: 0; background: rgba(12,6,26,.88); display: grid; place-items: center; padding: 18px; z-index: 5; overflow: auto; }
.panel { background: var(--paper); color: var(--ink); border-radius: 22px; padding: 22px; width: min(92vw, 380px); text-align: center; }
.panel h1 { font-family: var(--display); font-weight: 700; font-size: 52px; margin: 0; color: var(--dab); line-height: 1.1; }
.panel p { font-size: 19px; font-weight: 600; margin: 4px 0 16px; }
.panel .grid { gap: 4px; margin-bottom: 16px; }
.panel .cell { cursor: default; font-size: 16px; background: #fff; box-shadow: inset 0 0 0 1px #e1ddf5; }
.panel .cell.free { background: #f6e7b8; }
.panel .cell.win { box-shadow: 0 0 0 3px var(--gold); }
.panel .row { display: flex; gap: 10px; justify-content: center; }

#toast { position: fixed; left: 50%; bottom: 22px; transform: translate(-50%, 30px); background: #fff; color: var(--ink); padding: 11px 18px; border-radius: 12px; font-weight: 600; opacity: 0; transition: .2s; pointer-events: none; z-index: 9; max-width: 90vw; text-align: center; }
#toast.show { opacity: 1; transform: translate(-50%, 0); }

@media (prefers-reduced-motion: reduce) {
  .ball.drop { animation: none; }
  .cell::after, #toast { transition: none; }
}
</style>
</head>
<body>

<p id="boot">Connecting…</p>

<main id="welcome" class="hidden">
  <div class="crest" aria-hidden="true">
    <div class="ball drop" style="--c:var(--b);animation-delay:.1s"><div class="disc"><b>B</b></div></div>
    <div class="ball drop" style="--c:var(--i);animation-delay:.25s"><div class="disc"><b>I</b></div></div>
    <div class="ball drop" style="--c:var(--n);animation-delay:.4s"><div class="disc"><b>N</b></div></div>
    <div class="ball drop" style="--c:var(--g);animation-delay:.55s"><div class="disc"><b>G</b></div></div>
    <div class="ball drop" style="--c:var(--o);animation-delay:.7s"><div class="disc"><b>O</b></div></div>
  </div>
  <h1 class="gold"><span>Welcome to</span>Harif Bingo</h1>
  <p class="tag">Pick your stake and take a seat at the table.</p>
  <input id="name" class="nameinput" type="text" maxlength="20" placeholder="Your name" aria-label="Your name" autocomplete="nickname">
  <button id="enter" class="btn">Enter the hall</button>
</main>

<main id="stakes" class="hidden">
  <h2 class="sh gold">Choose your stake</h2>
  <p class="lede">Every stake has its own table. Pick one to sit down.</p>
  <div class="stakegrid">
    <button class="stake" data-stake="10"><b>10</b><span>ETB</span><small>Open table</small></button>
    <button class="stake" data-stake="20"><b>20</b><span>ETB</span><small>Open table</small></button>
    <button class="stake" data-stake="50"><b>50</b><span>ETB</span><small>Open table</small></button>
    <button class="stake" data-stake="100"><b>100</b><span>ETB</span><small>Open table</small></button>
  </div>
  <button id="friendsbtn" class="link">Playing with friends? Start or join a private table</button><br>
  <button id="stakesback" class="link">Back</button>
</main>

<main id="friends" class="hidden">
  <h2 class="sh gold">Private table</h2>
  <p class="lede" style="margin-bottom:22px">Play with friends using a table code.</p>
  <div class="field">
    <label for="fname">Your name</label>
    <input id="fname" type="text" maxlength="20" autocomplete="nickname">
  </div>
  <div class="field">
    <label for="fstake">Stake</label>
    <select id="fstake" class="field-select" style="width:100%;padding:13px 14px;border-radius:12px;border:0;background:var(--paper);color:var(--ink);font-size:18px;font-weight:600">
      <option value="10">10 ETB</option><option value="20">20 ETB</option><option value="50">50 ETB</option><option value="100">100 ETB</option>
    </select>
  </div>
  <button id="create" class="btn block">Start a private table</button>
  <p class="or">or join a friend's table</p>
  <div class="joinrow">
    <input id="joincode" type="text" maxlength="4" placeholder="CODE" aria-label="Table code" autocapitalize="characters" autocomplete="off">
    <button id="join" class="btn alt">Join table</button>
  </div>
  <p style="text-align:center;margin:18px 0 0"><button id="friendsback" class="link">Back</button></p>
</main>

<main id="game" class="hidden">
  <div class="stats">
    <div class="stat"><span>Wallet</span><b id="s-wallet">0 ETB</b></div>
    <div class="stat"><span>Stake</span><b id="s-stake"></b></div>
    <div class="stat"><span>Win</span><b id="s-win"></b></div>
    <div class="stat"><span>Players</span><b id="s-players"></b></div>
    <div class="stat"><span>Timer</span><b id="s-timer">—</b></div>
  </div>

  <div id="board" class="board" aria-label="Card numbers"></div>

  <div class="strip">
    <div id="caller" class="caller"></div>
    <p id="status" class="status"></p>
  </div>

  <div class="play">
    <div class="cardcol">
      <div class="tabs">
        <div style="--t:var(--b)">B</div><div style="--t:var(--i)">I</div><div class="dark" style="--t:var(--n)">N</div><div style="--t:var(--g)">G</div><div style="--t:var(--o)">O</div>
      </div>
      <div class="card"><div id="grid" class="grid"></div></div>
      <p id="cardno" class="cardno"></p>
    </div>
    <div class="actions">
      <button id="start" class="act">START</button>
      <button id="bingo" class="act bingo hidden">BINGO!</button>
      <button id="draw" class="act small hidden">Next number</button>
      <select id="auto" class="hidden" aria-label="Automatic calling">
        <option value="0">Manual calling</option>
        <option value="5">Auto: every 5s</option>
        <option value="10">Auto: every 10s</option>
        <option value="20">Auto: every 20s</option>
      </select>
      <button id="newgame" class="act small hidden">New game</button>
      <button id="back" class="act ghost">Back</button>
    </div>
  </div>

  <div class="below">
    <button id="code" class="invite hidden" title="Copy invite link"><span id="codetxt"></span><small>Copy invite link</small></button>
    <label class="auto"><input id="autodab" type="checkbox"> Dab called numbers for me</label>
    <div>
      <h2 id="playerhead" class="pl">Players</h2>
      <div id="players" class="players"></div>
    </div>
  </div>
</main>

<div id="winner" class="hidden" role="dialog" aria-modal="true" aria-labelledby="wtitle">
  <div class="panel">
    <h1 id="wtitle">BINGO!</h1>
    <p id="wname"></p>
    <div id="wgrid" class="grid"></div>
    <div class="row">
      <button id="wnew" class="btn hidden">Play again</button>
      <button id="wclose" class="btn alt" style="color:var(--ink);box-shadow:inset 0 0 0 2px #cfcaf0">Close</button>
    </div>
  </div>
</div>

<div id="toast" role="status"></div>

<script src="/socket.io/socket.io.js"></script>
<script>
(() => {
  const L = 'BINGO';
  const $ = (s) => document.querySelector(s);
  const socket = io();

  let me = null;      // { code, playerId }
  let you = null;     // { card, marks:Set, joinIndex }
  let st = null;      // latest room state from the server
  let dismissed = false;
  let countTimer = null;
  let timerAt = 0;
  let timerKind = null;
  let autoDab = localStorage.getItem('bingo-autodab') === '1';

  try { me = JSON.parse(sessionStorage.getItem('bingo-session') || 'null'); } catch (e) { me = null; }
  const saveSession = () => {
    if (me) sessionStorage.setItem('bingo-session', JSON.stringify(me));
    else sessionStorage.removeItem('bingo-session');
  };

  /* ---------- helpers ---------- */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }
  function show(which) {
    $('#boot').classList.add('hidden');
    ['welcome', 'stakes', 'friends', 'game'].forEach((id) => $('#' + id).classList.toggle('hidden', id !== which));
  }
  const letterOf = (n) => L[Math.floor((n - 1) / 15)];
  const ballEl = (n, size, drop) => {
    const el = document.createElement('div');
    const l = letterOf(n);
    el.className = 'ball' + (drop ? ' drop' : '');
    el.style.setProperty('--c', `var(--${l.toLowerCase()})`);
    el.style.setProperty('--sz', size + 'px');
    el.innerHTML = `<div class="disc"><small>${l}</small><b>${n}</b></div>`;
    return el;
  };
  const calledSet = () => new Set(st.drawn.slice(you.joinIndex));
  const jitter = (el, i) => {
    el.style.setProperty('--dx', (((i * 53) % 9) - 4) * 0.5 + 'px');
    el.style.setProperty('--dy', (((i * 29) % 9) - 4) * 0.5 + 'px');
    el.style.setProperty('--s', (0.9 + ((i * 13) % 5) * 0.04).toFixed(2));
  };
  function getName(input) {
    const name = input.value.trim();
    if (!name) { toast('Enter your name first.'); input.focus(); return null; }
    localStorage.setItem('bingo-name', name);
    $('#name').value = name;
    $('#fname').value = name;
    return name;
  }

  /* ---------- entering a table ---------- */
  function enter(res) {
    if (!res.ok) { toast(res.error || 'Something went wrong.'); return false; }
    me = { code: res.code, playerId: res.you.playerId };
    saveSession();
    setYou(res.you);
    show('game');
    history.replaceState(null, '', location.pathname);
    return true;
  }

  const params = new URLSearchParams(location.search);
  $('#name').value = $('#fname').value = localStorage.getItem('bingo-name') || '';
  if (params.get('room')) $('#joincode').value = params.get('room').toUpperCase().slice(0, 4);

  // welcome -> stakes
  $('#enter').onclick = () => { if (getName($('#name'))) showStakes(); };
  $('#name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#enter').click(); });

  // stakes -> public table
  function refreshCounts() {
    socket.emit('table_counts', null, (res) => {
      if (!res || !res.ok) return;
      document.querySelectorAll('.stake').forEach((b) => {
        const n = res.counts[b.dataset.stake] || 0;
        b.querySelector('small').textContent = n ? `${n} waiting` : 'Open table';
      });
    });
  }
  function showStakes() {
    show('stakes');
    refreshCounts();
    clearInterval(countTimer);
    countTimer = setInterval(() => {
      if ($('#stakes').classList.contains('hidden')) clearInterval(countTimer);
      else refreshCounts();
    }, 5000);
  }
  document.querySelectorAll('.stake').forEach((b) => {
    b.onclick = () => {
      const name = getName($('#name'));
      if (!name) return show('welcome');
      socket.emit('quick_join', { name, stake: Number(b.dataset.stake) }, enter);
    };
  });
  $('#stakesback').onclick = () => show('welcome');
  $('#friendsbtn').onclick = () => show('friends');

  // private tables
  $('#friendsback').onclick = showStakes;
  $('#create').onclick = () => {
    const name = getName($('#fname'));
    if (name) socket.emit('create_room', { name, stake: Number($('#fstake').value) }, enter);
  };
  const join = () => {
    const name = getName($('#fname'));
    if (!name) return;
    const code = $('#joincode').value.trim();
    if (code.length < 4) return toast('Table codes have 4 characters.');
    socket.emit('join_room', { name, code }, enter);
  };
  $('#join').onclick = join;
  $('#joincode').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });

  /* ---------- connection ---------- */
  socket.on('connect', () => {
    if (me) {
      socket.emit('rejoin', me, (res) => {
        if (res.ok) enter(res);
        else { me = null; you = null; st = null; saveSession(); show('welcome'); toast(res.error); }
      });
    } else if (!$('#boot').classList.contains('hidden')) {
      show(params.get('room') ? 'friends' : 'welcome');
    }
  });
  socket.on('state', (s) => {
    st = s;
    timerKind = s.timer ? s.timer.kind : null;
    timerAt = Date.now() + (s.timer ? s.timer.ms : 0);
    if (s.state !== 'ended') dismissed = false;
    render();
    dabForMe();
  });
  socket.on('you', setYou);

  /* ---------- card ---------- */
  function setYou(y) {
    you = { card: y.card, cardNo: y.cardNo, marks: new Set(y.marks), joinIndex: y.joinIndex };
    buildCard();
    render();
  }
  function buildCard() {
    const grid = $('#grid');
    grid.replaceChildren();
    you.card.forEach((n, i) => {
      const b = document.createElement('button');
      b.className = 'cell' + (n === 0 ? ' free marked' : '');
      b.innerHTML = `<span>${n === 0 ? '★' : n}</span>`;
      jitter(b, i);
      if (n !== 0) b.onclick = () => clickCell(n);
      grid.appendChild(b);
    });
  }
  function clickCell(n) {
    if (!st || st.state !== 'playing') return toast('The game has not started yet.');
    if (!calledSet().has(n)) return toast(`${letterOf(n)}${n} has not been called yet.`);
    sendMark(n, !you.marks.has(n));
  }
  function sendMark(n, on) {
    socket.emit('mark', { n, on }, (res) => {
      if (res && res.ok) { you.marks = new Set(res.marks); paintCard(); }
      else if (res && res.error) toast(res.error);
    });
  }
  function dabForMe() {
    if (!autoDab || !st || !you || st.state !== 'playing') return;
    const called = calledSet();
    you.card.forEach((n) => { if (n && called.has(n) && !you.marks.has(n)) sendMark(n, true); });
  }
  function paintCard() {
    if (!you) return;
    [...$('#grid').children].forEach((el, i) => {
      const n = you.card[i];
      const on = n === 0 || you.marks.has(n);
      el.classList.toggle('marked', on);
      el.setAttribute('aria-pressed', String(on));
      el.setAttribute('aria-label', n === 0 ? 'Free space' : `${letterOf(n)} ${n}`);
    });
  }

  /* ---------- number board: card picker (1-100) while waiting, called numbers (1-75) in play ---------- */
  const boardCells = [];
  (function buildBoard() {
    const board = $('#board');
    for (let n = 1; n <= 100; n++) {
      const cell = document.createElement('button');
      cell.textContent = n;
      cell.onclick = () => pickCard(n);
      boardCells[n] = cell;
      board.appendChild(cell);
    }
  })();
  function pickCard(n) {
    if (!st || st.state !== 'lobby' || (you && n === you.cardNo)) return;
    socket.emit('pick_card', { n }, (res) => {
      if (res.ok) setYou(res.you);
      else toast(res.error);
    });
  }

  /* ---------- timer box ---------- */
  function tick() {
    const el = $('#s-timer');
    if (!st) return;
    if (timerKind) el.textContent = Math.max(0, Math.ceil((timerAt - Date.now()) / 1000)) + 's';
    else el.textContent = st.state === 'playing' ? 'Manual' : '—';
  }
  setInterval(tick, 250);

  /* ---------- render ---------- */
  function render() {
    if (!st || !you || !me) return;
    const isHost = st.hostId === me.playerId;
    const online = st.players.filter((p) => p.connected).length;
    const lobby = st.state === 'lobby';
    const playing = st.state === 'playing';
    const ended = st.state === 'ended';

    $('#s-stake').textContent = `${st.stake} ETB`;
    $('#s-win').textContent = `${st.stake * online} ETB`;
    $('#s-players').textContent = String(online);
    tick();

    $('#code').classList.toggle('hidden', st.isPublic);
    $('#codetxt').textContent = st.code;

    const last = st.drawn[st.drawn.length - 1];
    $('#status').textContent =
      lobby ? (st.isPublic
        ? (online < 2 ? 'Waiting for another player to join.' : 'Pick your card, then press START.')
        : (isHost ? 'Share the code, pick your card, then press START.' : 'Pick your card while you wait for the host.'))
      : playing ? (st.drawn.length ? `${st.drawn.length} of 75 numbers called.` : 'The first number is coming up.')
      : (st.winner ? `${st.winner.name} called bingo.` : 'All numbers have been called.');

    // caller: rebuild only when the last number changes so the drop plays once
    const box = $('#caller');
    const key = st.state + ':' + (last || 0);
    if (box.dataset.key !== key) {
      box.dataset.key = key;
      box.replaceChildren();
      if (!last) {
        const e = document.createElement('div');
        e.className = 'empty-ball';
        e.textContent = '?';
        box.appendChild(e);
      } else {
        box.appendChild(ballEl(last, 64, true));
        const rec = document.createElement('div');
        rec.className = 'recent';
        st.drawn.slice(-4, -1).reverse().forEach((n) => rec.appendChild(ballEl(n, 34)));
        box.appendChild(rec);
      }
    }

    paintCard();
    $('#cardno').textContent = you.cardNo ? `Card no. ${you.cardNo}` : '';
    $('#autodab').checked = autoDab;

    // board: card picker while waiting, called numbers once the game runs
    const drawn = new Set(st.drawn);
    const taken = new Set(st.taken);
    $('#board').classList.toggle('pick', lobby);
    boardCells.forEach((cell, n) => {
      let cls = 'bn';
      if (lobby) {
        if (n === you.cardNo) cls += ' mine';
        else if (taken.has(n)) cls += ' taken';
      } else {
        if (drawn.has(n)) cls += ' on';
        if (n === last) cls += ' last';
      }
      cell.className = cls;
      cell.classList.toggle('hidden', !lobby && n > 75);
      cell.setAttribute('aria-label', lobby ? `Card ${n}` : `Number ${n}`);
    });

    // buttons
    const start = $('#start');
    start.classList.toggle('hidden', !lobby);
    const meP = st.players.find((p) => p.id === me.playerId);
    const ready = !!(meP && meP.ready);
    if (st.isPublic) { start.textContent = ready ? 'READY ✓' : 'START'; start.disabled = online < 2; }
    else { start.textContent = isHost ? 'START' : 'WAITING'; start.disabled = !isHost; }
    $('#bingo').classList.toggle('hidden', !playing);
    const manager = isHost && !st.isPublic;
    $('#draw').classList.toggle('hidden', !(manager && playing));
    $('#auto').classList.toggle('hidden', !(manager && playing));
    $('#auto').value = String(st.autoSeconds || 0);
    $('#newgame').classList.toggle('hidden', !(manager && ended));

    // players
    $('#playerhead').textContent = `Players (${st.players.length})`;
    const list = $('#players');
    list.replaceChildren();
    st.players.forEach((p) => {
      const s = document.createElement('span');
      s.textContent = p.name + (p.id === me.playerId ? ' (you)' : '') + (lobby && st.isPublic && p.ready ? ' ✓' : '');
      if (!p.connected) s.classList.add('off');
      if (p.id === st.hostId && !st.isPublic) s.classList.add('host');
      list.appendChild(s);
    });

    // winner overlay
    const w = st.winner;
    const showWin = ended && w && !dismissed;
    $('#winner').classList.toggle('hidden', !showWin);
    if (showWin) {
      $('#wname').textContent = w.id === me.playerId ? 'You won! Nice dabbing.' : `${w.name} won this round.`;
      const g = $('#wgrid');
      g.replaceChildren();
      w.card.forEach((n, i) => {
        const c = document.createElement('div');
        c.className = 'cell' + (w.line.includes(i) ? ' win marked' : '') + (n === 0 ? ' free' : '');
        jitter(c, i);
        c.innerHTML = `<span>${n === 0 ? '★' : n}</span>`;
        g.appendChild(c);
      });
      $('#wnew').classList.toggle('hidden', !manager);
    }
  }

  /* ---------- buttons ---------- */
  $('#start').onclick = () => {
    if (st && st.isPublic) {
      const mp = st.players.find((p) => p.id === me.playerId);
      socket.emit('ready', { on: !(mp && mp.ready) });
    } else socket.emit('start_game');
  };
  $('#draw').onclick = () => socket.emit('draw');
  $('#auto').onchange = (e) => socket.emit('set_auto', { seconds: Number(e.target.value) });
  $('#newgame').onclick = () => socket.emit('new_game');
  $('#wnew').onclick = () => socket.emit('new_game');
  $('#wclose').onclick = () => { dismissed = true; $('#winner').classList.add('hidden'); };
  $('#bingo').onclick = () => socket.emit('claim', null, (res) => { if (!res.ok) toast(res.error); });
  $('#autodab').onchange = (e) => {
    autoDab = e.target.checked;
    localStorage.setItem('bingo-autodab', autoDab ? '1' : '0');
    dabForMe();
  };
  $('#back').onclick = () => {
    if (st && st.state === 'playing' && !confirm('Leave this game?')) return;
    socket.emit('leave_room', null, () => {
      me = null; you = null; st = null; saveSession();
      $('#caller').dataset.key = '';
      $('#winner').classList.add('hidden');
      showStakes();
    });
  };
  $('#code').onclick = async () => {
    const url = `${location.origin}/?room=${st.code}`;
    try { await navigator.clipboard.writeText(url); toast('Invite link copied.'); }
    catch (e) { toast(`Invite link: ${url}`); }
  };
})();
</script>
</body>
</html>
