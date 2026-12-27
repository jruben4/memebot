// Finds meme pictures through SearXNG and downloads them safely.
import { lookup as dnsLookup } from 'node:dns';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

const MAX_BYTES = 8 * 1024 * 1024;
const MIN_BYTES = 8 * 1024;
const MIN_SIDE = 250;

// Shops, stock photos and video thumbnails: never the meme you wanted.
const SKIP_SITES = ['redbubble', 'teepublic', 'etsy', 'amazon', 'ebay', 'zazzle', 'walmart', 'aliexpress', 'spreadshirt',
  'cafepress', 'shutterstock', 'istockphoto', 'gettyimages', 'alamy', 'dreamstime', 'depositphotos', '123rf', 'facebook',
  'fbsbx', 'instagram', 'tiktok', 'youtube', 'ytimg', 'vimeo'];
export const site = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
const badSite = (host) => !host || host.split('.').some((part) => SKIP_SITES.includes(part));

export async function searchImages(query, { base = process.env.SEARXNG_URL, signal } = {}) {
  const url = new URL('search', base.endsWith('/') ? base : `${base}/`);
  url.search = new URLSearchParams({ q: query, categories: 'images', safesearch: '2', format: 'json' });
  const limit = AbortSignal.timeout(20000);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, limit]) : limit });
  if (!response.ok) throw new Error(`SearXNG answered ${response.status}`);
  const { results = [], unresponsive_engines: down = [] } = await response.json();
  return { results, down: down.map((e) => [e].flat().join(': ')).join(', ') };
}

/** Takes turns between searches, so one search can't fill the whole list. skipped counts why pictures were left out. */
export function shortlist(resultLists, seen, skipped = {}, max = 30) {
  const skip = (why) => { skipped[why] = (skipped[why] ?? 0) + 1; };
  const picked = new Map();
  const longest = Math.max(0, ...resultLists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of resultLists) {
      const r = list[i];
      if (!r) continue;
      if (!r.img_src || !r.url) { skip('no picture link'); continue; }
      const image = r.img_src.startsWith('//') ? `https:${r.img_src}` : r.img_src;
      const title = String(r.title ?? '').slice(0, 150);
      const [w, h] = String(r.resolution ?? '').match(/\d+/g)?.map(Number) ?? [];
      const why = (!image.startsWith('https://') || !/^https?:/.test(r.url)) ? 'not https'
        : badSite(site(image)) || badSite(site(r.url)) ? 'shop, stock or video site'
          : /\bblank\b|\btemplate\b/i.test(title) ? 'blank template'
            : Math.min(w ?? MIN_SIDE, h ?? MIN_SIDE) < MIN_SIDE ? 'too small'
              : seen.has(image) ? 'already posted'
                : picked.has(image) ? 'found twice' : '';
      if (why) { skip(why); continue; }
      picked.set(image, { image, source: r.url, title });
      if (picked.size === max) return [...picked.values()];
    }
  }
  return [...picked.values()];
}

// Search results are chosen by strangers. Never let one point the bot at the home network.
const privateNets = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) privateNets.addSubnet(net, bits, 'ipv4');
export function isPublic(address) {
  if (isIP(address) === 4) return !privateNets.check(address, 'ipv4');
  // Global IPv6 is 2000::/3; 2002::/16 and 2001::/32 can wrap private IPv4 addresses.
  return /^[23][0-9a-f]{3}:/i.test(address) && !/^(2002:|2001:(0{1,4})?:)/i.test(address);
}
function publicLookup(host, options, callback) {
  dnsLookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const ok = addresses.filter((a) => isPublic(a.address));
    if (!ok.length) return callback(new Error('Not a public address'));
    return options.all ? callback(null, ok) : callback(null, ok[0].address, ok[0].family);
  });
}

export function imageType(b) {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null; // GIFs too: the model can't look at animations
}

/** network is only for tests. */
export function download(url, { signal, redirects = 3, network = {} } = {}) {
  return new Promise((done, fail) => {
    const { protocol, hostname } = new URL(url);
    const bare = hostname.replace(/^\[|\]$/g, '');
    if (protocol !== 'https:' || (isIP(bare) && !isPublic(bare))) throw new Error('Not a public https address');
    const limit = AbortSignal.timeout(10000);
    const request = https.get(url, {
      lookup: publicLookup,
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; memebot)', accept: 'image/jpeg,image/png,image/webp' },
      ...network,
    }, (response) => {
      const { statusCode, headers } = response;
      if (statusCode >= 300 && statusCode < 400 && headers.location && redirects) {
        response.destroy();
        try {
          download(new URL(headers.location, url).href, { signal, redirects: redirects - 1, network }).then(done, fail);
        } catch (e) { fail(e); }
        return;
      }
      if (statusCode !== 200) { response.destroy(); fail(new Error(`HTTP ${statusCode}`)); return; }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) response.destroy(new Error('Too large'));
        else chunks.push(chunk);
      });
      response.on('error', fail);
      response.on('end', () => {
        const data = Buffer.concat(chunks);
        const ext = imageType(data);
        if (!ext || size < MIN_BYTES) fail(new Error('Not a usable picture'));
        else done({ data, ext });
      });
    });
    request.on('error', fail);
  });
}
