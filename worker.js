// Orbit Search server — paste this whole file into a Cloudflare Worker.
// It lets Orbit (your browser app) read Bing's web, image and video results, Pinterest pins and YouTube search.
// SafeSearch is always on (strict). Only Bing search pages are fetched — it is not an open proxy.

const ALLOWED = ['https://pophexa.github.io', 'http://localhost:8765'];
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const HEAD = { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'SRCHHPGUSR=ADLT=STRICT; SRCHD=AF=NOFORM' };

const unesc = s => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const strip = s => unesc((s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '')).trim();

let LANG = 'en-US';
// language only: a country market (mkt/cc) makes Bing return nothing for some (en-CA, fr-CA)
const mkt = () => `&setlang=${LANG.slice(0, 2)}`;
async function get(url) {
  const r = await fetch(url + (url.includes('format=rss') ? `&setlang=${LANG.slice(0, 2)}` : url.includes('bing.com') ? mkt() : ''), { headers: { ...HEAD, 'accept-language': LANG + ',' + LANG.slice(0, 2) + ';q=0.9,en;q=0.8' }, cf: { cacheTtl: 3600, cacheEverything: true } });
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

// Pinterest pins (Pinterest's own search, ~24 per page, endless with bookmarks; falls back to Bing images of Pinterest)
const DESK = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
async function pinPage(q, bookmark) {
  const data = { options: { query: q, scope: 'pins', page_size: 25, rs: 'typed', bookmarks: bookmark ? [bookmark] : [] }, context: {} };
  const src = '/search/pins/?q=' + encodeURIComponent(q) + '&rs=typed';
  const r = await fetch(`https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=${encodeURIComponent(src)}&data=${encodeURIComponent(JSON.stringify(data))}`,
    { headers: { 'user-agent': DESK, accept: 'application/json', 'x-requested-with': 'XMLHttpRequest', 'x-pinterest-pws-handler': 'www/search/[scope].js', 'x-pinterest-source-url': src } });
  if (!r.ok) throw new Error('pinterest ' + r.status);
  const d = await r.json(); const out = [];
  for (const x of d?.resource_response?.data?.results || []) {
    const im = x.images || {}; const big = (im['736x'] || im.orig || im['474x'] || {}).url; const th = (im['474x'] || im['236x'] || {}).url || big;
    if (!big || x.is_promoted || x.promoter) continue;
    out.push({ t: th, f: big, title: strip(x.grid_title || x.title || x.description || q).slice(0, 120), u: 'https://www.pinterest.com/pin/' + x.id + '/', src: 'Pinterest' });
  }
  return { out, next: d?.resource_response?.bookmark || null };
}
async function pins(q, bookmark) {
  let out = [], next = bookmark || null;
  try {
    for (let i = 0; i < (bookmark ? 2 : 3); i++) { const p = await pinPage(q, next); out = out.concat(p.out); next = p.next; if (!next) break; }
  } catch {}
  if (out.length) return { results: out, next };
  const b = (await images(q + ' pinterest', 0)).filter(i => /pinimg\.com/.test(i.f)).map(i => ({ ...i, src: 'Pinterest' }));
  return { results: b, next: null };
}

// YouTube search (sort: relevance | popular | recent), endless with continuation tokens
const YTSORT = { popular: 'CAM%3D', recent: 'CAI%3D', channels: 'EgIQAg%3D%3D' };
async function yt(q, sort, cont) {
  // YouTube sometimes refuses cloud servers, so try several ways in turn
  const hl = LANG.slice(0, 2), gl = LANG.slice(3) || 'US';
  const ways = [
    ['WEB', '2.20241201.00.00', DESK, 1],
    ['MWEB', '2.20241201.01.00', UA, 2],
    ['WEB_EMBEDDED_PLAYER', '1.20241201.00.00', DESK, 56],
  ];
  let d = null, why = '';
  for (const [name, ver, ua, num] of ways) {
    const body = { context: { client: { clientName: name, clientVersion: ver, hl, gl } } };
    if (cont) body.continuation = cont; else { body.query = q; if (YTSORT[sort]) body.params = decodeURIComponent(YTSORT[sort]); }
    try {
      const r = await fetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', { method: 'POST', body: JSON.stringify(body),
        headers: { 'content-type': 'application/json', 'user-agent': ua, origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/', 'x-youtube-client-name': String(num), 'x-youtube-client-version': ver, 'accept-language': hl + ',en;q=0.8', cookie: 'CONSENT=YES+1; SOCS=CAI' } });
      if (r.ok) { d = await r.json(); break; } why += name + ' ' + r.status + '; ';
    } catch (e) { why += name + ' ' + e.message + '; '; }
  }
  if (!d && !cont) {
    // last try: the normal YouTube results page
    try {
      const r = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}${YTSORT[sort] ? '&sp=' + YTSORT[sort].replace('%3D', '%253D') : ''}&hl=${hl}&gl=${gl}`,
        { headers: { 'user-agent': DESK, 'accept-language': hl + ',en;q=0.8', cookie: 'CONSENT=YES+1; SOCS=CAI' } });
      const h = await r.text(); const m = h.match(/var ytInitialData = (\{.*?\});<\/script>/s) || h.match(/ytInitialData"\] = (\{.*?\});/s);
      if (m) d = JSON.parse(m[1]); else why += 'page ' + r.status;
    } catch (e) { why += 'page ' + e.message; }
  }
  if (!d) throw new Error('youtube blocked: ' + why);
  return parseYT(d);
}

// a channel's own videos or shorts (tab: videos | shorts)
const YTTAB = { videos: 'EgZ2aWRlb3PyBgQKAjoA', shorts: 'EgZzaG9ydHPyBgUKA5oBAA==' };
async function ytChannel(id, tab) {
  if (!/^UC[\w-]{22}$/.test(id)) throw new Error('bad channel');
  const hl = LANG.slice(0, 2), gl = LANG.slice(3) || 'US', ver = '2.20241201.00.00';
  const r = await fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', { method: 'POST',
    body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: ver, hl, gl } }, browseId: id, params: YTTAB[tab] || YTTAB.videos }),
    headers: { 'content-type': 'application/json', 'user-agent': DESK, origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/', 'x-youtube-client-name': '1', 'x-youtube-client-version': ver, cookie: 'CONSENT=YES+1; SOCS=CAI' } });
  if (!r.ok) throw new Error('youtube ' + r.status);
  const o = parseYT(await r.json()); o.results = o.results.filter(v => !v.channel).map(v => ({ ...v, chId: v.chId || id })); return o;
}

function parseYT(d) {
  const out = []; let next = null;
  const txt = o => o ? (o.simpleText || (o.runs || []).map(x => x.text).join('')) : '';
  const walk = o => {
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (!o || typeof o !== 'object') return;
    if (o.videoRenderer) {
      const v = o.videoRenderer; const own = (v.ownerText?.runs || [])[0] || {};
      out.push({ id: v.videoId, title: txt(v.title), views: txt(v.viewCountText), ago: txt(v.publishedTimeText), dur: txt(v.lengthText), ch: own.text || '', chId: own.navigationEndpoint?.browseEndpoint?.browseId || '', live: !!(v.badges || []).some(b => /LIVE/.test(JSON.stringify(b))) });
      return;
    }
    if (o.shortsLockupViewModel) {
      const v = o.shortsLockupViewModel; const id = v.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
      const om = v.overlayMetadata || {}; const acc = v.accessibilityText || '';
      if (id) out.push({ id, title: om.primaryText?.content || acc.replace(/, [\d.,]+[KMB]?\s*(million|billion|thousand)?\s*views.*$/i, ''), views: om.secondaryText?.content || '', ago: '', dur: '', ch: '', chId: '', short: true });
      return;
    }
    if (o.channelRenderer) {
      const c = o.channelRenderer; const th = (c.thumbnail?.thumbnails || []).slice(-1)[0]?.url || '';
      const handle = txt(c.subscriberCountText).startsWith('@') ? txt(c.subscriberCountText) : (c.canonicalBaseUrl || '').replace(/^\//, '');
      const subs = txt(c.subscriberCountText).startsWith('@') ? txt(c.videoCountText) : txt(c.subscriberCountText);
      out.push({ channel: true, chId: c.channelId, title: txt(c.title), handle, subs, desc: txt(c.descriptionSnippet), th: th.startsWith('//') ? 'https:' + th : th });
      return;
    }
    if (o.lockupViewModel && o.lockupViewModel.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
      const l = o.lockupViewModel, m = l.metadata?.lockupMetadataViewModel || {};
      const parts = (m.metadata?.contentMetadataViewModel?.metadataRows || []).flatMap(r => (r.metadataParts || []).map(p => p.text?.content || ''));
      const badge = JSON.stringify(l.contentImage || {}).match(/"thumbnailBadgeViewModel":\{"text":"([\d:]+)"/);
      out.push({ id: l.contentId, title: m.title?.content || '', views: parts.find(x => /view|watching/i.test(x)) || '', ago: parts.find(x => /ago|Streamed/i.test(x)) || '', dur: badge ? badge[1] : '', ch: '', chId: '' });
      return;
    }
    if (o.reelItemRenderer) { const v = o.reelItemRenderer; out.push({ id: v.videoId, title: txt(v.headline), views: txt(v.viewCountText), ago: '', dur: '', ch: '', chId: '', short: true }); return; }
    if (o.continuationCommand && !next) next = o.continuationCommand.token;
    for (const k in o) walk(o[k]);
  };
  walk(d);
  return { results: out, next };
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
    const x = await get(`https://www.bing.com/search?q=${encodeURIComponent(q)}&format=rss&adlt=strict&first=${p * 10 + 1}`);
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
    const lg = (u.searchParams.get('lang') || 'en-US').match(/^([a-z]{2})(?:-([A-Za-z]{2}))?$/);
    LANG = lg ? lg[1] + '-' + (lg[2] || (lg[1] === 'en' ? 'US' : lg[1])).toUpperCase() : 'en-US';
    const first = Math.max(0, Math.min(1000, +u.searchParams.get('first') || 0));
    try {
      if (type === 'ping') return new Response(JSON.stringify({ ok: true, orbit: 1, v: 2 }), { headers: cors });
      if (type === 'ytch') { const r = await ytChannel(u.searchParams.get('id') || '', u.searchParams.get('tab') || 'videos'); return new Response(JSON.stringify({ ok: true, results: r.results, next: r.next }), { headers: cors }); }
      if (!q && !u.searchParams.get('cont')) return new Response(JSON.stringify({ error: 'missing q' }), { status: 400, headers: cors });
      let data;
      if (type === 'yt') { const r = await yt(q, u.searchParams.get('sort') || '', u.searchParams.get('cont') || ''); return new Response(JSON.stringify({ ok: true, results: r.results, next: r.next }), { headers: cors }); }
      if (type === 'pins') { const r = await pins(q, u.searchParams.get('bookmark') || ''); return new Response(JSON.stringify({ ok: true, results: r.results, next: r.next }), { headers: cors }); }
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
