// Tests du serveur multijoueur : vraies connexions WebSocket, temps simulé.
// Nécessite les dépendances du serveur :  npm install --prefix monopoly-server
const test = require('node:test');
const assert = require('node:assert/strict');
process.env.QUIET = '1';
process.env.SNAPSHOT_SECRET = 'secret-de-test-assez-long';
const { server, rooms, stop } = require('../monopoly-server/server.js');

let base;
test.before(() => new Promise(r => server.listen(0, () => { base = 'localhost:' + server.address().port; r(); })));
test.after(() => stop());

// Petit client de test : garde tous les messages reçus, permet d'en attendre un.
function client() {
  const ws = new WebSocket('ws://' + base);
  const c = { ws, msgs: [], waiters: [] };
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    c.msgs.push(m);
    c.waiters = c.waiters.filter(w => { if (w.pred(m)) { w.res(m); return false; } return true; });
  };
  c.send = m => ws.send(JSON.stringify(m));
  c.wait = (pred, ms = 3000) => {
    if (typeof pred === 'string') { const t = pred; pred = m => m.type === t; }
    const found = c.msgs.find(pred);
    if (found) { c.msgs.splice(c.msgs.indexOf(found), 1); return Promise.resolve(found); }
    return new Promise((res, rej) => {
      const w = { pred, res: m => { c.msgs.splice(c.msgs.indexOf(m), 1); clearTimeout(w.t); res(m); } };
      w.t = setTimeout(() => rej(new Error('attente dépassée : ' + pred)), ms);
      c.waiters.push(w);
    });
  };
  c.clear = () => { c.msgs = []; };
  c.open = new Promise(r => { ws.onopen = r; });
  c.close = () => new Promise(r => { ws.onclose = r; ws.close(); });
  return c;
}

async function lobbyWithTwo() {
  const a = client(), b = client();
  await a.open; await b.open;
  a.send({ type: 'create_room', name: 'Antoine', pawn: '🎩' });
  const ja = await a.wait('joined');
  b.send({ type: 'join_room', code: ja.code.toLowerCase(), name: 'Bob', pawn: '🚂' });
  const jb = await b.wait('joined');
  await a.wait(m => m.type === 'lobby' && m.seats.length === 2);
  return { a, b, ja, jb, code: ja.code, room: () => rooms.get(ja.code) };
}
async function started() {
  const x = await lobbyWithTwo();
  x.a.send({ type: 'start' });
  x.ga = await x.a.wait('game'); x.gb = await x.b.wait('game');
  return x;
}

test('sert le jeu, pas les éditeurs ni le code du serveur', async () => {
  const get = p => fetch('http://' + base + p);
  assert.equal((await get('/')).status, 200);
  assert.match(await (await get('/engine.js')).text(), /MonoEngine/);
  assert.equal((await get('/images/alerte.png')).headers.get('content-type'), 'image/png');
  assert.equal((await get('/monopoly-editor.html')).status, 404);
  assert.equal((await get('/monopoly-server/server.js')).status, 404);
  assert.equal((await get('/images/..%2fserver.js')).status, 404);
  assert.equal((await get('/sons/cases/inexistant.mp3')).status, 404);
  assert.equal((await get('/sons/..%2fengine.js')).status, 404);
  assert.equal((await get('/sons/cases/x.exe')).status, 404);
  assert.equal((await get('/health')).status, 200);
});

test('lobby : réglages réservés à l\'hôte, lancement, plateau officiel par défaut', async () => {
  const { a, b, room } = await lobbyWithTwo();
  b.send({ type: 'lobby_config', config: { startMoney: 9999 } });
  await b.wait('error');
  a.send({ type: 'lobby_config', config: { startMoney: 2000, auctions: false, timerSec: 60 } });
  const l = await b.wait(m => m.type === 'lobby' && m.config.startMoney === 2000);
  assert.equal(l.timerSec, 60);
  b.send({ type: 'start' }); await b.wait('error');
  a.send({ type: 'start' });
  const g = await b.wait('game');
  assert.equal(g.board[0].name, 'Entrée sanctuaire');
  assert.equal(g.state.players[1].money, 2000);
  assert.equal(g.state.secret, undefined);
  assert.equal(g.state.board, undefined);                  // plateau envoyé à part
  assert.equal(g.state.stats.players.length, 2);                // stats envoyées aux joueurs (bouton 📊)
  assert.equal(room().state.config.auctions, false);
  a.ws.close(); b.ws.close();
});

test('lobby : un même pion emoji ne peut pas être pris deux fois', async () => {
  const a = client(), b = client(); await a.open; await b.open;
  a.send({ type: 'create_room', name: 'A', pawn: '🐉' });
  const ja = await a.wait('joined');
  b.send({ type: 'join_room', code: ja.code, name: 'B', pawn: '🐉' });
  const l = await b.wait(m => m.type === 'lobby' && m.seats.length === 2);
  assert.notEqual(l.seats[1].pawn, '🐉');
  b.send({ type: 'lobby_me', pawn: '🐉' });
  assert.match((await b.wait('error')).message, /déjà pris/);
  a.ws.close(); b.ws.close();
});

test('pions en image : envoyés une seule fois, jamais dans les mises à jour', async () => {
  const a = client(), b = client(); await a.open; await b.open;
  const img = 'data:image/png;base64,' + 'A'.repeat(4000);
  a.send({ type: 'create_room', name: 'A', pawn: img });
  const ja = await a.wait('joined');
  b.send({ type: 'join_room', code: ja.code, name: 'B', pawn: '🚂' });
  await a.wait(m => m.type === 'lobby' && m.seats.length === 2);
  a.send({ type: 'start' });
  const g = await b.wait('game');
  assert.equal(g.pawns[0], img);
  assert.equal(g.state.players[0].pawn, 'img:0');
  a.send({ type: 'act', action: { type: 'roll' } });
  const u = await b.wait('update');
  assert.ok(!JSON.stringify(u).includes('data:image'));
  a.ws.close(); b.ws.close();
});

test('actions : chacun son tour, mises à jour diffusées à tous', async () => {
  const { a, b } = await started();
  b.send({ type: 'act', action: { type: 'roll' } });
  const e = await b.wait('error');
  assert.match(e.message, /pas votre tour/);
  a.send({ type: 'act', action: { type: 'roll' } });
  const ua = await a.wait('update'), ub = await b.wait('update');
  assert.equal(ua.v, ub.v);
  assert.ok(ub.events.some(ev => ev.t === 'dice'));
  assert.equal(ub.state.secret, undefined);
  assert.equal(ub.state.board, undefined);
  a.ws.close(); b.ws.close();
});

test('reconnexion avec la clé secrète, place gardée ; mauvaise clé refusée', async () => {
  const { a, b, code, jb } = await started();
  await b.close();
  const meta = await a.wait(m => m.type === 'meta' && !m.meta.seats[1].connected);
  assert.ok(meta.meta.seats[1].graceLeft > 0);
  const b2 = client(); await b2.open;
  b2.send({ type: 'resume', code, token: 'fausse-cle' });
  assert.equal((await b2.wait('resume_failed')).reason, 'unknown_seat');
  b2.send({ type: 'resume', code, token: jb.token });
  assert.equal((await b2.wait('joined')).seat, 1);
  await b2.wait('game');
  a.ws.close(); b2.ws.close();
});

test('sauvegarde : restauration après perte du salon, falsification refusée', async () => {
  const { a, b, code, ja, jb, ga } = await started();
  a.send({ type: 'act', action: { type: 'roll' } });
  await a.wait('update');
  const s = await a.wait('snapshot');                       // envoyée au lancement
  assert.ok(!s.blob.includes('Antoine'));                   // chiffrée : illisible
  a.ws.close(); b.ws.close();
  rooms.delete(code);                                       // « Render a redémarré »

  const c = client(); await c.open;
  c.send({ type: 'resume', code, token: ja.token });
  await c.wait('resume_failed');
  const tampered = s.blob.slice(0, -4) + (s.blob.endsWith('AAAA') ? 'BBBB' : 'AAAA');
  c.send({ type: 'restore', snapshot: tampered, board: ga.board, cards: ga.cards, pawns: ga.pawns });
  assert.equal((await c.wait('error')).code, 'bad_snapshot');
  const board2 = JSON.parse(JSON.stringify(ga.board)); board2[39].rents[0] = 1;
  c.send({ type: 'restore', snapshot: s.blob, board: board2, cards: ga.cards, pawns: ga.pawns });
  assert.equal((await c.wait('error')).code, 'bad_snapshot');
  c.send({ type: 'restore', snapshot: s.blob, board: ga.board, cards: ga.cards, pawns: ga.pawns });
  await c.wait('restored');
  c.send({ type: 'resume', code, token: ja.token });
  assert.equal((await c.wait('joined')).seat, 0);
  const g = await c.wait('game');
  assert.equal(g.state.players[0].name, 'Antoine');
  const d = client(); await d.open;
  d.send({ type: 'resume', code, token: jb.token });
  assert.equal((await d.wait('joined')).seat, 1);
  c.ws.close(); d.ws.close();
});

test('pause de l\'hôte : plus aucune action jusqu\'à la reprise', async () => {
  const { a, b } = await started();
  b.send({ type: 'host', cmd: 'pause' }); await b.wait('error');
  a.send({ type: 'host', cmd: 'pause' });
  await b.wait(m => m.type === 'meta' && m.meta.paused);
  a.send({ type: 'act', action: { type: 'roll' } });
  assert.match((await a.wait('error')).message, /pause/);
  a.send({ type: 'host', cmd: 'resume' });
  await b.wait(m => m.type === 'meta' && !m.meta.paused);
  a.send({ type: 'act', action: { type: 'roll' } });
  await b.wait('update');
  a.ws.close(); b.ws.close();
});

test('« Je m\'absente » : ses tours sont joués prudemment', async () => {
  const { a, b, room } = await started();
  a.send({ type: 'presence', away: true });
  await b.wait(m => m.type === 'meta' && m.meta.seats[0].away);
  const r = room();
  for (let i = 0; i < 20 && r.state.current === 0; i++) r.tick(Date.now() + 5000 * (i + 1));
  assert.equal(r.state.current, 1);                          // son tour a été joué et fini
  assert.equal(r.state.players[0].properties.length, 0);     // le mode auto n'achète jamais
  a.ws.close(); b.ws.close();
});

test('minuteur : action par défaut à l\'expiration, puis mode absent', async () => {
  const { a, b, room } = await started();
  a.send({ type: 'host', cmd: 'timer', value: 30 });
  await a.wait('meta');
  const r = room();
  const seq = r.state.seq;
  r.tick(Date.now() + 31000);
  assert.equal(r.state.seq, seq + 1);                        // lancer joué pour lui
  r.tick(Date.now() + 62000);
  assert.ok(r.seats[0].away);                                // 2e expiration → absent
  a.ws.close(); b.ws.close();
});

test('déconnexion prolongée : l\'hôte décide (auto / retirer)', async () => {
  const { a, b, room } = await started();
  const r = room();
  const E = require('../engine.js');
  for (let i = 0; i < 50 && r.state.current === 0; i++) {       // on joue le tour d'Antoine
    const who = E.awaiting(r.state)[0];
    assert.equal(r.act(who, E.autoAction(r.state, who)), null);
  }
  assert.equal(r.state.current, 1);
  await b.close();
  await a.wait(m => m.type === 'meta' && !m.meta.seats[1].connected);
  r.timerSec = 0; r.deadline = null;
  r.tick(Date.now() + 121000);
  assert.ok(r.seats[1].needsDecision);
  a.send({ type: 'host', cmd: 'remove', seat: 1 });
  await a.wait(m => m.type === 'update' && m.state.phase === 'ended');
  a.ws.close();
});

test('messages hostiles ignorés proprement', async () => {
  const { a, b } = await started();
  a.ws.send('pas du json');
  await a.wait('error');
  a.send({ type: 'act', action: { type: '__proto__' } });
  await a.wait('error');
  a.send({ type: 'act', action: { type: 'end_by_worth' } });   // réservé au serveur
  await a.wait('error');
  a.send({ type: 'chat', text: '<img src=x onerror=alert(1)>' + 'x'.repeat(1000) });
  const c = await b.wait('chat');
  assert.ok(c.msg.text.length <= 300);
  a.ws.close(); b.ws.close();
});

test('lobby : chacun garde son identité quand un joueur quitte le salon (bug du 30/10)', async () => {
  const { a, b, code } = await lobbyWithTwo();
  const c = client(); await c.open;
  c.send({ type: 'join_room', code, name: 'Kage', pawn: '🐉' });
  assert.equal((await c.wait('joined')).seat, 2);
  await c.wait(m => m.type === 'lobby' && m.seats.length === 3);
  b.send({ type: 'leave' });                                // Bob (place 1) part : Kage devient la place 1
  const l = await c.wait(m => m.type === 'lobby' && m.seats.length === 2);
  assert.equal(l.you, 1);
  assert.equal(l.seats[l.you].name, 'Kage');
  const la = await a.wait(m => m.type === 'lobby' && m.seats.length === 2);
  assert.equal(la.you, 0);
  c.send({ type: 'lobby_me', name: 'Kage2' });             // et le serveur agit bien sur sa place
  const l2 = await a.wait(m => m.type === 'lobby' && m.seats.some(s => s.name === 'Kage2'));
  assert.equal(l2.seats[1].name, 'Kage2');
  await a.close(); await b.close(); await c.close();
});

test('salon : 8 joueurs maximum', async () => {
  const { a, code } = await lobbyWithTwo();
  const pawns = ['🐕', '🚗', '⛵', '👢', '🎸', '🍕', '🐉'];
  for (let i = 0; i < 6; i++) {
    const c = client(); await c.open;
    c.send({ type: 'join_room', code, name: 'J' + (i + 3), pawn: pawns[i] });
    await c.wait('joined');
  }
  await a.wait(m => m.type === 'lobby' && m.seats.length === 8);
  const z = client(); await z.open;
  z.send({ type: 'join_room', code, name: 'Neuvième', pawn: pawns[6] });
  const e = await z.wait('error');
  assert.match(e.message || e.error || JSON.stringify(e), /8 joueurs/);
  a.send({ type: 'start' });
  const g = await a.wait('game');
  assert.equal(g.state.players.length, 8);
});

test('salon : le genre choisi passe dans la partie (historique accordé)', async () => {
  const { a, b } = await lobbyWithTwo();
  b.send({ type: 'lobby_me', gender: 'f' });
  const L = await a.wait(m => m.type === 'lobby' && m.seats[1] && m.seats[1].gender === 'f');
  assert.equal(L.seats[0].gender, 'm');
  a.send({ type: 'start' });
  const g = await a.wait('game');
  assert.deepEqual(g.state.players.map(p => p.gender), ['m', 'f']);
});

// ── Audit du 12/11/2026 ─────────────────────────────────────────────────────
// Envoie des octets bruts au serveur (requête ou trame qu'un navigateur n'enverrait jamais).
function raw(chunks, waitMs = 250) {
  return new Promise(res => {
    const port = Number(base.split(':')[1]);
    const s = require('node:net').connect(port, '127.0.0.1');
    let out = '';
    s.on('data', d => { out += d; });
    s.on('error', () => {});
    s.on('close', () => res(out));
    (async () => {
      for (const c of chunks) { s.write(c); await new Promise(r => setTimeout(r, 120)); }
      setTimeout(() => s.destroy(), waitMs);
    })();
  });
}

test('le serveur survit aux requêtes et aux trames mal formées (audit du 12/11)', async () => {
  // 1. Adresse mal formée : avant, new URL() levait une exception qui arrêtait le serveur.
  for (const p of ['//', 'http://[']) {
    const rep = await raw([`GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`]);
    assert.match(rep, /^HTTP\/1\.1 400 /);
  }
  // 2. Message de plus de 3 Mo : la connexion fautive est fermée, pas le serveur.
  const big = client(); await big.open;
  const closed = new Promise(r => { big.ws.onclose = r; });
  big.ws.send(JSON.stringify({ type: 'chat', text: 'a'.repeat(4 * 1024 * 1024) }));
  await closed;
  // 3. Trame WebSocket invalide (bits réservés à 1).
  const upgrade = 'GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n';
  await raw([upgrade, Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff])]);
  // Le serveur répond toujours, et une partie peut toujours se créer.
  assert.equal((await fetch('http://' + base + '/health')).status, 200);
  const { a, b } = await lobbyWithTwo();
  a.ws.close(); b.ws.close();
});

test('retour d\'un joueur : « jouer pour lui », « attendre » et « place libérée » s\'arrêtent (audit du 12/11)', async () => {
  const { a, b, jb, code, room } = await started();
  const r = room();
  await b.close();
  await a.wait(m => m.type === 'meta' && !m.meta.seats[1].connected);
  a.send({ type: 'host', cmd: 'auto', seat: 1 });
  a.send({ type: 'host', cmd: 'wait', seat: 1 });
  a.send({ type: 'host', cmd: 'free_seat', seat: 1 });
  await a.wait(m => m.type === 'meta' && m.meta.seats[1].claimable);
  assert.ok(r.seats[1].auto && r.seats[1].waitForever && r.seats[1].claimable);
  // Bob revient avec sa propre clé.
  const b2 = client(); await b2.open;
  b2.send({ type: 'resume', code, token: jb.token });
  const g = await b2.wait('game');
  const me = g.meta.seats[1];
  assert.equal(me.connected, true);
  assert.equal(me.auto, false);
  assert.equal(me.waitForever, false);
  assert.equal(me.claimable, false);
  assert.ok(g.chat.some(c => c.seat === null && /Bob est de retour/.test(c.text)));
  // Le serveur ne joue plus à sa place : son tour l'attend.
  const E = require('../engine.js');
  for (let i = 0; i < 50 && r.state.current === 0; i++) {
    const who = E.awaiting(r.state)[0];
    assert.equal(r.act(who, E.autoAction(r.state, who)), null);
  }
  assert.equal(r.state.current, 1);
  const seq = r.state.seq;
  r.timerSec = 0; r.deadline = null;
  r.tick(Date.now() + 5000);
  assert.equal(r.state.seq, seq);
  a.ws.close(); b2.ws.close();
});

test('absent : rejouer soi-même suffit à revenir (audit du 12/11)', async () => {
  const { a, b, room } = await started();
  const r = room();
  a.send({ type: 'presence', away: true });
  await b.wait(m => m.type === 'meta' && m.meta.seats[0].away);
  assert.ok(r.seats[0].away);
  r.lastChangeAt = Date.now() + 60000;          // empêche le serveur de jouer avant lui pendant le test
  a.send({ type: 'act', action: { type: 'roll' } });
  const u = await b.wait(m => m.type === 'update' && m.by === 0);
  assert.equal(u.auto, false);
  assert.equal(u.meta.seats[0].away, false);
  assert.equal(r.seats[0].away, false);
  // Un coup joué PAR le serveur, lui, ne le fait pas revenir.
  const E = require('../engine.js');
  for (let i = 0; i < 50 && r.state.current === 0; i++) {
    const who = E.awaiting(r.state)[0];
    assert.equal(r.act(who, E.autoAction(r.state, who)), null);
  }
  assert.equal(r.state.current, 1);
  r.seats[1].away = true;
  r.lastChangeAt = 0;
  r.timerSec = 0; r.deadline = null;
  const seq = r.state.seq;
  r.tick(Date.now() + 5000);
  assert.equal(r.state.seq, seq + 1);
  assert.equal(r.seats[1].away, true);
  a.ws.close(); b.ws.close();
});

test('santé : /health indique si les sauvegardes sont durables (audit du 12/11)', async () => {
  const h = await (await fetch('http://' + base + '/health')).json();
  assert.equal(h.saves, 'durable');                                  // SNAPSHOT_SECRET réglé pour les tests
});

test('échange sans réponse : retiré tout seul, les autres peuvent de nouveau échanger (audit du 12/11)', async () => {
  const { a, b, room } = await started();
  const r = room();
  const { TRADE_MS } = require('../monopoly-server/room.js');
  a.send({ type: 'act', action: { type: 'trade_propose', to: 1, give: { money: 10 }, get: {} } });
  await b.wait(m => m.type === 'update' && m.state.trade);
  r.timerSec = 0; r.deadline = null;
  r.tick(Date.now() + TRADE_MS - 5000);
  assert.ok(r.state.trade);                                          // pas encore
  r.tick(Date.now() + TRADE_MS + 1000);
  assert.equal(r.state.trade, null);
  assert.ok(r.chat.some(c => c.seat === null && /proposition d'échange est retirée/.test(c.text)));
  assert.equal(r.seats[1].timeouts, 0);                              // ce n'est pas compté comme une absence
  a.ws.close(); b.ws.close();
});

test('« Je m\'absente / Je suis là » ne relance ni l\'enchère ni le minuteur (audit du 12/11)', async () => {
  const { a, b, room } = await started();
  const r = room();
  const d0 = r.deadline;
  r.auctionDeadline = 123456;                                        // valeur témoin
  b.send({ type: 'presence', away: true });
  await a.wait(m => m.type === 'meta' && m.meta.seats[1].away);
  b.send({ type: 'presence', away: false });
  await a.wait(m => m.type === 'meta' && !m.meta.seats[1].away);
  assert.equal(r.deadline, d0);
  assert.equal(r.auctionDeadline, 123456);
  r.auctionDeadline = null;
  a.ws.close(); b.ws.close();
});

test('salon d\'attente : une place déconnectée depuis 2 min est retirée (audit du 12/11)', async () => {
  const { a, b, room } = await lobbyWithTwo();
  const r = room();
  await b.close();
  await a.wait(m => m.type === 'lobby' && m.seats.length === 2 && !m.seats[1].connected);
  r.tick(Date.now() + 60000);
  assert.equal(r.seats.length, 2);                                   // un simple rafraîchissement ne coûte pas sa place
  a.clear();
  r.tick(Date.now() + 121000);
  assert.equal(r.seats.length, 1);
  const l = await a.wait('lobby');
  assert.deepEqual(l.seats.map(s => s.name), ['Antoine']);
  assert.equal(l.hostSeat, 0);
  a.ws.close();
});

test('restauration : la sauvegarde la plus récente gagne, personne ne joue avant le retour des autres (audit du 12/11)', async () => {
  const { a, b, code, ja, jb, ga, room } = await started();
  const r = room();
  const E = require('../engine.js');
  const snapAt = async () => { r.sendSnapshot(true); const v = r.state.seq; return a.wait(m => m.type === 'snapshot' && m.v === v); };
  const older = await snapAt();
  for (let i = 0; i < 3; i++) { const who = E.awaiting(r.state)[0]; assert.equal(r.act(who, E.autoAction(r.state, who)), null); }
  const newer = await snapAt();
  assert.ok(newer.v > older.v);
  a.ws.close(); b.ws.close();
  rooms.delete(code);                                                // « Render a redémarré »

  // Antoine revient le premier, avec la sauvegarde la plus ancienne.
  const c = client(); await c.open;
  c.send({ type: 'restore', snapshot: older.blob, board: ga.board, cards: ga.cards, pawns: ga.pawns });
  await c.wait('restored');
  c.send({ type: 'resume', code, token: ja.token });
  assert.equal((await c.wait('game')).v, older.v);
  // Il ne peut pas jouer tout de suite : Bob n'est pas encore revenu.
  const r2 = rooms.get(code);
  const who = E.awaiting(r2.state)[0];
  assert.match(r2.act(who, E.autoAction(r2.state, who)) || '', /Partie restaurée/);
  const seq = r2.state.seq;
  r2.timerSec = 0; r2.deadline = null; r2.seats.forEach(s => { s.away = true; });
  r2.tick(Date.now() + 3000);
  assert.equal(r2.state.seq, seq);                                   // le serveur non plus ne joue pas
  r2.seats.forEach(s => { s.away = false; });
  // Bob revient avec une sauvegarde plus récente : c'est elle qui est gardée.
  const d = client(); await d.open;
  d.send({ type: 'restore', snapshot: newer.blob, board: ga.board, cards: ga.cards, pawns: ga.pawns });
  await d.wait('restored');
  assert.equal((await c.wait('game')).v, newer.v);                   // Antoine reçoit l'état à jour
  d.send({ type: 'resume', code, token: jb.token });
  await d.wait('game');
  // Tout le monde est là : la partie reprend sans attendre.
  const r3 = rooms.get(code);
  const w = E.awaiting(r3.state)[0];
  assert.equal(r3.act(w, E.autoAction(r3.state, w)), null);
  c.ws.close(); d.ws.close();
});

test('une connexion ne tient qu\'une place à la fois (audit du 12/11)', async () => {
  const { a, b, jb, code, room } = await started();
  const r = room();
  a.send({ type: 'resume', code, token: jb.token });                 // Antoine présente la clé de Bob
  assert.equal((await a.wait('joined')).seat, 1);
  await b.wait('replaced');
  assert.equal(r.seats[0].ws, null);                                 // il a lâché sa première place
  assert.equal(r.seats[0].connected, false);
  assert.equal(r.seats[1].ws.seat, 1);
  a.ws.close(); b.ws.close();
});
