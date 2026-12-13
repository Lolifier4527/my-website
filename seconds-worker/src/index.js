// Seconds daily-quote service.
//  - every day at 05:00 (South Africa) sends Amorette the day's Plato line as a notification
//  - her "Thinking of you" button sends De Wet a notification
//  - the app at patchlab.co.za/seconds/app talks to this Worker
import { QUOTES } from './quotes.js';
import { getVapid, sendPush } from './webpush.js';

const SUBJECT = 'https://patchlab.co.za'; // Apple is strict about this claim: plain origin
const APP_URL = 'https://patchlab.co.za/seconds/app/';
const ALLOWED_ORIGINS = ['https://patchlab.co.za', 'http://localhost:8080'];
const PINGS = {
  think: 'Ek dink aan jou ♥',
  miss: 'Ek mis jou',
  call: 'Bel my as jy kan',
  hug: 'Ek wil ’n drukkie hê',
};

// Same quote all day for everyone: count days in South African time.
function todayIndex(date = new Date()) {
  const days = Math.floor((date.getTime() + 2 * 3600 * 1000) / 86400000);
  return days % QUOTES.length;
}
function today() {
  const i = todayIndex();
  return { index: i, total: QUOTES.length, ...QUOTES[i] };
}

function cors(req) {
  const o = req.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}
const json = (req, data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...cors(req) } });

async function getSubs(env, role) { return (await env.KV.get(`subs:${role}`, 'json')) || []; }
async function saveSubs(env, role, subs) { await env.KV.put(`subs:${role}`, JSON.stringify(subs)); }

// Send to every device of a role; drop subscriptions the push service says are gone.
async function pushTo(env, role, payload) {
  const subs = await getSubs(env, role);
  if (!subs.length) return { sent: 0, devices: 0 };
  const vapid = await getVapid(env.KV);
  const results = await Promise.all(subs.map((s) => sendPush(s, payload, vapid, SUBJECT).catch(() => 0)));
  const alive = subs.filter((_, i) => results[i] !== 404 && results[i] !== 410);
  if (alive.length !== subs.length) await saveSubs(env, role, alive);
  return { sent: results.filter((r) => r >= 200 && r < 300).length, devices: subs.length, statuses: results };
}

async function sendDailyQuote(env) {
  const q = today();
  return pushTo(env, 'her', { title: 'Liewe Amorette', body: `“${q.text}” — Plato`, url: APP_URL, tag: 'daily' });
}

// Simple per-key cooldown so nobody can spam either phone.
async function cooldown(env, key, seconds) {
  const last = Number(await env.KV.get(`cool:${key}`)) || 0;
  if (Date.now() - last < seconds * 1000) return false;
  await env.KV.put(`cool:${key}`, String(Date.now()), { expirationTtl: Math.max(60, seconds) });
  return true;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '');
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(req) });

    try {
      if (path === '/api/vapid') return json(req, { key: (await getVapid(env.KV)).publicKey });

      if (path === '/api/today') return json(req, today());

      if (path === '/api/subscribe' && req.method === 'POST') {
        const { role, subscription } = await req.json();
        if (!['her', 'him'].includes(role) || !subscription?.endpoint || !subscription?.keys?.p256dh) {
          return json(req, { error: 'bad request' }, 400);
        }
        const subs = (await getSubs(env, role)).filter((s) => s.endpoint !== subscription.endpoint);
        subs.push({ endpoint: subscription.endpoint, keys: subscription.keys, added: Date.now() });
        await saveSubs(env, role, subs.slice(-5)); // a few devices per person is plenty
        return json(req, { ok: true, devices: Math.min(subs.length, 5) });
      }

      if (path === '/api/ping' && req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        const kind = body.kind;
        const custom = kind === 'custom' && typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 300) : '';
        const msg = custom || PINGS[kind] || PINGS.think;
        if (!(await cooldown(env, 'ping', 20))) return json(req, { ok: false, error: 'te vinnig' }, 429);
        const log = (await env.KV.get('pings', 'json')) || [];
        log.unshift({ msg, at: new Date().toISOString() });
        await env.KV.put('pings', JSON.stringify(log.slice(0, 200)));
        const r = await pushTo(env, 'him', { title: 'Amorette', body: msg, url: `${APP_URL}?him=1`, tag: `ping-${Date.now()}` });
        return json(req, { ok: true, delivered: r.sent });
      }

      // Send a message De Wet left in KV under "outbox" (only writable from his Cloudflare dashboard), then clear it.
      if (path === '/api/flush') {
        const o = await env.KV.get('outbox', 'json');
        if (!o || !o.body) return json(req, { ok: true, sent: 0 });
        await env.KV.delete('outbox');
        const r = await pushTo(env, o.role || 'her', { title: o.title || 'Liewe Amorette', body: o.body, url: APP_URL, tag: `note-${Date.now()}` });
        return json(req, { ok: true, ...r });
      }

      if (path === '/api/pings') return json(req, (await env.KV.get('pings', 'json')) || []);

      // Send a notification now, to check a phone is set up ("her" gets today's quote, "him" a test line).
      if (path === '/api/test' && req.method === 'POST') {
        const { role } = await req.json().catch(() => ({}));
        if (!['her', 'him'].includes(role)) return json(req, { error: 'bad role' }, 400);
        if (!(await cooldown(env, `test-${role}`, 30))) return json(req, { ok: false, error: 'te vinnig' }, 429);
        const r = role === 'her'
          ? await sendDailyQuote(env)
          : await pushTo(env, 'him', { title: 'Seconds', body: 'Kennisgewings werk ✓', url: `${APP_URL}?him=1`, tag: 'test' });
        return json(req, { ok: true, ...r });
      }

      if (path === '' || path === '/api') return json(req, { ok: true, service: 'seconds', today: today() });
      return json(req, { error: 'not found' }, 404);
    } catch (e) {
      return json(req, { error: String(e && e.message || e) }, 500);
    }
  },

  // 03:00 UTC (05:00 SA) = morning quote; 17:00 UTC (19:00 SA) = a different line for the evening.
  async scheduled(event, env, ctx) {
    if (event.cron === '0 17 * * *') {
      const q = QUOTES[(todayIndex() + 13) % QUOTES.length];
      ctx.waitUntil(pushTo(env, 'her', { title: 'Liewe Amorette', body: `“${q.text}” — Plato`, url: APP_URL, tag: 'evening' }));
    } else {
      ctx.waitUntil(sendDailyQuote(env));
    }
  },
};
