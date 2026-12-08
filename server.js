// GubbyGPT server: serves the page, stores users and chats, and passes messages
// between visitors and the hidden operator.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PAGE = path.join(__dirname, 'index.html');
const SAVE_FILE = path.join(__dirname, 'chats.json');
// only a hash of the secret code word is stored here, so the public code doesn't reveal it
const OP_HASH = process.env.OP_HASH || '91fb7ea9a792a0bc8d62de5971043612c76969069775c91315b027dd90554224';
const isOpKey = k => typeof k === 'string' && crypto.createHash('sha256').update(k).digest('hex') === OP_HASH;
const MAX_TEXT = 2000;
const MAX_NAME = 24;
const MAX_CHATS = 1000;
const MAX_USERS = 1000;
const MAX_MEMBERS = 20;

// ---------- saved data ----------
// users[vid] = { name, created }
// chats[id]  = { type: 'solo' | 'group', name, members: [vid], created, unread,
//                msgs: [{ from: 'user' | 'ai' | 'sys', vid?, text, ts }] }
// A solo chat (one person + GubbyGPT) uses the person's vid as its id.
let users = {};
let chats = {};
let nextNum = 1;
try {
  const saved = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8'));
  users = saved.users || {};
  chats = saved.chats || {};
  nextNum = saved.nextNum || Object.keys(chats).length + 1;
  // older saves had no users or groups: turn each chat into a solo chat
  for (const [id, c] of Object.entries(chats)) {
    if (!c.type) {
      c.type = 'solo'; c.members = [id];
      if (!users[id]) users[id] = { name: c.name, created: c.created };
      c.msgs.forEach(m => { if (m.from === 'user') m.vid = id; });
    }
  }
} catch (e) { /* no save yet */ }

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(SAVE_FILE, JSON.stringify({ users, chats, nextNum }), () => {});
  }, 500);
}

function dropOldest(obj, max) {
  const ids = Object.keys(obj);
  if (ids.length < max) return;
  ids.sort((a, b) => obj[a].created - obj[b].created);
  delete obj[ids[0]];
}

function getUser(vid) {
  if (!users[vid]) {
    dropOldest(users, MAX_USERS);
    users[vid] = { name: 'Visitor ' + nextNum++, created: Date.now() };
    save();
  }
  if (!chats[vid]) {
    dropOldest(chats, MAX_CHATS);
    chats[vid] = { type: 'solo', name: '', members: [vid], created: Date.now(), unread: 0, msgs: [] };
    save();
  }
  return users[vid];
}

const cleanName = s => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : '');
const newId = () => 'g' + crypto.randomBytes(8).toString('hex');

// ---------- connections ----------
const visitors = new Map(); // vid -> Set of sockets
const ops = new Set();

const send = (ws, obj) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const toOps = obj => { for (const ws of ops) send(ws, obj); };
const toVisitor = (vid, obj) => { for (const ws of visitors.get(vid) || []) send(ws, obj); };
const toAllVisitors = obj => { for (const set of visitors.values()) for (const ws of set) send(ws, obj); };
const toMembers = (c, obj) => c.members.forEach(v => toVisitor(v, obj));
const isOnline = vid => (visitors.get(vid) || new Set()).size > 0;

const userInfo = vid => ({ vid, name: users[vid] ? users[vid].name : 'Someone', online: isOnline(vid) });
const allUsers = () => Object.keys(users).map(userInfo);

// what a visitor gets about a chat (no unread count, that's for the operator)
const chatForVisitor = (id) => { const c = chats[id]; return { id, type: c.type, name: c.name, members: c.members, msgs: c.msgs }; };
const chatForOp = (id) => { const c = chats[id]; return { id, type: c.type, name: c.name, members: c.members, created: c.created, unread: c.unread, msgs: c.msgs }; };
const chatsOf = vid => Object.keys(chats).filter(id => chats[id].members.includes(vid));

function addMsg(id, msg) {
  const c = chats[id];
  c.msgs.push(msg);
  if (msg.from === 'user') c.unread++;
  if (msg.from === 'ai') c.unread = 0;
  save();
  toMembers(c, { t: 'msg', id, msg });
  toOps({ t: 'msg', id, msg, unread: c.unread });
}

// tell everyone a user's name or online status changed
function userChanged(vid) {
  const u = userInfo(vid);
  toAllVisitors({ t: 'user', user: u });
  toOps({ t: 'user', user: u });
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
        const wasOnline = isOnline(ws.vid);
        const isNew = !users[ws.vid];
        getUser(ws.vid);
        if (!visitors.has(ws.vid)) visitors.set(ws.vid, new Set());
        visitors.get(ws.vid).add(ws);
        send(ws, { t: 'init', me: ws.vid, users: allUsers(), chats: chatsOf(ws.vid).map(chatForVisitor) });
        if (isNew) toOps({ t: 'chat', chat: chatForOp(ws.vid) });
        if (!wasOnline) userChanged(ws.vid);
      } else if (m.t === 'op' && isOpKey(m.key)) {
        ws.role = 'op';
        ops.add(ws);
        send(ws, { t: 'list', users: allUsers(), chats: Object.keys(chats).map(chatForOp) });
      } else {
        send(ws, { t: 'denied' });
        ws.close();
      }
      return;
    }

    const text = typeof m.text === 'string' ? m.text.trim().slice(0, MAX_TEXT) : '';
    const c = typeof m.id === 'string' ? chats[m.id] : null;

    if (ws.role === 'visitor') {
      const me = ws.vid;
      const member = c && c.members.includes(me);

      if (m.t === 'msg' && text && member) {
        addMsg(m.id, { from: 'user', vid: me, text, ts: Date.now() });

      } else if (m.t === 'rename') {
        const name = cleanName(m.name);
        if (!name || !users[me]) return;
        users[me].name = name;
        save();
        userChanged(me);

      } else if (m.t === 'newChat') {
        // a new chat is either just you + GubbyGPT ('solo') or a group with other people
        const group = m.kind === 'group';
        const name = cleanName(m.name) || (group ? 'Group chat' : 'New chat');
        const others = group && Array.isArray(m.members) ? m.members.filter(v => typeof v === 'string' && users[v] && v !== me) : [];
        const members = [me, ...new Set(others)].slice(0, MAX_MEMBERS);
        dropOldest(chats, MAX_CHATS);
        const id = newId();
        chats[id] = { type: group ? 'group' : 'solo', name, members, created: Date.now(), unread: 0, msgs: [] };
        if (group) chats[id].msgs.push({ from: 'sys', text: users[me].name + ' made the group', ts: Date.now() });
        save();
        toMembers(chats[id], { t: 'chatAdd', chat: chatForVisitor(id), by: me });
        toOps({ t: 'chat', chat: chatForOp(id) });

      } else if (m.t === 'addMember' && member && c.type === 'group') {
        const v = m.vid;
        if (typeof v !== 'string' || !users[v] || c.members.includes(v) || c.members.length >= MAX_MEMBERS) return;
        c.members.push(v);
        toMembers(c, { t: 'members', id: m.id, members: c.members });
        toOps({ t: 'members', id: m.id, members: c.members });
        toVisitor(v, { t: 'chatAdd', chat: chatForVisitor(m.id), by: me });
        addMsg(m.id, { from: 'sys', text: users[me].name + ' added ' + users[v].name, ts: Date.now() });

      } else if (m.t === 'renameGroup' && member && c.type === 'group') {
        const name = cleanName(m.name);
        if (!name) return;
        c.name = name;
        toMembers(c, { t: 'groupName', id: m.id, name });
        toOps({ t: 'groupName', id: m.id, name });
        addMsg(m.id, { from: 'sys', text: users[me].name + ' renamed the group to ' + name, ts: Date.now() });

      } else if (m.t === 'leave' && member && c.type === 'group') {
        c.members = c.members.filter(v => v !== me);
        toVisitor(me, { t: 'chatRemove', id: m.id });
        toMembers(c, { t: 'members', id: m.id, members: c.members });
        toOps({ t: 'members', id: m.id, members: c.members });
        addMsg(m.id, { from: 'sys', text: users[me].name + ' left', ts: Date.now() });
      }
      return;
    }

    if (ws.role === 'op') {
      if (!c) return;
      if (m.t === 'reply' && text) {
        addMsg(m.id, { from: 'ai', text, ts: Date.now() });
      } else if (m.t === 'read') {
        c.unread = 0;
        save();
        toOps({ t: 'read', id: m.id });
      } else if (m.t === 'delete') {
        // a deleted solo chat comes back empty next time that person visits
        toMembers(c, { t: 'chatRemove', id: m.id });
        delete chats[m.id];
        save();
        toOps({ t: 'deleted', id: m.id });
      }
    }
  });

  ws.on('close', () => {
    if (ws.role === 'visitor') {
      const set = visitors.get(ws.vid);
      if (set) { set.delete(ws); if (!set.size) visitors.delete(ws.vid); }
      if (!isOnline(ws.vid) && users[ws.vid]) userChanged(ws.vid);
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
