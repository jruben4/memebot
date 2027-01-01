import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Codex } from '../src/codex.js';
import { artPrompt, captionMeme, drawCaptions, drawMeme } from '../src/create.js';
import { checkRows, sessionRows } from '../src/diagnostics.js';
import { earlierPrompt, findMeme, tastePrompt, transcript } from '../src/director.js';
import { canSeeGames, gameIn } from '../src/game.js';
import { History, thumb } from '../src/history.js';
import { download, imageType, isPublic, searchImages, shortlist } from '../src/images.js';
import { decide, lately } from '../src/rejoin.js';
import { Session } from '../src/session.js';
import { Auto } from '../src/auto.js';
import { over, Quota, readLimits, same, stopping, summary, warning } from '../src/quota.js';
import { notice } from '../src/report.js';
import { spokenCommand } from '../src/spoken.js';
import { aboutMeme, spokenVote, Votes } from '../src/votes.js';
import { Store } from '../src/store.js';
import { tryout } from '../src/tryout.js';
import { TEMPLATES, templatePicture } from '../src/templates.js';
import { localHost, Web } from '../src/web.js';

const PNG = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(9000)]);
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));

// ---- Codex: the real program, talking to a stand-in AI server
let ai; let requests = []; let reply;
before(async () => {
  ai = http.createServer((q, s) => {
    const b = []; q.on('data', (c) => b.push(c)).on('end', () => {
      if (q.method !== 'POST') { s.statusCode = 404; s.end(); return; }
      requests.push(JSON.parse(Buffer.concat(b))); reply(s);
    });
  });
  ai.port = await listen(ai);
});
after(() => { ai.close(); ai.closeAllConnections(); });
const says = (text) => (s) => {
  s.writeHead(200, { 'content-type': 'text/event-stream' });
  const ev = (type, o) => s.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
  ev('response.created', { response: { id: 'r' } });
  ev('response.output_item.done', { output_index: 0, item: { type: 'message', role: 'assistant', id: 'm', content: [{ type: 'output_text', text }] } });
  ev('response.completed', { response: { id: 'r', usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }); s.end();
};
const makeCodex = (o) => {
  const home = mkdtempSync(join(homedir(), '.memebot-test-'));
  after(() => execFileSync('rm', ['-r', home]));
  return new Codex({ home, extraConfig: `model_provider = "mock"\nmodel_providers = { mock = { name = "mock", base_url = "http://127.0.0.1:${ai.port}/v1", wire_api = "responses", request_max_retries = 0 } }`, ...o });
};
const schema = { type: 'object', properties: { choice: { type: 'integer' } }, required: ['choice'], additionalProperties: false };

test('codex: answers, sends pictures, has no command tools, saves nothing said', async () => {
  const codex = makeCodex(); requests = []; reply = says('{"choice":2}');
  assert.equal(await codex.signedIn(), false);
  let usage; assert.deepEqual(await codex.ask({ onUsage: (u) => { usage = u; }, prompt: 'SECRETPHRASE', schema, images: [{ data: PNG, ext: 'png' }] }), { choice: 2 });
  assert.equal(usage.output_tokens, 1);
  const sent = JSON.stringify(requests[0]);
  assert.match(sent, /SECRETPHRASE/); assert.match(sent, /data:image/); assert.match(sent, /help a Discord bot post memes/);
  assert.doesNotMatch(sent, /exec_command\b.{0,40}cmd|spawn_agent|"shell"/);
  for (const f of readdirSync(codex.home, { recursive: true, withFileTypes: true })) {
    if (f.isFile()) assert.ok(!readFileSync(join(f.parentPath, f.name)).includes('SECRETPHRASE'), f.name);
  }
  assert.deepEqual(readdirSync(tmpdir()).filter((f) => f.startsWith('memebot-') && existsSync(join(tmpdir(), f, 'schema.json'))), []);
});

test('codex: reports usage limits, honours cancelling and timeouts, then recovers', async () => {
  const codex = makeCodex({ timeoutMs: 3000 });
  reply = (s) => { s.writeHead(429, { 'content-type': 'application/json' }); s.end(JSON.stringify({ error: { type: 'usage_limit_reached', message: 'x', plan_type: 'plus' } })); };
  await assert.rejects(codex.ask({ prompt: 'x', schema }), /usage limit/i);
  reply = () => {}; // never answers
  const stop = new AbortController(); setTimeout(() => stop.abort(), 500);
  await assert.rejects(codex.ask({ prompt: 'x', schema, signal: stop.signal }));
  await assert.rejects(codex.ask({ prompt: 'x', schema }));
  reply = says('{"choice":0}');
  assert.deepEqual(await codex.ask({ prompt: 'x', schema }), { choice: 0 });
});

// ---- Pictures
test('only public addresses', () => {
  for (const a of ['192.168.1.10', '10.1.1.1', '127.0.0.1', '172.19.0.2', '169.254.169.254', '100.100.1.1', '0.0.0.0', '255.255.255.255', '::1', 'fe80::1', 'fd00::1', '::ffff:192.168.0.1', '2002:c0a8:1::', '2001:0:1::', '64:ff9b::c0a8:1']) assert.equal(isPublic(a), false, a);
  for (const a of ['1.1.1.1', '151.101.0.1', '2606:4700::1111', '2001:4860:4860::8888']) assert.equal(isPublic(a), true, a);
});

test('download: refuses private targets, wrong types and huge files; follows safe redirects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=memes.example', '-addext', 'subjectAltName=DNS:memes.example', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  const pages = {
    '/ok': (s) => s.end(PNG), '/html': (s) => s.end('<html>'.repeat(5000)), '/tiny': (s) => s.end(PNG.subarray(0, 70)),
    '/moved': (s) => { s.writeHead(302, { location: '/ok' }); s.end(); },
    '/home': (s) => { s.writeHead(302, { location: 'https://192.168.0.1/x.png' }); s.end(); },
    '/http': (s) => { s.writeHead(302, { location: 'http://memes.example/x.png' }); s.end(); },
    '/loop': (s) => { s.writeHead(302, { location: '/loop' }); s.end(); },
    '/huge': (s) => { s.on('error', () => {}); const go = () => { while (!s.destroyed && s.write(Buffer.alloc(1 << 20))); if (!s.destroyed) s.once('drain', go); }; go(); },
    '/404': (s) => { s.statusCode = 404; s.end(PNG); },
  };
  const server = https.createServer({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (q, s) => pages[q.url](s));
  const port = await listen(server);
  const network = { ca: readFileSync(join(dir, 'c')), lookup: (h, o, cb) => (o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) };
  const get = (p) => download(`https://memes.example:${port}${p}`, { network });
  assert.deepEqual(await get('/ok'), { data: PNG, ext: 'png' });
  assert.equal((await get('/moved')).ext, 'png');
  for (const p of ['/html', '/tiny', '/home', '/http', '/loop', '/huge', '/404']) await assert.rejects(get(p), undefined, p);
  await assert.rejects(download(`https://127.0.0.1:${port}/ok`), /public/);
  await assert.rejects(download(`https://[::1]:${port}/ok`), /public/);
  await assert.rejects(download(`https://localhost:${port}/ok`), /public/); // a name that leads home
  server.close(); server.closeAllConnections();
  assert.equal(imageType(Buffer.from('GIF89a...........')), null);
});

test('shortlist drops junk and repeats, and mixes searches', () => {
  const r = (n, o) => ({ img_src: `https://i.imgflip.com/${n}.jpg`, url: 'https://imgflip.com/x', title: 't', resolution: '800×600', ...o });
  const skipped = {}; const out = shortlist([
    [r(1), r(2), r('seen'), r('s', { url: 'https://www.redbubble.com/x' }), r('v', { img_src: 'https://lookaside.fbsbx.com/x' })],
    [r(3), r(1), r('b', { title: 'Nut Button Blank Template' }), r('small', { resolution: '200x200' }), r('h', { img_src: 'http://a.com/x.jpg' }), r('n', { resolution: '' }), {}],
  ], new Set(['https://i.imgflip.com/seen.jpg']), skipped);
  assert.deepEqual(skipped, { 'found twice': 1, 'already posted': 1, 'blank template': 1, 'shop, stock or video site': 2, 'too small': 1, 'not https': 1, 'no picture link': 1 });
  assert.deepEqual(out.map((x) => x.image.match(/(\w+)\.jpg/)[1]), ['1', '3', '2', 'n']);
});

test('searxng request', async () => {
  let asked; const s = http.createServer((q, r) => { asked = q.url; r.end('{"results":[{"img_src":"x"}],"unresponsive_engines":[["duckduckgo images","CAPTCHA"]]}'); });
  const port = await listen(s);
  assert.deepEqual(await searchImages('car & cliff meme', { base: `http://127.0.0.1:${port}` }), { results: [{ img_src: 'x' }], down: 'duckduckgo images: CAPTCHA' });
  assert.equal(asked, '/search?q=car+%26+cliff+meme&categories=images&safesearch=2&format=json');
  s.close(); s.closeAllConnections();
});

// ---- Choosing
const lines = [{ userId: '9', name: 'Dave', text: 'I drove off the "cliff"\nagain' }, { userId: '7', name: 'Al', text: 'lol' }, { userId: '9', name: 'Dave', text: 'yep' }];
const result = (n) => ({ img_src: `https://a.com/${n}.jpg`, url: 'https://a.com/p', title: `T${n}` });
const flow = (answers, o = {}) => {
  const asked = [];
  return { asked, run: () => findMeme({ lines, seen: new Set(), ask: async (q) => { asked.push(q); return answers.shift(); }, search: async () => ({ results: Array.from({ length: 14 }, (_, i) => result(i + 1)), down: 'ddg: CAPTCHA' }), get: async (u) => { if (u.includes('/2.')) throw new Error('404'); return { data: Buffer.from(u), ext: 'jpg' }; }, ...o }) };
};

test('names never reach the AI', () => {
  assert.equal(transcript(lines), '"Person 1: I drove off the \\"cliff\\"\\nagain"\n"Person 2: lol"\n"Person 1: yep"');
});

test('finds, replaces failed downloads, and maps the choice to the right picture', async () => {
  const f = flow([{ funny: true, searches: ['x meme'] }, { choice: 2, about: 'car joke', why: 'Crashed.' }], { taste: { liked: [{ about: 'dry "joke"', up: 2, down: 0 }], disliked: [] } });
  const meme = await f.run(); assert.equal(meme.about, 'car joke'); assert.equal(meme.why, 'Crashed.');
  for (const q of f.asked) assert.match(q.prompt, /- "dry \\"joke\\"" \(2 up, 0 down\)/);
  assert.equal(meme.image, 'https://a.com/3.jpg'); // 2 failed, so the second picture shown was 3
  assert.equal(meme.data.toString(), 'https://a.com/3.jpg');
  assert.equal(f.asked[1].images.length, 10); // the failed one was replaced
  assert.match(f.asked[1].prompt, /2\. "T3"/);
  assert.doesNotMatch(f.asked[0].prompt + f.asked[1].prompt, /Dave/);
});

test('refuses a repeat even from a new link, and tries the others once', async () => {
  const earlier = ['Two Spider-Men pointing', 'Drake'];
  const f = flow([{ funny: true, searches: ['x'] }, { choice: 1, same_as: 1, about: 'spidey' }, { choice: 1, same_as: 0, about: 'new' }], { earlier });
  const meme = await f.run(); assert.equal(meme.image, 'https://a.com/3.jpg'); assert.equal(meme.about, 'new');
  assert.deepEqual(f.asked.map((q) => q.images?.length), [undefined, 10, 9]);
  for (const q of f.asked) assert.match(q.prompt, /1\. "Two Spider-Men pointing"\n2\. "Drake"\nNever use any/);
  assert.equal(await flow([{ funny: true, searches: ['x'] }, { choice: 1, same_as: 1 }, { choice: 2, same_as: 2 }], { earlier }).run(), null);
  assert.ok(await flow([{ funny: true, searches: ['x'] }, { choice: 1, same_as: 9 }], { earlier }).run()); // no such meme, so not a repeat
  assert.equal(earlierPrompt([]), '');
});

test('diagnostics: explain a check without repeating what was said', async () => {
  const trace = { at: Date.now(), trigger: 'auto' };
  const answers = [{ verdict: 'yes', funny: true, searches: ['cliff meme'] }, { choice: 1, same_as: 1, about: 'x', why: 'y' }, { choice: 2, same_as: 0, about: 'x', why: 'y' }];
  await flow([], { earlier: ['Drake'], trace, taste: { liked: [], disliked: [] }, ask: async (q) => { q.onUsage({ input_tokens: 10, cached_input_tokens: 4, output_tokens: 1 }); return answers.shift(); } }).run();
  trace.outcome = 'posted'; trace.ms.total = 65000;
  const rows = Object.fromEntries(checkRows(trace));
  assert.equal(rows['Search: cliff meme'], '14 found; engines down: ddg: CAPTCHA'); assert.equal(rows['Downloads that failed'], '404 ×1');
  assert.match(rows['Picture 1'], /T1 \(a\.com\); rejected as a repeat of "Drake"/); assert.match(rows['Picture 3'], /T4.*picked/);
  assert.equal(rows['Codex tokens'], '30 in (12 cached), 3 out, 3 requests'); assert.match(rows.Time, /^65\.0s total/); assert.equal(rows['Talk it had to go on'], '3 lines, 8 words');
  assert.doesNotMatch(JSON.stringify(trace), /drove|Dave|again/);
  assert.deepEqual(sessionRows({ startedAt: 0, lastSeen: 60000, numbers: { audio: { causes: {}, lastLostAt: 0 }, speech: { seconds: 0, scored: 0, workMs: 0 } } }), [['Length', '1 min'], ['Checks', 'none']]); // no made-up zeros
  const session = { startedAt: 1000, lastSeen: 601000, endReason: '/memes stop', setup: { version: '1' }, checks: [trace, { outcome: 'error', error: 'boom' }, { outcome: 'not_funny' }],
    numbers: { audio: { causes: { 'could not decrypt': 5, 'could not decode': 0 }, lastLostAt: 3000 }, speech: { clips: 2, seconds: 10, words: 20, workMs: 2000, worstWaitMs: 500, scoreSum: -0.2, scored: 2, empty: 0, rejected: 1, reconnects: 0 } } };
  assert.deepEqual(Object.fromEntries(sessionRows(session)), {
    Length: '10 min', 'Ended because': '/memes stop', Checks: '3: Posted a meme ×1, Error ×1, Nothing worth a meme ×1', 'Time per check': '65.0s average, 65.0s worst', 'Codex tokens': '33',
    'Errors while looking': 'boom ×1', 'Speech heard': '10s in 2 clips, 20 words', 'Speech-to-text speed': '5.0× real time', 'Longest wait for speech-to-text': '0.5s', 'Speech-to-text confidence': '90%',
    'Clips with no words': '0', 'Phrases dropped as likely noise': '1', 'Lost audio by cause': 'could not decrypt ×5', 'Last lost audio': '2s into the session', Reconnects: '0', Setup: 'version 1',
  });
});

test('funny score: holds back weak memes unless someone asked, and uses the channel name', async () => {
  const go = (scores, o) => { const trace = {}; const f = flow([{ verdict: 'yes', funny: true, searches: ['x'] }, { scores, choice: 2, same_as: 0, about: 'a', why: 'w' }], { minScore: 7, channel: 'factorio', trace, ...o }); return f.run().then((meme) => ({ meme, trace, f })); };
  const weak = await go([3, 6, 2, 1, 1]); assert.equal(weak.meme, null); assert.equal(weak.trace.outcome, 'below_bar');
  const rows = Object.fromEntries(checkRows(weak.trace)); assert.equal(rows.Result, 'Not funny enough'); assert.match(rows['Picture 2'], /funny 6\/10/); assert.equal(rows['Funny score needed'], '7');
  for (const q of weak.f.asked) assert.match(q.prompt, /channel is named "factorio"/);
  const named = await go([3, 6, 2, 1, 1], { game: 'Hades "II"' }); assert.equal(Object.fromEntries(checkRows(named.trace)).Game, 'Hades "II"');
  for (const q of named.f.asked) assert.ok(q.prompt.includes('playing "Hades \\"II\\""')); assert.equal(rows.Game, undefined);
  assert.equal((await go([3, 7, 2, 1, 1])).meme.score, 7); // exactly on the line counts
  assert.equal((await go([], {})).meme, null); // no scores is not a pass
  assert.equal((await go([3, 4, 2, 1, 1], { force: true })).meme.score, 4);
});

test('posts nothing when not funny, none fit, or the answer is out of range', async () => {
  const f = flow([{ funny: false, searches: ['x'] }]); assert.equal(await f.run(), null); assert.equal(f.asked.length, 1);
  for (const choice of [0, 11, -1]) assert.equal(await flow([{ funny: true, searches: ['x'] }, { choice }]).run(), null);
});

test('survives one failed search, reports when all fail', async () => {
  let n = 0;
  assert.ok(await flow([{ funny: true, searches: ['a', 'b'] }, { choice: 1 }], { search: async () => { if (!n++) throw new Error('x'); return { results: [result(1)] }; } }).run());
  await assert.rejects(flow([{ funny: true, searches: ['a'] }], { search: async () => { throw new Error('down'); } }).run(), /Image search failed: down/);
});

test('settings survive a restart; a damaged opt-out list is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'store-')); const s = new Store(dir);
  s.setIgnored('a', true); s.setIgnored('b', true); s.setIgnored('a', false); s.setChannel('g', 'c');
  s.setStyle('g', 'draw'); assert.equal(new Store(dir).style.g, 'draw'); s.setPicky('g', 8); assert.equal(new Store(dir).picky.g, 8);
  for (let i = 0; i < 502; i++) s.addPosted(`u${i}`);
  const again = new Store(dir);
  assert.deepEqual([...again.ignored], ['b']); assert.equal(again.channels.g, 'c');
  assert.equal(again.posted.size, 500); assert.ok(!again.posted.has('u1') && again.posted.has('u501'));
  writeFileSync(join(dir, 'ignored.json'), '["b');
  assert.throws(() => new Store(dir));
});

test('game: what most of the call is playing, and never asks for what is switched off', async () => {
  const call = (people) => ({ // id -> [activity type, name]; ids starting with "bot" are bots
    members: new Map(Object.keys(people).map((id) => [id, { id, user: { bot: id.startsWith('bot') } }])),
    guild: { presences: { cache: new Map([...Object.entries(people), ['away', [0, 'Chess']]].filter(([, a]) => a).map(([id, [type, name]]) => [id, { activities: [{ type: 4, name: 'Custom Status' }, { type, name }] }])) } },
  });
  assert.equal(gameIn(call({ a: [0, 'PUBG'], b: [0, 'Factorio'], c: [0, 'pubg '], d: null, bot1: [0, 'Factorio'], bot2: [0, 'Factorio'] })), 'PUBG');
  assert.equal(gameIn(call({ a: [0, 'PUBG'], b: [0, 'Factorio'] })), 'PUBG or Factorio');
  assert.equal(gameIn(call({ a: [0, 'PUBG'], b: [0, 'Factorio'] }), (id) => id === 'a'), 'Factorio');
  assert.equal(gameIn(call({ a: [2, 'Spotify'], b: null })), ''); assert.equal(gameIn({ members: new Map([['a', { id: 'a', user: {} }]]), guild: {} }), '');
  assert.equal(gameIn(call({ a: [0, `x\n${'y'.repeat(200)}`] })).length, 60);
  const answer = (flags, ok = true) => async () => ({ ok, status: 401, json: async () => ({ flags }) });
  assert.equal(await canSeeGames('t', answer(1 << 12)), true); assert.equal(await canSeeGames('t', answer(1 << 13)), true);
  const original = console.error; console.error = () => {};
  try {
    assert.equal(await canSeeGames('t', answer(1 << 15)), false); assert.equal(await canSeeGames('t', answer(1 << 12, false)), false);
    assert.equal(await canSeeGames('t', async () => { throw new Error('offline'); }), false);
  } finally { console.error = original; }
});

const make = (how, answer, o = {}) => {
  const trace = {}; const asked = []; const notes = [];
  return how({ lines, trace, ask: async (q) => { asked.push(q); return answer; }, note: (t) => notes.push(t), minScore: 7, ...o }).then((meme) => ({ meme, trace, asked, notes }));
};

test('templates: every one has a text box for each slot, inside the picture', () => {
  for (const [id, { name, file, use, slots, boxes }] of Object.entries(TEMPLATES)) {
    assert.ok(name && use && ['png', 'jpg'].includes(file), id); assert.equal(slots.length, boxes.length, id);
    for (const [x, y, w, h, color] of boxes) assert.ok(x >= 0 && y >= 0 && w > 0.1 && h > 0.04 && x + w <= 1.001 && y + h <= 1.001 && ['black', 'white'].includes(color), id);
  }
});

test('captions: best idea wins, weak or repeated templates are left out, and nothing said is kept', async () => {
  const option = (template, score, ...texts) => ({ template, texts, score, about: `about ${template}`, why: 'Crashed again.' });
  const answer = { verdict: 'yes', funny: true, options: [option('fine', 5, 'a', 'b'), option('gru', 8, 'drive', 'win', 'ocean\n now'), option('nope', 10, 'x')] };
  let job; const o = { used: ['pooh'], templateDir: '/x', picture: async (id, dir) => Buffer.from(`${dir}/${id}`), draw: async (j) => { job = j; return Buffer.from('jpeg'); } };
  const { meme, trace, asked } = await make(captionMeme, answer, o);
  assert.deepEqual([meme.kind, meme.template, meme.score, meme.ext, meme.about, meme.source], ['caption', 'gru', 8, 'jpg', 'about gru', undefined]);
  assert.deepEqual(job.texts, ['drive', 'win', 'ocean now', '']); assert.equal(job.picture.toString(), '/x/gru'); assert.equal(job.boxes.length, 4);
  assert.match(asked[0].prompt, /gru \(Gru's Plan\)/); assert.doesNotMatch(asked[0].prompt, /pooh|Dave/);
  assert.ok(!asked[0].schema.properties.options.items.properties.template.enum.includes('pooh'));
  const rows = Object.fromEntries(checkRows({ ...trace, style: 'caption' })); assert.equal(rows.Style, 'Caption classic templates'); assert.equal(rows['Idea 2'], "Gru's Plan; funny 8/10; picked");
  assert.doesNotMatch(JSON.stringify(trace), /ocean|drove/);
  const low = await make(captionMeme, answer, { ...o, minScore: 9 }); assert.equal(low.meme, null); assert.equal(low.trace.outcome, 'below_bar');
  assert.equal((await make(captionMeme, answer, { ...o, minScore: 9, force: true })).meme.score, 8);
  for (const bad of [{ verdict: 'dull', funny: false, options: [] }, { verdict: 'yes', funny: true, options: [option('fine', 9, ' ', '')] }]) assert.equal((await make(captionMeme, bad, o)).trace.outcome, 'not_funny');
});

test('captions: drawn on the picture, and templates are downloaded once', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'tpl-')), 'templates'); let gets = 0;
  const get = async (url) => { gets++; assert.match(url, /^https:\/\/raw\.githubusercontent\.com\/jacebrowning\/memegen\/[0-9a-f]{40}\/templates\/fine\/default\.png$/); return { data: readFileSync(new URL('../icon.png', import.meta.url)) }; };
  const picture = await templatePicture('fine', dir, { get }); assert.deepEqual(await templatePicture('fine', dir, { get }), picture); assert.equal(gets, 1);
  const python = process.env.TEST_PYTHON; const draw = (texts) => drawCaptions({ picture, boxes: TEMPLATES.fine.boxes, texts, python });
  const [plain, short, long] = await Promise.all([draw(['', '']), draw(['oh no', '']), draw(['word '.repeat(60), `${'x'.repeat(120)}`])]);
  for (const d of [plain, short, long]) assert.equal(imageType(d), 'jpg');
  assert.notDeepEqual(plain, short);
  const same = await Promise.all([draw(['Enemies hear', 'you']), draw(['ENEMIES HEAR', 'You']), draw(['eNeMiEs HeAr', 'you'])]); assert.deepEqual(same[0], same[1]); assert.notDeepEqual(same[0], same[2]); // one style per meme, except mocking
  await assert.rejects(drawCaptions({ picture: Buffer.from('not a picture'), boxes: [], texts: [], python }), /captions/);
});

test('drawings: only a good idea gets drawn, and the artist never sees the conversation', async () => {
  const idea = { verdict: 'yes', funny: true, scene: 'A raccoon steers a sinking car', words: 'Shortcut', score: 8, about: 'raccoon', why: 'Crashed.' };
  let request; const art = async (r) => { request = r; return { data: PNG, ext: 'png' }; };
  const { meme } = await make(drawMeme, idea, { art }); assert.deepEqual([meme.kind, meme.ext, meme.about], ['drawing', 'png', 'raccoon']);
  assert.match(request.prompt, /raccoon steers[^]*"Shortcut"[^]*No real people/); assert.doesNotMatch(request.prompt, /drove|Dave|Person 1/);
  assert.match(artPrompt({ scene: 'x', words: '' }), /No text anywhere/);
  request = null; assert.equal((await make(drawMeme, { ...idea, score: 5 }, { art })).trace.outcome, 'below_bar'); assert.equal(request, null);
  assert.equal((await make(drawMeme, idea, { art: async () => null })).trace.outcome, 'not_drawn');
});

test('codex drawing: collects the picture, cleans up, and reports limits', async () => {
  const home = mkdtempSync(join(tmpdir(), 'art-')); const bin = join(home, 'fake'); const seen = join(home, 'seen');
  const fake = (body) => { writeFileSync(bin, `#!/bin/sh\necho "$@" > ${seen}\n${body}\n`); chmodSync(bin, 0o755); };
  const png = new URL('../icon.png', import.meta.url).pathname; const codex = new Codex({ home, bin });
  fake(`mkdir -p "$CODEX_HOME/generated_images/t"; cp ${png} "$CODEX_HOME/generated_images/t/a.png"; echo '{"type":"turn.completed","usage":{"input_tokens":3}}'`);
  let usage; const got = await codex.draw({ prompt: 'x', onUsage: (u) => { usage = u; } });
  assert.equal(got.ext, 'png'); assert.deepEqual(got.data, readFileSync(png)); assert.equal(usage.input_tokens, 3);
  assert.ok(!existsSync(join(home, 'generated_images'))); assert.match(readFileSync(seen, 'utf8'), /image_generation=true.*artist\.md/);
  fake(`echo '{"type":"turn.completed"}'`); assert.equal(await codex.draw({ prompt: 'x' }), null);
  fake(`echo '{"type":"turn.failed","error":{"message":"You hit your usage limit"}}'`); await assert.rejects(codex.draw({ prompt: 'x' }), /usage limit/);
});

test('typed test: uses the set style, shows its reasoning, and saves nothing', async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'try-'))); const history = new History(store); store.setStyle('g', 'draw');
  const idea = { verdict: 'yes', funny: true, scene: 'A boat', words: '', score: 6, about: 'boat', why: 'It sank.' }; let prompt;
  const codex = { ask: async (q) => { prompt = q.prompt; q.onUsage({ input_tokens: 5, output_tokens: 1 }); return idea; }, draw: async () => ({ data: PNG, ext: 'png' }) };
  const go = () => tryout({ text: 'make a meme about boats', guildId: 'g', game: 'PUBG', codex, store, history });
  const reply = await go(); assert.equal(reply.files[0].name, 'meme.png');
  assert.match(reply.content, /Draw new pictures\*\*, funny 6\/10\. In a call this would be held back, where it needs 7[^]*It sank\.[^]*Drawn by AI[^]*Codex tokens: 5 in/);
  assert.match(prompt, /typed this to try[^]*make a meme about boats[^]*playing "PUBG"[^]*ask for a meme/); assert.doesNotMatch(prompt, /Ignore talk about memes|Decide if/); assert.match(prompt, /illness, death/);
  assert.equal(history.index().length, 0); assert.equal(store.posted.size, 0);
  Object.assign(idea, { funny: false, verdict: 'off_limits' }); const none = await go(); assert.deepEqual(none.files, []); assert.match(none.content, /came back with nothing: nothing worth a meme[^]*not a joking matter/);
  await make(drawMeme, idea, {}).then(({ asked }) => assert.match(asked[0].prompt, /Decide if[^]*Ignore talk about memes/));
  await make(drawMeme, idea, { force: true }).then(({ asked }) => assert.match(asked[0].prompt, /asked for a meme right now[^]*Ignore talk about memes/));
});

test('frequency: a server\'s choice beats the container settings, and works mid-call', () => {
  const dir = mkdtempSync(join(tmpdir(), 'freq-')); const store = new Store(dir); const container = { checkMs: 90000, gapMs: 180000, minWords: 25 };
  assert.deepEqual(store.pace('g', container), { gapMs: 180000, checkMs: 90000 });
  store.setMinutes('g', 1); assert.deepEqual(new Store(dir).pace('g', container), { gapMs: 60000, checkMs: 60000 }); assert.equal(store.pace('other', container).gapMs, 180000);
  let looks = 0; const s = Object.assign(Object.create(Session.prototype), { lines: [], notes: [], guild: { id: 'g' }, record: { startedAt: 1e6 }, nextCheck: 0, lastMeme: 1e6, newWords: 99, deps: { store, pace: container }, look: async () => { looks++; } });
  store.setMinutes('g', 10); s.tick(1e6 + 9.9 * 60000 - 9 * 60000); assert.equal(looks, 0); assert.deepEqual(s.waiting(1e6 + 1), { until: 1e6 + 600000, reason: 'gap' });
  store.setMinutes('g', 1); s.record.lastSeen = 1e6 + 60000; s.tick(1e6 + 60000); assert.equal(looks, 1); assert.equal(s.nextCheck, 1e6 + 120000);
});

test('automeme: joins for people who turned it on, and leaves after the last of them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'auto-')); const store = new Store(dir); const guild = { id: 'g', afkChannelId: 'afk', channels: { cache: new Map() } };
  for (const id of ['a', 'b', 'afk']) guild.channels.cache.set(id, { id, guild, members: new Map(), isVoiceBased: () => true });
  guild.channels.cache.set('text', { id: 'text', isVoiceBased: () => false });
  let session; let begun = []; let works = true; let during = () => {}; let auto;
  const end = async () => { const v = session.voice.id; session = undefined; auto.quiet.add(v); await auto.check(guild); };
  const make = () => new Auto({ store, session: () => session, canStart: () => true, begin: async (voice) => { begun.push(voice.id); if (works) session = { voice, auto: true, stop: end }; during(); return works; } });
  auto = make();
  const move = async (id, to, bot = false) => { for (const c of guild.channels.cache.values()) c.members?.delete(id); if (to) guild.channels.cache.get(to).members.set(id, { id, user: { bot } }); await auto.check(guild); };
  await move('jason', 'a'); assert.deepEqual(begun, []); // off for everyone at first
  store.setAuto('g', 'jason', 'text'); store.setAuto('g', 'shandy', 'text'); store.setAuto('g', 'robot', 'text'); assert.ok(new Store(dir).auto.g.jason);
  await auto.check(guild); assert.deepEqual(begun, ['a']); // turned on while already in a call
  await move('mike', 'a'); await move('shandy', 'a'); await move('jason', null); assert.equal(session.voice.id, 'a'); // shandy keeps it
  await move('shandy', null); assert.equal(session, undefined); // mike alone doesn't
  await move('shandy', 'a'); assert.equal(session.voice.id, 'a'); assert.equal(begun.length, 2);
  await move('jason', 'b'); assert.equal(session.voice.id, 'a'); await move('shandy', null); assert.equal(session.voice.id, 'b'); // free, so goes to jason
  await end(); assert.equal(session, undefined); await move('shandy', 'b'); assert.equal(session, undefined); // stopped by hand: stays out
  await move('jason', null); await move('shandy', null); await move('jason', 'b'); assert.equal(session.voice.id, 'b'); // a fresh call
  await move('jason', 'afk'); assert.equal(session, undefined); await move('robot', 'a', true); assert.equal(session, undefined);
  works = false; begun = []; await move('jason', 'a'); await move('mike', null); await move('mike', 'a'); assert.deepEqual(begun, ['a']); // one try
  works = true; await move('jason', null); during = () => guild.channels.cache.get('a').members.delete('jason'); await move('jason', 'a'); assert.equal(session, undefined); // left while it connected
  during = () => {}; await move('jason', 'a'); session.auto = false; await move('jason', null); assert.ok(session); // started by hand: not ours to stop
  session = undefined; store.setAuto('g', 'jason', null); begun = []; await move('jason', 'b'); assert.deepEqual(begun, []); assert.equal(new Store(dir).auto.g.jason, undefined);
});

test('allowance: warns once at half, stops at 80, and lets someone start anyway', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-')); const store = new Store(dir);
  const answer = (five, week, r5 = 100000, rw = 900000) => ({ rateLimits: { primary: { usedPercent: five, windowDurationMins: 300, resetsAt: r5 }, secondary: { usedPercent: week, windowDurationMins: 10080, resetsAt: rw } } });
  let now = 1e9; let reply = answer(49, 10); const codex = { busy: false, limits: async () => { if (reply instanceof Error) throw reply; return reply; } }; let quota = new Quota({ codex, store });
  const step = async (r, allowed) => { reply = r; now += 60000; const limits = await quota.read(now); return Quota.plan(limits, quota.toWarn(limits), allowed); };
  assert.deepEqual(await step(answer(49, 10)), {}); const { warn } = await step(answer(50, 10)); assert.match(warning(warn), /5-hour ChatGPT limit is 50% used\. It resets <t:100000:R>\. I'll stop by myself at 80%/);
  quota = new Quota({ codex, store: new Store(dir) }); // still told after a restart
  assert.deepEqual(await step(answer(60, 10, 100005)), {}); assert.equal((await step(answer(60, 55))).warn[0].minutes, 10080); assert.deepEqual(await step(answer(79, 56)), {});
  const { stop } = await step(answer(80, 56)); assert.match(stopping(stop), /80% used[^]*\/memes start/);
  const allowed = over(readLimits(answer(80, 56))); assert.deepEqual(await step(answer(95, 60), allowed), {}); // started anyway
  assert.equal((await step(answer(95, 81), allowed)).stop[0].minutes, 10080); // the other limit still counts
  assert.equal((await step(answer(51, 60, 118000), allowed)).warn.length, 1); assert.equal((await step(answer(85, 60, 118000), allowed)).stop.length, 1); // after a reset, both apply again
  assert.ok(!same({ minutes: 300, resetsAt: 100000 }, { minutes: 300, resetsAt: 118000 }));
  assert.equal(summary(readLimits(answer(23, 61))), '23% of the 5-hour limit, resets <t:100000:R> · 61% of the weekly limit, resets <t:900000:R>');
  assert.deepEqual(readLimits({ rateLimits: { primary: null, secondary: null } }), []); assert.equal(summary([]), 'not available right now');
  codex.busy = true; reply = answer(99, 99); assert.equal((await quota.read(now + 1e6))[0].used, 85); codex.busy = false; // waits its turn
  const original = console.error; let said = 0; console.error = () => { said++; };
  try { reply = new Error('no'); assert.equal(await quota.read(now + 2e6), null); assert.equal(await quota.read(now + 3e6), null); assert.equal(said, 1); } finally { console.error = original; }
});

test('codex limits: reads them, and gives up cleanly', async () => {
  const home = mkdtempSync(join(tmpdir(), 'lim-')); const bin = join(home, 'fake'); const codex = new Codex({ home, bin });
  const fake = (body) => { writeFileSync(bin, `#!/bin/sh\nread a; echo '{"id":1,"result":{}}'; read b; read c\n${body}\n`); chmodSync(bin, 0o755); };
  fake(`echo '{"method":"noise"}'; echo 'junk'; echo '{"id":2,"result":{"rateLimits":{"primary":{"usedPercent":5}}}}'; sleep 5`);
  const reading = codex.limits(); assert.equal(codex.busy, true); assert.deepEqual(readLimits(await reading), [{ used: 5, minutes: 0, resetsAt: 0 }]); assert.equal(codex.busy, false);
  fake(`echo '{"id":2,"error":{"message":"not signed in"}}'`); await assert.rejects(codex.limits(), /not signed in/);
  fake('exit 1'); await assert.rejects(codex.limits(), /no answer/);
});

test('spoken votes: only when said to the bot', () => {
  for (const t of ['Good bot.', 'good bot', 'Haha, good bot!', 'Good bot, good bot.', 'Oh my god. Good bot. Push left.', 'Great bot', 'good meme bot', 'Good bought.', 'Good bot good bot', 'What a good bot!', 'Good bot, that was funny', "Good bot that's hilarious", 'That one is great, good bot', 'Good boy.', 'Good bod', 'Good bot lol']) assert.equal(spokenVote(t), 1, t);
  for (const t of ['Bad bot.', 'Boo, bad bot!', 'No, no, bad bot.', 'Terrible bot.', 'Bad bought.', 'Bad bot, that sucked']) assert.equal(spokenVote(t), -1, t);
  for (const t of ['That was a bad bot.', 'bad bot on the left', 'I killed a good bot', 'Good bot, bad bot.', 'good', 'Is that a bot?', 'not a good bot', 'good bottle', '', 'there is a bad bot, watch out', 'It was good, but I died', 'good but not great', 'good boy over there', "that's a bad bot", 'good boat on the left', 'bad bot over there']) assert.equal(spokenVote(t), 0, t);
  const memes = [{ id: 'a', at: 1000 }, { id: 'b', at: 60000 }, { id: 'c', at: 90000, removed: true }];
  assert.equal(aboutMeme(memes, 59000).id, 'a'); assert.equal(aboutMeme(memes, 95000).id, 'b'); assert.equal(aboutMeme(memes, 500), undefined); assert.equal(aboutMeme(memes, 60000 + 900000), undefined);
});

test('spoken votes: one per person, and they mix with reactions', async () => {
  const store = new Store(mkdtempSync(join(tmpdir(), 'say-'))); const history = new History(store); const votes = new Votes(history);
  const record = { guildId: 'g', server: 'S', voice: 'V', startedAt: Date.now(), memes: [], checks: [] };
  history.addMeme(record, { id: 'm', about: 'x', why: 'y', ext: 'png', data: PNG, title: 't', score: 7 }); const count = () => [record.memes[0].up, record.memes[0].down].join();
  assert.equal(votes.say('g', 'm', 'jason', 1), true); assert.equal(votes.say('g', 'm', 'jason', 1), false); assert.equal(count(), '1,0');
  votes.say('g', 'm', 'mike', 1); assert.equal(count(), '2,0'); votes.say('g', 'm', 'jason', -1); assert.equal(count(), '1,1');
  votes.react('g', 'm', 'jason', '👎', 1); assert.equal(count(), '1,1'); assert.equal(votes.say('g', 'm', 'jason', 1), false); votes.react('g', 'm', 'jason', '👎', -1); assert.equal(count(), '1,0');
  votes.react('g', 'm', 'shandy', '👍🏽', 1); votes.react('g', 'm', 'shandy', '🥰', 1); assert.equal(count(), '2,0'); votes.react('g', 'm', 'shandy', '👍🏽', -1); assert.equal(count(), '1,0');
  votes.say('other', 'm', 'x', 1); votes.people.delete('m x'); assert.equal(count(), '1,0');
  const edits = []; const got = []; const s = Object.assign(Object.create(Session.prototype), { guild: { id: 'g' }, record, notes: [], posts: new Map([['m', { line: '-# from x', edited: Promise.resolve(), post: { react: async (e) => got.push(e), edit: async (m) => { await new Promise((r) => setTimeout(r, edits.length ? 0 : 20)); edits.push(m.content); } } }]]), deps: { votes } });
  const at = record.memes[0].at; s.hearVote('robyn', 'Haha, bad bot!', at + 9000); s.hearVote('robyn', 'Bad bot.', at + 9500); s.hearVote('craig', 'that bad bot shot me', at + 9000); s.hearVote('craig', 'good bot', at - 1);
  assert.equal(count(), '1,1'); assert.deepEqual(got, []); assert.equal(s.notes.filter((n) => n.text.includes('counted as')).length, 1);
  s.hearVote('craig', 'Good bot!', at + 9000); await s.posts.get('m').edited; assert.equal(edits.at(-1), '-# from x · 🎙️ 2 good bot, 1 bad bot'); // mike from before, and craig
  assert.equal(votes.react('g', 'm', 'craig', '👍', 1), true); s.showSpoken('m'); await s.posts.get('m').edited; assert.equal(edits.at(-1), '-# from x · 🎙️ 1 good bot, 1 bad bot'); assert.equal(votes.react('g', 'm', 'craig', '👍', -1), false);
  assert.doesNotMatch(JSON.stringify(record), /robyn|jason/);
});

test('spoken commands: the startup message shows wording that works', () => {
  const said = [...notice({ voiceId: '1', channelId: '2', style: 'x', picky: 7, pace: { gapMs: 60000, checkMs: 60000 } }).matchAll(/"(.*?)"/g)].map((m) => m[1]);
  assert.deepEqual(said.map((t) => spokenCommand(t) || spokenVote(t)), ['now', 'status', 'stop', 1, -1]);
});

test('spoken votes: count even when unclear, and say why when they do not', async () => {
  const history = new History(new Store(mkdtempSync(join(tmpdir(), 'unsure-')))); const now = Date.now(); const ran = []; let heard;
  const record = { guildId: 'g', server: 'S', voice: 'V', startedAt: now, memes: [], checks: [] };
  const s = Object.assign(Object.create(Session.prototype), { guild: { id: 'g', members: { cache: new Map([['j', { displayName: 'J' }]]) } }, record, lines: [], notes: [], delays: [], people: new Map(), posts: new Map(), newWords: 0,
    speech: { clips: 0, seconds: 0, words: 0, workMs: 0, worstWaitMs: 0, scoreSum: 0, scored: 0, empty: 0, rejected: 0 }, deps: { votes: new Votes(history), store: { ignored: new Set() }, transcriber: { transcribe: async () => heard }, onCommand: (_, c) => ran.push(c) } });
  const say = (text, unsure, at = Date.now() + 1000) => { heard = { text, unsure }; return s.onClip({ userId: 'j', pcm: Buffer.alloc(3200), endedAt: at }); }; const last = () => s.notes.at(-1).text;
  await say('', 'Good bot.'); assert.match(last(), /no meme from the last 15 minutes/);
  history.addMeme(record, { id: 'm', about: 'x', why: 'y', ext: 'png', data: PNG, title: 't', score: 7 });
  await say('', 'Good bot.'); assert.equal(record.memes[0].up, 1); assert.match(last(), /counted as 👍/); assert.equal(s.lines.length, 0);
  await say('Good bot.', ''); assert.equal(record.memes[0].up, 1); assert.match(last(), /already voted/);
  await say('Push left.', 'Bad bot.'); assert.deepEqual([record.memes[0].up, record.memes[0].down], [0, 1]); assert.deepEqual(s.lines.map((l) => l.text).sort(), ['Good bot.', 'Push left.']);
  await say('', 'Memebot, now.'); assert.deepEqual(ran, ['now']); await say('', 'Thank you.'); assert.match(last(), /Too unclear to use: "Thank you\."/); assert.equal(s.lines.length, 2);
});

test('setup: saved as it is now, not as it was when the call began', () => {
  let device = 'not ready yet'; const saved = [];
  const s = Object.assign(Object.create(Session.prototype), { guild: { id: 'g' }, record: { setup: { 'speech runs on': device } }, listener: { stats: { packets: 1 } }, numbers: () => ({}), deps: { setup: (id) => ({ id, 'speech runs on': device }), history: { saveSession: (r) => saved.push(r.setup) } } });
  device = 'NVIDIA GPU'; s.save(); assert.deepEqual(saved, [{ id: 'g', 'speech runs on': 'NVIDIA GPU' }]);
});

test('spoken commands: only when said to the bot', () => {
  for (const t of ['Memebot, status.', 'Meme bot: status', 'memebot status', 'Hey, meme bot. Status.', 'Nice shot. Mean bot status report.', 'Meme-bot, status, please.', 'Okay memebot... status?']) assert.equal(spokenCommand(t), 'status', t);
  for (const t of ['Memebot, now.', 'Meme bot. Now!', 'Memebot now', 'Meme bot, meme now.', 'memes bot now please', 'Oh my god. Meme bot, now.']) assert.equal(spokenCommand(t), 'now', t);
  for (const t of ['Is the meme bot working now?', 'The memebot status is broken', 'now', 'status', 'Bot now', 'Memebot now has a status command', 'I have to go now.', 'That meme bot. Now push left.', 'good bot', 'Make the memebot stop', 'Memebot stopped working', 'Stop.', 'That meme bot. Stop shooting.', '']) assert.equal(spokenCommand(t), '', t);
  for (const t of ['Memebot, stop.', 'Meme bot. Stop!', 'Hey meme bot, stop listening please', 'Mean bot stop now']) assert.equal(spokenCommand(t), 'stop', t);
});

test('rejoin: only soon after a crash, and not over and over', () => {
  const now = 1e12; const min = 60000; const note = (ago, ...rejoins) => ({ seen: now - ago * min, rejoins: rejoins.map((r) => now - r * min) });
  assert.equal(decide(note(1), now), 'yes'); assert.equal(decide(note(11), now), 'too late');
  assert.equal(decide(note(1, 50, 30, 5), now), 'too many'); assert.equal(decide(note(1, 70, 30, 5), now), 'yes');
  assert.equal(lately(note(1, 70, 30, 5), now).length, 2);
  const dir = mkdtempSync(join(tmpdir(), 'store-')); new Store(dir).setListening('g', { voiceId: 'v' });
  const s = new Store(dir); assert.equal(s.listening.g.voiceId, 'v'); s.setListening('g', null); assert.deepEqual(new Store(dir).listening, {});
});

test('live page: local names only, sends updates, turns others away', async () => {
  for (const h of ['192.168.1.10:8095', 'myserver:8095', 'tower.local', '[fd00::1]:80', 'localhost']) assert.ok(localHost(h), h);
  for (const h of ['evil.com', 'memes.example.com', '192.168.1.10.nip.io', '', undefined]) assert.ok(!localHost(h), h);
  let state = { ready: true, sessions: [] };
  const history = new History(new Store(mkdtempSync(join(tmpdir(), 'web-')))); const rec = record('g', new Date(2026, 0, 5, 12).getTime()); history.addMeme(rec, meme('77')); history.saveSession(rec, NUMBERS());
  const web = new Web(() => state, history).listen(0); await new Promise((r) => web.server.once('listening', r));
  const { port } = web.server.address(); const base = `http://127.0.0.1:${port}`;
  const page = await fetch(base); assert.match(await page.text(), /memebot/); assert.equal(page.headers.get('access-control-allow-origin'), null);
  assert.equal((await fetch(`${base}/../.env`)).status, 404); assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  assert.equal((await (await fetch(`${base}/history`)).json())[0].day, '2026-01-05');
  assert.equal((await (await fetch(`${base}/history/2026-01-05`)).json())[0].memes[0].file, '77.png');
  const rep = await fetch(`${base}/report/2026-01-05`); const repText = await rep.text(); assert.match(rep.headers.get('content-disposition'), /memebot-2026-01-05\.json/);
  assert.match(repText, /Person 1/); assert.doesNotMatch(repText, /Dave|"Al"|u1|guildId|"server"/); // sessions saved before diagnostics existed still work
  const pic = await fetch(`${base}/meme/77.png`); assert.equal(pic.headers.get('content-type'), 'image/png'); assert.equal((await pic.arrayBuffer()).byteLength, PNG.length);
  for (const p of ['/history/2020-01-01', '/history/__proto__', '/meme/77.jpg', '/meme/..%2f..%2fignored.json', '/meme/1.png']) assert.equal((await fetch(base + p)).status, 404, p);
  const status = await new Promise((r) => http.get({ port, host: '127.0.0.1', path: '/events', headers: { host: 'evil.com' } }, (x) => { x.resume(); r(x.statusCode); }));
  assert.equal(status, 403);
  const reader = (await fetch(`${base}/events`)).body.getReader(); const read = async () => JSON.parse(Buffer.from((await reader.read()).value).toString().slice(6));
  assert.deepEqual(await read(), state);
  state = { ready: true, sessions: [{ lines: ['x'] }] }; web.push(); assert.deepEqual(await read(), state);
  await reader.cancel(); await new Promise((r) => setTimeout(r, 50)); assert.equal(web.viewers.size, 0);
  web.close();
});

const NUMBERS = () => ({ posted: 1, people: [{ userId: 'u1', name: 'Dave', clips: 2 }, { userId: 'u2', name: 'Al', clips: 1 }], delay: { average: 2000, worst: 3000 }, audio: { packets: 100, lostEarly: 1, lostLater: 0, unknownSpeaker: 0 }, dropped: 0, errors: 0 });
const record = (guildId, startedAt) => ({ guildId, server: 'S', voice: 'V', startedAt, memes: [] });
const meme = (id, o) => ({ id, about: `about ${id}`, why: ` The driver\ncrashed. `, title: 'T', source: 'https://a.com/', ext: 'png', data: PNG, ...o });

test('history: saved, voted on, and cleaned across restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hist-')); let h = new History(new Store(dir));
  assert.deepEqual(['👍', '👍🏽', '👎', '👎🏿', '😂', null].map(thumb), [1, 1, -1, -1, 0, 0]);
  assert.equal(tastePrompt(h.taste('g')), '');
  const late = record('g', new Date(2026, 11, 24, 23, 50).getTime()); const next = record('g', new Date(2026, 11, 26, 20).getTime()); const other = record('x', next.startedAt);
  h.addMeme(late, meme('1')); h.addMeme(late, meme('2')); h.saveSession(late, NUMBERS()); h.saveSession(late, NUMBERS());
  h.addMeme(next, meme('3')); h.saveSession(next, NUMBERS()); h.addMeme(other, meme('4')); h.saveSession(other, NUMBERS());
  h = new History(new Store(dir)); // nothing had votes yet; they must still count after a restart
  h.vote('g', '1', 1); h.vote('g', '1', 1); h.vote('g', '1', -1); h.vote('g', '4', 1); h.vote('g', '999', 1); h.removed('g', '2'); h.removed('g', '2');
  h.vote('g', '3', 1); h.vote('g', '3', 1, -1); h.vote('g', '3', 1, -1);
  h.forgetPerson('u1');
  h = new History(new Store(dir));
  assert.deepEqual(h.index(), [{ day: '2026-12-26', sessions: 2, memes: 2 }, { day: '2026-12-24', sessions: 1, memes: 2 }]); // still filed under the day it began
  const [s] = h.day('2026-12-24');
  assert.deepEqual(s.memes.map((m) => [m.id, m.up, m.down, m.removed]), [['1', 2, 1, undefined], ['2', 0, 1, true]]);
  assert.equal(s.memes[0].why, 'The driver crashed.');
  assert.deepEqual(s.results.slice(0, 3), [['Memes posted', '1'], ['Al', '1 clip understood'], ['Delay after someone stops talking', '2.0s average, 3.0s worst']]);
  assert.doesNotMatch(readFileSync(join(dir, 'history', '2026-12-24.json'), 'utf8'), /Dave|u1/); assert.doesNotMatch(JSON.stringify(h.day('2026-12-24')), /u2/);
  assert.deepEqual(h.taste('g'), { liked: [{ about: 'about 1', up: 2, down: 1 }], disliked: [{ about: 'about 2', up: 0, down: 1 }] });
  assert.deepEqual(h.picture('1.png'), PNG); for (const f of ['1.jpg', '9.png', '../ignored.json', '__proto__']) assert.equal(h.picture(f), null);
  assert.deepEqual(h.earlier('g', next.startedAt), ['about 3', 'about 2', 'about 1']); assert.deepEqual(h.earlier('g', Date.now() + 30 * 864e5), []);
  h.store.relearn('g'); assert.deepEqual(new History(new Store(dir)).taste('g'), { liked: [], disliked: [] }); assert.equal(h.index().length, 2);
});

test('history: a damaged day is set aside, and earlier votes still count', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hist-')); mkdirSync(join(dir, 'history'));
  writeFileSync(join(dir, 'history', '2026-01-01.json'), '[{"mem'); writeFileSync(join(dir, 'feedback.json'), '{"g":[{"id":"1","about":"old","up":1,"down":0}]}');
  const h = new History(new Store(dir));
  assert.deepEqual(h.index(), []); assert.ok(existsSync(join(dir, 'history', '2026-01-01.json.damaged'))); assert.equal(h.taste('g').liked[0].about, 'old');
  for (let i = 10; i < 30; i++) { const r = record('g', Date.now()); h.addMeme(r, meme(String(i))); h.saveSession(r, NUMBERS()); h.vote('g', String(i), 1); }
  assert.equal(h.taste('g').liked.length, 12); assert.equal(h.taste('g').liked[0].about, 'about 29');
});
