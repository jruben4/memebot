import http from 'node:http';
import { REST } from 'discord.js';
import { keepOpen, lateBy, openAgent } from '../src/connection.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { VoiceReceiver } from '@discordjs/voice';
import { Listener, RATE } from '../src/listener.js';
import { wantsNvidia } from '../src/nvidia.js';
import { Transcriber } from '../src/transcriber.js';
import { activity, arrival, notice, recent, results, status } from '../src/report.js';
const OpusScript = createRequire(import.meta.url)('opusscript');

const KEY = randomBytes(32);

// The library's own receiver, with only the network connection faked.
function fakeConnection(dave) {
  const connection = { state: { status: 'ready', networking: { state: { code: 4, dave } } } };
  connection.receiver = new VoiceReceiver(connection);
  connection.receiver.connectionData = {
    encryptionMode: 'aead_aes256_gcm_rtpsize', nonceBuffer: Buffer.alloc(12), secretKey: KEY,
  };
  return connection;
}

const speaks = (connection, userId, ssrc) => connection.receiver.onWsPacket({ op: 5, d: { user_id: userId, ssrc } });

function speaker(connection, ssrc, hz) {
  // Encode everything up front: opusscript breaks when several are in use at once.
  const opus = new OpusScript(48000, 2, OpusScript.Application.VOIP);
  let n = 0;
  const packets = Array.from({ length: 160 }, () => {
    const pcm = Buffer.alloc(960 * 4);
    for (let i = 0; i < 960; i++) {
      const v = Math.round(9000 * Math.sin(2 * Math.PI * hz * (n * 960 + i) / 48000));
      pcm.writeInt16LE(v, i * 4); pcm.writeInt16LE(v, i * 4 + 2);
    }
    const header = Buffer.alloc(12);
    header[0] = 0x80; header[1] = 0x78;
    header.writeUInt16BE(n, 2); header.writeUInt32BE(n * 960, 4); header.writeUInt32BE(ssrc, 8);
    const nonce = Buffer.alloc(12); nonce.writeUInt32BE(++n, 0);
    const c = createCipheriv('aes-256-gcm', KEY, nonce); c.setAAD(header);
    const body = Buffer.concat([c.update(Buffer.from(opus.encode(pcm, 960))), c.final()]);
    return Buffer.concat([header, body, c.getAuthTag(), nonce.subarray(0, 4)]);
  });
  opus.delete();
  return () => connection.receiver.onUdpMessage(packets.shift());
}

function pitch(pcm) { // zero crossings, skipping the codec's warm-up
  let crossings = 0; const from = RATE / 10; const total = pcm.length / 2;
  for (let i = from + 1; i < total; i++) if ((pcm.readInt16LE(i * 2) >= 0) !== (pcm.readInt16LE(i * 2 - 2) >= 0)) crossings++;
  return crossings / 2 / ((total - from) / RATE);
}

test('eight people talking over each other become eight clean clips', async () => {
  const connection = fakeConnection(); const clips = [];
  const l = new Listener(connection, { onClip: (c) => clips.push(c), isIgnored: () => false, pauseMs: 200 });
  const pitches = Object.fromEntries([...'abcdefgh'].map((id, i) => [id, 300 + i * 100]));
  const talk = Object.entries(pitches).map(([id, hz], i) => {
    speaks(connection, id, i + 1);
    return speaker(connection, i + 1, hz);
  });
  for (let i = 0; i < 50; i++) { talk.forEach((say) => say()); await sleep(5); }
  await sleep(400);
  assert.deepEqual(clips.map((c) => c.userId).sort(), Object.keys(pitches));
  for (const { userId, pcm } of clips) {
    assert.ok(Math.abs(pcm.length / 2 / RATE - 1) < 0.05, `length ${pcm.length}`);
    assert.ok(Math.abs(pitch(pcm) - pitches[userId]) < 15, `${userId} pitch ${pitch(pcm)}`);
  }
  // The first speaker can be heard again after a pause.
  for (let i = 0; i < 30; i++) talk[0]();
  await sleep(400);
  assert.equal(clips.length, 9);
  l.stop();
});

test('drops still-encrypted audio until the handshake finishes', async () => {
  const session = { ready: false };
  const connection = fakeConnection({ protocolVersion: 1, session, decrypt: (p) => p }); const clips = [];
  const l = new Listener(connection, { onClip: (c) => clips.push(c), isIgnored: () => false, pauseMs: 100 });
  speaks(connection, 'a', 1); const a = speaker(connection, 1, 300);
  for (let i = 0; i < 50; i++) a();
  await sleep(200);
  assert.equal(clips.length, 0); assert.equal(l.stats.lostEarly, 50);
  session.ready = true;
  for (let i = 0; i < 50; i++) a();
  await sleep(200);
  assert.equal(clips.length, 1);
  l.stop();
});

test('hears someone again after decryption failures close their stream', async () => {
  let broken = true;
  const connection = fakeConnection({ protocolVersion: 1, session: { ready: true }, decrypt: (p) => { if (broken) throw new Error('nope'); return p; } });
  const clips = [];
  const l = new Listener(connection, { onClip: (c) => clips.push(c), isIgnored: () => false, pauseMs: 100 });
  speaks(connection, 'a', 1); const a = speaker(connection, 1, 300);
  a(); await sleep(200); broken = false;
  for (let i = 0; i < 50; i++) a();
  await sleep(200);
  assert.equal(clips.length, 1);
  l.stop();
});

test('ignores opted-out people, unknown speakers, and everything after stop', async () => {
  const connection = fakeConnection(); const clips = []; const ignored = new Set(['a']);
  const l = new Listener(connection, { onClip: (c) => clips.push(c), isIgnored: (id) => ignored.has(id), pauseMs: 100 });
  speaks(connection, 'a', 1); speaks(connection, 'b', 2);
  const [a, b, stranger] = [1, 2, 3].map((s) => speaker(connection, s, 300));
  for (let i = 0; i < 50; i++) { a(); b(); stranger(); }
  l.forget('b'); // opting out mid-sentence throws the sentence away
  await sleep(200);
  assert.equal(clips.length, 0); assert.equal(l.stats.unknownSpeaker, 50);
  l.stop(); ignored.clear();
  for (let i = 0; i < 50; i++) a();
  await sleep(200);
  assert.equal(clips.length, 0);
});

test('splits a long monologue', async () => {
  const connection = fakeConnection(); const clips = [];
  const l = new Listener(connection, { onClip: (c) => clips.push(c), isIgnored: () => false, pauseMs: 100, maxSeconds: 1 });
  speaks(connection, 'a', 1); const a = speaker(connection, 1, 300);
  for (let i = 0; i < 125; i++) a();
  await sleep(200);
  assert.equal(clips.length, 3);
  l.stop();
});

test('transcriber: order, filtering, falling behind, errors', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stub-')); mkdirSync(join(dir, 'faster_whisper'));
  writeFileSync(join(dir, 'faster_whisper', '__init__.py'), `
from types import SimpleNamespace as S
class WhisperModel:
    def __init__(self, *a, **k): pass
    def transcribe(self, audio, **k):
        if len(audio) == 7: raise ValueError("bad")
        return iter([S(text=f" {len(audio)}", no_speech_prob=0.1, avg_logprob=-0.2), S(text="Thanks for watching!", no_speech_prob=0.9, avg_logprob=-0.2)]), None
`);
  const t = new Transcriber({ python: process.env.TEST_PYTHON || 'python3', maxWaiting: 3, env: { PYTHONPATH: dir } });
  const r = await Promise.all([10, 20, 30, 7, 50].map((n) => t.transcribe(Buffer.alloc(n * 2), 'x')));
  assert.deepEqual(r.map((x) => x.dropped ? 'dropped' : x.error ?? x.text), ['dropped', 'dropped', '30', 'ValueError', '50']);
  const { score, rejected, unsure, waitMs, workMs } = r[2]; assert.equal(unsure, 'Thanks for watching!'); assert.deepEqual([score, rejected], [-0.2, 1]); assert.ok(waitMs >= 0 && workMs >= 0);
  t.close();
});

test('notices say where text goes, old speech expires, results add up', () => {
  const now = Date.now();
  assert.match(notice({ voiceId: '1', style: 'Draw new pictures', picky: 6, pace: { gapMs: 180000, checkMs: 90000 } }), /OpenAI.*watched live/); assert.match(arrival({ voiceId: '1', userId: '2' }), /OpenAI/);
  assert.equal(recent([{ at: now - 121000 }, { at: now }], now).length, 1);
  const rows = Object.fromEntries(results({ audio: { packets: 200, lostEarly: 2, lostLater: 3, unknownSpeaker: 0 }, people: [{ name: 'A', clips: 1 }, { name: 'B', clips: 2 }], delay: { average: 2000, worst: 3000 }, dropped: 0, errors: 0, posted: 1 }));
  assert.deepEqual(rows, { 'Memes posted': '1', A: '1 clip understood', B: '2 clips understood', 'Delay after someone stops talking': '2.0s average, 3.0s worst', 'Audio lost in the first 10 seconds': '2 of 200 packets (1.0%)', 'Audio lost after that': '3 of 200 packets (1.5%)' });
  const l = new Listener(fakeConnection(), { onClip() {}, isIgnored: () => false }); l.firstPacket = now;
  l.lost('could not decode', now + 9000); l.lost('could not decode', now + 11000); l.stop();
  assert.equal(l.stats.lostEarly, 1); assert.equal(l.stats.lostLater, 1);
});

test('nvidia: off unless asked for', () => {
  for (const v of ['', ' ', 'cpu', 'none', 'all', 'nvida']) assert.equal(wantsNvidia(v), false, v);
  for (const v of ['nvidia', ' NVIDIA ', 'cuda']) assert.equal(wantsNvidia(v), true, v);
});

test('nvidia: uses the card when it works, and falls back to the CPU whenever it does not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gpu-')); mkdirSync(join(dir, 'faster_whisper'));
  writeFileSync(join(dir, 'faster_whisper', '__init__.py'), `
import os
from types import SimpleNamespace as S
class WhisperModel:
    def __init__(self, name, device, compute_type, **k):
        self.d = device
        if device == "cuda" and os.environ["CARD"] == "missing": raise RuntimeError("CUDA driver not found")
    def transcribe(self, audio, **k):
        if self.d == "cuda" and os.environ["CARD"] == "crash": os.abort()
        return iter([S(text=f"{self.d} {k.get('beam_size')} {os.environ.get('LD_LIBRARY_PATH', '')}", no_speech_prob=0.1, avg_logprob=-0.2)]), None
`);
  const awake = setInterval(() => {}, 1000); // the bot's Discord connection does this in real life
  const go = async (card, getLibrary = async () => '/libs') => {
    const t = new Transcriber({ python: process.env.TEST_PYTHON || 'python3', env: { PYTHONPATH: dir, CARD: card }, gpu: true, getLibrary, retryMs: 50 });
    const { text } = await t.transcribe(Buffer.alloc(100), 'x'); t.close(); return [t.device, text];
  };
  const [device, text] = await go('ok'); assert.equal(device, 'NVIDIA GPU'); assert.match(text, /^cuda 5 \/libs/);
  for (const [card, lib] of [['missing'], ['crash'], ['ok', async () => { throw new Error('no internet'); }]]) {
    const [d, words] = await go(card, lib); assert.equal(d, 'CPU', card); assert.match(words, /^cpu 1/);
  }
  clearInterval(awake);
});

test('running out of memory stops speech-to-text, not the bot, and says so', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oom-')); mkdirSync(join(dir, 'faster_whisper'));
  writeFileSync(join(dir, 'faster_whisper', '__init__.py'), `
import os, signal
from types import SimpleNamespace as S
class WhisperModel:
    def __init__(self, *a, **k): pass
    def transcribe(self, audio, **k):
        if len(audio) == 7: os.kill(os.getpid(), signal.SIGKILL)
        return iter([S(text=open("/proc/self/oom_score_adj").read(), no_speech_prob=0.1, avg_logprob=-0.2)]), None
`);
  const said = []; const original = console.error; console.error = (m) => said.push(m);
  const awake = setInterval(() => {}, 1000);
  const t = new Transcriber({ python: process.env.TEST_PYTHON || 'python3', env: { PYTHONPATH: dir }, gpu: false, retryMs: 50 });
  try {
    const [first, second] = await Promise.all([t.transcribe(Buffer.alloc(14), 'x'), t.transcribe(Buffer.alloc(100), 'x')]);
    assert.equal(first.error, 'Whisper stopped'); assert.equal(second.text, '1000');
    assert.match(said[0], /ran out of memory/);
  } finally { console.error = original; clearInterval(awake); t.close(); }
});

test('status: settings alone when idle, session numbers during a call', () => {
  const base = { style: 'Draw new pictures', picky: 7, pace: { gapMs: 180000, checkMs: 90000 }, auto: true, channelId: '5', version: '1', speech: 'ready on the CPU', signedIn: true, call: null };
  const idle = status(base); assert.match(idle, /Draw new pictures[^]*7\/10[^]*every 3 minutes, looking for one every 90 seconds[^]*on for you[^]*<#5>[^]*not in a call/); assert.doesNotMatch(idle, /This session/);
  assert.match(status({ ...base, channelId: undefined, signedIn: false }), /where `\/memes start` is used[^]*not signed in/);
  const call = { voiceId: '9', startedAt: 5000, waiting: { until: 90000, reason: 'gap' }, results: [['Memes posted', '2']], game: 'PUBG', votes: { up: 3, down: 1 }, checks: 4 };
  const busy = status({ ...base, call });
  assert.match(busy, /listening in <#9>, started <t:5:R>[^]*pausing after the last meme, next check <t:90:R>[^]*PUBG[^]*Memes posted: 2\nVotes: 👍 3 {2}👎 1\nChecks for a meme: 4/);
  assert.match(status({ ...base, call: { ...call, waiting: 'Looking now', game: '' } }), /Right now:\*\* Looking now/);
  assert.ok(status({ ...base, call: { ...call, results: Array(200).fill(['Someone', '12 clips understood']) } }).length < 2000);
});

test('connection: stays open between commands, so only the first one is slow', async () => {
  let opened = 0; const server = http.createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.setHeader('connection', 'keep-alive'); /* without a time limit hint, which would hide the problem */ s.end('{"url":"x"}'); }).on('connection', () => { opened++; });
  server.keepAliveTimeout = 60000; await new Promise((r) => server.listen(0, r));
  const rest = new REST({ agent: openAgent(), api: `http://127.0.0.1:${server.address().port}`, version: '10' }); const ping = () => rest.get('/gateway', { auth: false });
  const stop = keepOpen(ping, 5500); await new Promise((r) => setTimeout(r, 6500)); // longer than the usual 4 or 5 seconds
  await ping(); stop(); assert.equal(opened, 2);
  server.closeAllConnections(); server.close();
  assert.match(lateBy(1000, 4400), /took 3\.4s/);
});

test('notice: ends with the current settings', () => {
  const text = notice({ voiceId: '1'.repeat(19), channelId: '77', style: 'Draw new pictures', picky: 6, pace: { gapMs: 300000, checkMs: 90000 } });
  assert.match(text, /\*\*Style:\*\* Draw new pictures\n\*\*Frequency:\*\* at most one meme every 5 minutes, looking for one every 90 seconds\n\*\*Picky:\*\* memes need 6\/10\n\*\*Memes go to:\*\* <#77>$/);
  for (const said of ['Memebot, now', 'Memebot, status', 'Memebot, stop', 'Good bot', 'bad bot']) assert.match(text, new RegExp(`^- .*"${said}"`, 'm'));
  assert.ok(text.length < 1400, `${text.length}`); // Discord's limit is 2000, and mentions need room
});

test('activity: says what it is doing, in steps, and keeps details to one server', () => {
  const text = (doing, servers = 1) => activity(doing ? [doing] : [], servers, 1000).text; const next = (s) => text({ until: 1000 + s * 1000 });
  assert.deepEqual(activity([], 1), { status: 'idle', text: '💤 Not listening' }); assert.equal(activity([{ until: 1 }], 1).status, 'online');
  assert.deepEqual([-5, 3, 15, 16, 45, 61, 91, 121, 600].map((s) => next(s).split(' in ')[1]), ['15s', '15s', '15s', '30s', '60s', '90s', '2 min', '3 min', '10 min']);
  assert.equal(text('Waiting for more talk: 3 of 25 words.'), '🎧 Listening · need more talk');
  assert.deepEqual(['idea', 'search', 'download', 'pick'].map((stage) => text({ stage, style: 'find' })), ['🤔 Thinking of a joke', '🔎 Searching for memes', '🔎 Searching for memes', '👀 Picking the funniest']);
  assert.deepEqual([text({ stage: 'draw', style: 'caption' }), text({ stage: 'download', style: 'caption' }), text({ stage: 'draw', style: 'draw' })], ['✍️ Captioning a meme', '✍️ Captioning a meme', '🎨 Drawing a meme']);
  assert.equal(text({ stage: 'draw', style: 'draw' }, 2), '🎧 Listening in 1 server');
  for (let s = 0, last, changes = 0; s <= 180; s++) { const t = next(180 - s); if (t !== last) changes++; last = t; if (s === 180) assert.ok(changes <= 7, `${changes}`); }
});
