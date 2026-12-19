// Reads the public preview of the Telegram channel (t.me/s/switzerlandapply),
// finds posts that announce PhD / postdoc positions, and merges them into posts.json.
// Runs on GitHub Actions every few hours. No dependencies: Node 20+.
import { readFile, writeFile, mkdir, readdir, unlink, access } from 'node:fs/promises';

const CHANNEL = 'switzerlandapply';
const OUT = new URL('../posts.json', import.meta.url);
const PAGES = 3;      // each page of t.me/s holds about 20 posts
const KEEP = 150;     // positions kept in posts.json
const NEWS_OUT = new URL('../news.json', import.meta.url);
const NEWS_IMG = new URL('../img/news/', import.meta.url);
const NEWS_KEEP = 40; // news posts kept in news.json

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => s
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
const toText = html => decode(html
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(p|div)>/gi, '\n')
  .replace(/<[^>]+>/g, ''))
  .replace(/[ \t\u200f\u200e]+/g, ' ')
  .split('\n').map(l => l.trim()).filter(Boolean).join('\n');

const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => (y > 2000 && m >= 1 && m <= 12 && d >= 1 && d <= 31) ? `${y}-${pad(m)}-${pad(d)}` : '';
function findDeadline(text) {
  // look near the word deadline / ددلاین / مهلت first, then anywhere
  const near = text.match(/(deadline|apply by|closing date|ددلاین|مهلت)[^\n]{0,60}/i);
  for (const s of [near?.[0], text].filter(Boolean)) {
    let m;
    if ((m = s.match(/(20\d\d)-(\d{1,2})-(\d{1,2})/))) return iso(+m[1], +m[2], +m[3]);
    if ((m = s.match(/(\d{1,2})[./](\d{1,2})[./](20\d\d)/))) return iso(+m[3], +m[2], +m[1]);
    if ((m = s.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(20\d\d)/i)) && MONTHS.includes(m[2].toLowerCase()))
      return iso(+m[3], MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
    if ((m = s.match(/([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)/i)) && MONTHS.includes(m[1].toLowerCase()))
      return iso(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  }
  return '';
}

const RE_POST = /post-?doc|پسادکتر|پست ?دکتر|پست‌دکتر/i;
const RE_PHD = /\bph\.?\s?d\b|doctoral|doctorate|دکتر[یا]/i;
const RE_ORG = /\b(eth|epfl|psi|wsl|empa|eawag|cern|chuv|zhaw|iheid)\b|universit|institut|hochschule|school|college|hospital|دانشگاه|مؤسسه|موسسه|پژوهشگاه/i;

const RE_NOT_ORG = /field|related|position|ph\.?d|doctor|postdoc|candidate|student|researcher|دکتر|بورسیه|مقطع/i;

function parse(html) {
  const out = [], news = [];
  for (const chunk of html.split('tgme_widget_message_wrap').slice(1)) {
    const id = chunk.match(/data-post="[^"\/]+\/(\d+)"/)?.[1];
    if (!id) continue;
    const body = chunk.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!body) continue;
    const text = toText(body);
    const lines = text.split('\n');
    const isPost = RE_POST.test(text), isPhd = RE_PHD.test(text);
    if (!isPost && !isPhd) {
      // everything else is a news post
      const img = chunk.match(/tgme_widget_message_(?:photo_wrap|video_thumb)[^>]*background-image:url\('([^']+)'\)/)?.[1]
        || chunk.match(/link_preview_(?:right_)?image[^>]*background-image:url\('([^']+)'\)/)?.[1] || '';
      const clean = l => l.replace(/[#@]\S+/g, '').replace(/^[^\p{L}\p{N}«"(]+/u, '').trim();
      const ls = lines.map(clean).filter(l => l.length > 1);
      if (!ls.length) continue;
      news.push({
        id: +id,
        url: `https://t.me/${CHANNEL}/${id}`,
        date: chunk.match(/<time datetime="([^"]+)"/)?.[1] || '',
        t: ls[0].slice(0, 160),
        x: ls.slice(1).join(' ').slice(0, 420),
        src: img,
      });
      continue;
    }
    // title: first line naming the position, preferring a Latin-script line
    const cand = lines.filter(l => RE_POST.test(l) || RE_PHD.test(l));
    const title = (cand.find(l => /[a-z]{3}/i.test(l)) || cand[0] || lines[0])
      .replace(/^[^\p{L}\p{N}]+/u, '').replace(/[#@]\S+/g, '').trim().slice(0, 140);
    const k = RE_POST.test(title) ? 'post' : RE_PHD.test(title) ? 'phd' : (isPost ? 'post' : 'phd');
    const orgLines = lines.filter(l => l !== title && RE_ORG.test(l) && l.length < 120);
    const org = (orgLines.find(l => !RE_NOT_ORG.test(l)) || orgLines[0] || '')
      .replace(/^[^\p{L}\p{N}]+/u, '').replace(/[#@]\S+/g, '')
      .replace(/\s*[-–]\s*سوئیس.*$/u, '').replace(/[\u{1F1E6}-\u{1F1FF}]/gu, '').trim().slice(0, 100);
    const funded = /fully funded|full[- ]?fund|فول ?فاند|فول‌فاند/i.test(text) ? 'فول‌فاند' : '';
    out.push({
      id: +id,
      url: `https://t.me/${CHANNEL}/${id}`,
      date: chunk.match(/<time datetime="([^"]+)"/)?.[1] || '',
      k, t: title, o: org, f: funded,
      d: findDeadline(text),
    });
  }
  return { out, news };
}

async function get(url) {
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (site updater)', 'accept-language': 'en' } });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.text();
}

let old = { posts: [] };
try { old = JSON.parse(await readFile(OUT, 'utf8')); } catch {}

const found = [], foundNews = [];
let members = old.members || '';
let before = '';
for (let p = 0; p < PAGES; p++) {
  const html = await get(`https://t.me/s/${CHANNEL}${before ? `?before=${before}` : ''}`);
  if (p === 0) {
    const m = html.match(/<span class="counter_value">([^<]+)<\/span>\s*<span class="counter_type">(?:subscribers|members)/);
    if (m) members = decode(m[1]).trim();
  }
  const ids = [...html.matchAll(/data-post="[^"\/]+\/(\d+)"/g)].map(m => +m[1]);
  const r = parse(html);
  found.push(...r.out);
  foundNews.push(...r.news);
  if (!ids.length) break;
  before = Math.min(...ids);
}

const byId = new Map(old.posts.map(x => [x.id, x]));
for (const x of found) byId.set(x.id, x);
const posts = [...byId.values()].sort((a, b) => b.id - a.id).slice(0, KEEP);

// ---- news, with images saved into the site (Telegram's image links expire)
let oldNews = { news: [] };
try { oldNews = JSON.parse(await readFile(NEWS_OUT, 'utf8')); } catch {}
const newsById = new Map(oldNews.news.map(x => [x.id, x]));
for (const x of foundNews) newsById.set(x.id, { ...x, img: newsById.get(x.id)?.img || '' });
const news = [...newsById.values()].sort((a, b) => b.id - a.id).slice(0, NEWS_KEEP);
await mkdir(NEWS_IMG, { recursive: true });
for (const n of news) {
  const file = `${n.id}.jpg`;
  if (n.src && !n.img) {
    try {
      const r = await fetch(n.src);
      if (r.ok) { await writeFile(new URL(file, NEWS_IMG), Buffer.from(await r.arrayBuffer())); n.img = `img/news/${file}`; }
    } catch (e) { console.log(`image ${n.id}: ${e.message}`); }
  }
  delete n.src;
}
const keepImgs = new Set(news.map(n => n.img && n.img.split('/').pop()).filter(Boolean));
for (const f of await readdir(NEWS_IMG)) if (f.endsWith('.jpg') && !keepImgs.has(f)) await unlink(new URL(f, NEWS_IMG));

const now = new Date().toISOString();
if (JSON.stringify(news) !== JSON.stringify(oldNews.news)) {
  await writeFile(NEWS_OUT, JSON.stringify({ updated: now, news }, null, 1) + '\n');
  console.log(`news.json: ${news.length} news (${foundNews.length} found now)`);
}
const changed = JSON.stringify(posts) !== JSON.stringify(old.posts) || members !== old.members;
if (!changed) { console.log(`No position change (${found.length} positions on the channel pages).`); process.exit(0); }
await writeFile(OUT, JSON.stringify({ updated: now, members, posts }, null, 1) + '\n');
console.log(`posts.json: ${posts.length} positions (${found.length} found now), members=${members}`);
