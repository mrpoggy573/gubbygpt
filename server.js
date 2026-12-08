// GubbyGPT server: serves the page, stores chats and passes messages
// between visitors and the hidden operator.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PAGE = path.join(__dirname, 'index.html');
const SAVE_FILE = path.join(__dirname, 'chats.json');
const crypto = require('crypto');
// only a hash of the secret code word is stored here, so the public code doesn't reveal it
const OP_HASH = process.env.OP_HASH || '91fb7ea9a792a0bc8d62de5971043612c76969069775c91315b027dd90554224';
const isOpKey = k => typeof k === 'string' && crypto.createHash('sha256').update(k).digest('hex') === OP_HASH;
const MAX_TEXT = 2000;
const MAX_CHATS = 1000;

// ---------- saved chats ----------
// chats[vid] = { name, created, unread, msgs: [{ from: 'user' | 'ai', text, ts }] }
let chats = {};
let nextNum = 1;
try {
  const saved = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'));
  chats = saved.chats || {};
  nextNum = saved.nextNum || Object.keys(chats).length + 1;
} catch (e) { /* no save yet */ }

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(SAVE_FILE, JSON.stringify({ chats, nextNum }), () => {});
  }, 500);
}

function getChat(vid) {
  if (!chats[vid]) {
    const ids = Object.keys(chats);
    if (ids.length >= MAX_CHATS) {
      // drop the oldest chat to make room
      ids.sort((a, b) => chats[a].created - chats[b].created);
      delete chats[ids[0]];
    }
    chats[vid] = { name: 'Visitor ' + nextNum++, created: Date.now(), unread: 0, msgs: [] };
    save();
  }
  return chats[vid];
}

// ---------- connections ----------
const visitors = new Map(); // vid -> Set of sockets
const ops = new Set();

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const toOps = obj => { for (const ws of ops) send(ws, obj); };
const toVisitor = (vid, obj) => { for (const ws of visitors.get(vid) || []) send(ws, obj); };
const isOnline = vid => (visitors.get(vid) || new Set()).size > 0;

function summary(vid) {
  const c = chats[vid];
  return { vid, name: c.name, created: c.created, unread: c.unread, online: isOnline(vid), msgs: c.msgs };
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/health') { res.writeHead(200); res.end('ok'); return; }
  if (url !== '/' && url !== '/index.html') { res.writeHead(404); res.end('Not found'); return; }
  fs.readFile(PAGE, (err, data) => {
    if (err) { res.writeHead(500); res.end('Error'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 8192 });

wss.on('connection', ws => {
  ws.role = null;
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;

    // ----- first message says who this is -----
    if (!ws.role) {
      if (m.t === 'visitor' && typeof m.vid === 'string' && /^[a-z0-9]{8,40}$/i.test(m.vid)) {
        ws.role = 'visitor';
        ws.vid = m.vid;
        const c = getChat(ws.vid);
        if (!visitors.has(ws.vid)) visitors.set(ws.vid, new Set());
        visitors.get(ws.vid).add(ws);
        send(ws, { t: 'history', msgs: c.msgs });
        toOps({ t: 'chat', chat: summary(ws.vid) });
      } else if (m.t === 'op' && isOpKey(m.key)) {
        ws.role = 'op';
        ops.add(ws);
        const list = Object.keys(chats).map(summary);
        send(ws, { t: 'list', chats: list });
      } else {
        send(ws, { t: 'denied' });
        ws.close();
      }
      return;
    }

    const text = typeof m.text === 'string' ? m.text.trim().slice(0, MAX_TEXT) : '';

    if (ws.role === 'visitor') {
      if (m.t === 'msg' && text) {
        const c = getChat(ws.vid);
        const msg = { from: 'user', text, ts: Date.now() };
        c.msgs.push(msg);
        c.unread++;
        save();
        toVisitor(ws.vid, { t: 'msg', msg });
        toOps({ t: 'msg', vid: ws.vid, msg, unread: c.unread, name: c.name });
      }
      return;
    }

    if (ws.role === 'op') {
      const c = chats[m.vid];
      if (!c) return;
      if (m.t === 'reply' && text) {
        const msg = { from: 'ai', text, ts: Date.now() };
        c.msgs.push(msg);
        c.unread = 0;
        save();
        toVisitor(m.vid, { t: 'msg', msg });
        toOps({ t: 'msg', vid: m.vid, msg, unread: 0, name: c.name });
      } else if (m.t === 'read') {
        c.unread = 0;
        save();
        toOps({ t: 'read', vid: m.vid });
      } else if (m.t === 'delete') {
        delete chats[m.vid];
        save();
        toOps({ t: 'deleted', vid: m.vid });
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'visitor') {
      const set = visitors.get(ws.vid);
      if (set) { set.delete(ws); if (!set.size) visitors.delete(ws.vid); }
      if (chats[ws.vid]) toOps({ t: 'presence', vid: ws.vid, online: isOnline(ws.vid) });
    } else if (ws.role === 'op') {
      ops.delete(ws);
    }
  });
});

// drop dead connections so "online" stays correct
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, () => console.log('GubbyGPT running on port ' + PORT));
