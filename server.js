// Timetable server: serves the app and sends push reminders before classes.
// Run with: npm install && npm start
const http = require('http');
const fs = require('fs');
const path = require('path');
const webpush = require('web-push');

const PORT = process.env.PORT || 3000;
const DIR = __dirname;
const DATA_FILE = path.join(DIR, 'subscriptions.json');
const KEY_FILE = path.join(DIR, 'vapid-keys.json');

const ALLOWED = {
  '/': 'timetable.html',
  '/timetable.html': 'timetable.html',
  '/sw.js': 'sw.js',
  '/manifest.json': 'manifest.json',
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// VAPID keys identify this server to push services (generated once, then reused)
let keys = readJSON(KEY_FILE, null);
if (!keys) {
  keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(KEY_FILE, JSON.stringify(keys, null, 2));
}
webpush.setVapidDetails('mailto:timetable@example.com', keys.publicKey, keys.privateKey);

let subs = readJSON(DATA_FILE, []);
const saveSubs = () => fs.writeFileSync(DATA_FILE, JSON.stringify(subs, null, 2));
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

function push(sub, payload) {
  return webpush.sendNotification(sub.subscription, JSON.stringify(payload)).catch(err => {
    if (err.statusCode === 404 || err.statusCode === 410) {
      // Subscription expired or removed on the phone
      subs = subs.filter(s => s.subscription.endpoint !== sub.subscription.endpoint);
      saveSubs();
    } else {
      console.error('Push failed:', err.statusCode, err.body);
    }
  });
}

// Checks every 30 seconds whether any class starts within the reminder window
function tick() {
  const now = new Date();
  const today = DAYS[now.getDay()];
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const dateKey = now.toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
  let changed = false;

  for (const sub of subs) {
    sub.sent = sub.sent || {};
    for (const k of Object.keys(sub.sent)) {
      if (!k.startsWith(dateKey)) { delete sub.sent[k]; changed = true; }
    }
    for (const s of sub.sessions || []) {
      if (s.day !== today) continue;
      const diff = toMin(s.start) - nowMin;
      const key = `${dateKey}|${s.code}|${s.start}`;
      if (diff >= 0 && diff <= (sub.lead || 10) && !sub.sent[key]) {
        sub.sent[key] = true;
        changed = true;
        push(sub, {
          title: `${s.name} in ${diff} min`,
          body: [s.start, s.venue].filter(Boolean).join(' · '),
          tag: key,
        });
      }
    }
  }
  if (changed) saveSubs();
}
setInterval(tick, 30000);

function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/api/vapid-public-key') {
      return json(res, 200, { key: keys.publicKey });
    }

    if (req.method === 'POST' && url.pathname === '/api/subscribe') {
      const body = await readBody(req);
      if (!body.subscription || !body.subscription.endpoint) return json(res, 400, { error: 'missing subscription' });
      const old = subs.find(s => s.subscription.endpoint === body.subscription.endpoint);
      const entry = {
        subscription: body.subscription,
        sessions: Array.isArray(body.sessions) ? body.sessions : [],
        lead: Math.min(Math.max(parseInt(body.lead) || 10, 0), 120),
        sent: old ? old.sent : {},
      };
      subs = subs.filter(s => s.subscription.endpoint !== entry.subscription.endpoint);
      subs.push(entry);
      saveSubs();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/unsubscribe') {
      const body = await readBody(req);
      subs = subs.filter(s => s.subscription.endpoint !== (body.endpoint || ''));
      saveSubs();
      return json(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/test') {
      const body = await readBody(req);
      const sub = subs.find(s => s.subscription.endpoint === body.endpoint);
      if (!sub) return json(res, 404, { error: 'not subscribed' });
      await push(sub, { title: 'Reminders are on', body: 'You will be notified before each class.' });
      return json(res, 200, { ok: true });
    }

    const file = ALLOWED[url.pathname];
    if (req.method === 'GET' && file) {
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] });
      return fs.createReadStream(path.join(DIR, file)).pipe(res);
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (e) {
    console.error(e);
    json(res, 500, { error: 'server error' });
  }
}).listen(PORT, () => console.log(`Timetable running at http://localhost:${PORT}`));
