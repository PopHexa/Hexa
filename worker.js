// Orbit Search server — paste this whole file into a Cloudflare Worker.
// It lets Orbit (your browser app) read Bing's web, image and video results.
// SafeSearch is always on (strict). Only Bing search pages are fetched — it is not an open proxy.

const ALLOWED = ['https://pophexa.github.io', 'http://localhost:8765'];
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const HEAD = { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'SRCHHPGUSR=ADLT=STRICT; SRCHD=AF=NOFORM' };

const unesc = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const strip = s => unesc((s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '')).trim();

async function get(url) {
  const r = await fetch(url, { headers: HEAD, cf: { cacheTtl: 3600, cacheEverything: true } });
  if (!r.ok) throw new Error('bing ' + r.status);
  return r.text();
}

async function images(q, first) {
  const h = await get(`https://www.bing.com/images/async?q=${encodeURIComponent(q)}&first=${first}&count=35&adlt=strict&mmasync=1`);
  const out = [];
  for (const m of h.matchAll(/\sm="([^"]+)"/g)) {
    try {
      const d = JSON.parse(unesc(m[1]));
      if (!d.murl) continue;
      const th = (d.turl || '').replace(/^https:\/\/ts\d\.[a-z]+\.bing\.net/, 'https://tse1.mm.bing.net');
      out.push({ t: th || d.murl, f: d.murl, title: strip(d.t || ''), u: d.purl || d.murl, src: (d.purl ? new URL(d.purl).hostname.replace(/^www\./, '') : '') });
    } catch {}
  }
  return out;
}

async function videos(q, first) {
  const h = await get(`https://www.bing.com/videos/asyncv2?q=${encodeURIComponent(q)}&async=content&first=${first}&count=35&adlt=strict`);
  const metas = [...h.matchAll(/mmeta="([^"]+)"/g)].map(m => { try { return JSON.parse(unesc(m[1])) } catch { return null } });
  const titles = [...h.matchAll(/class="mc_vtvc_title[^"]*"[^>]*title="([^"]*)"/g)].map(m => strip(m[1]));
  const durs = [...h.matchAll(/class="mc_bc_rc items"[^>]*>([^<]*)</g)].map(m => strip(m[1]));
  const out = [];
  metas.forEach((d, i) => {
    if (!d || !d.murl) return;
    const yt = (d.murl.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/) || [])[1];
    out.push({ u: d.pgurl || d.murl, title: titles[i] || '', th: yt ? `https://i.ytimg.com/vi/${yt}/hqdefault.jpg` : (d.turl || ''), yt: yt || null, dur: durs[i] || '' });
  });
  return out;
}

async function web(q, pages) {
  const all = [];
  for (let p = 0; p < pages; p++) {
    const x = await get(`https://www.bing.com/search?q=${encodeURIComponent(q)}&format=rss&adlt=strict&setlang=en&first=${p * 10 + 1}`);
    for (const it of x.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const g = tag => strip((it[1].match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`)) || [])[1] || '');
      const link = g('link');
      if (link && !/bing\.com/.test(link)) all.push({ t: g('title'), u: link, d: g('description') });
    }
  }
  const seen = new Set();
  return all.filter(r => !seen.has(r.u) && seen.add(r.u));
}

export default {
  async fetch(req) {
    const origin = req.headers.get('origin') || '';
    const cors = { 'access-control-allow-origin': ALLOWED.includes(origin) ? origin : ALLOWED[0], 'content-type': 'application/json', 'cache-control': 'public, max-age=1800' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'access-control-allow-methods': 'GET' } });
    const u = new URL(req.url);
    const q = (u.searchParams.get('q') || '').slice(0, 200);
    const type = u.searchParams.get('type') || 'ping';
    const first = Math.max(0, Math.min(1000, +u.searchParams.get('first') || 0));
    try {
      if (type === 'ping') return new Response(JSON.stringify({ ok: true, orbit: 1 }), { headers: cors });
      if (!q) return new Response(JSON.stringify({ error: 'missing q' }), { status: 400, headers: cors });
      let data;
      if (type === 'images') data = await images(q, first);
      else if (type === 'videos') data = await videos(q, first);
      else if (type === 'web') data = await web(q, Math.max(1, Math.min(3, +u.searchParams.get('pages') || 3)));
      else return new Response(JSON.stringify({ error: 'bad type' }), { status: 400, headers: cors });
      return new Response(JSON.stringify({ ok: true, results: data }), { headers: cors });
    } catch (e) {
      return new Response(JSON.stringify({ ok: false, error: String(e.message || e) }), { status: 502, headers: cors });
    }
  }
};
