// Turns one voice connection into separate clips of speech, one speaker per clip.
import { OpusDecoder } from 'opus-decoder';

export const RATE = 16000; // what Whisper expects; Opus can decode straight to it
const SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);
const EARLY_MS = 10000;
const seconds = (bytes) => bytes / 2 / RATE;

export class Listener {
  constructor(connection, { onClip, isIgnored, pauseMs = 800, maxSeconds = 15, minSeconds = 0.25 }) {
    Object.assign(this, { connection, onClip, isIgnored, pauseMs, maxSeconds, minSeconds });
    this.people = new Map(); // userId -> { stream, decoder, chunks, bytes, last, timer }
    this.stats = {
      packets: 0, unknownSpeaker: 0, lostEarly: 0, lostLater: 0, lastLostAt: 0, resets: 0,
      causes: { 'encryption not ready': 0, 'could not decrypt': 0, 'could not decode': 0 },
    };
    this.firstPacket = 0;
    this.stopped = false;
    const { receiver } = connection;

    // The library passes audio through still encrypted while the encryption
    // handshake is unfinished. Whisper "hears" invented sentences in that noise,
    // so drop those packets here. This relies on library internals, which is why
    // package.json pins the exact version.
    const original = receiver.onUdpMessage;
    receiver.onUdpMessage = (msg) => {
      if (this.stopped) return;
      if (msg.length > 12 && (msg[1] & 0x7f) === 120) {
        this.stats.packets++;
        this.firstPacket ||= Date.now();
        const dave = connection.state.networking?.state?.dave;
        if (dave && dave.protocolVersion > 0 && !dave.session?.ready) {
          this.lost('encryption not ready');
          return;
        }
        if (!receiver.ssrcMap.get(msg.readUInt32BE(8))) this.stats.unknownSpeaker++;
      }
      original(msg);
    };

    this.onStart = (userId) => this.follow(userId);
    receiver.speaking.on('start', this.onStart);
  }

  /** Audio we couldn't use, split by whether the call had just started. */
  lost(cause, now = Date.now()) {
    this.stats.causes[cause]++;
    this.stats.lastLostAt = now;
    if (now - this.firstPacket < EARLY_MS) this.stats.lostEarly++; else this.stats.lostLater++;
  }

  follow(userId) {
    if (this.stopped || this.people.has(userId) || this.isIgnored(userId)) return;
    const stream = this.connection.receiver.subscribe(userId);
    const person = {
      // One decoder each, with its own memory. (opusscript shares memory between
      // decoders and silences earlier speakers when that memory grows.)
      stream, decoder: new OpusDecoder({ sampleRate: RATE, channels: 1, streamCount: 1, coupledStreamCount: 0, channelMappingTable: [0] }),
      chunks: [], bytes: 0, last: 0, timer: null,
    };
    this.people.set(userId, person);
    // Repeated decryption failures close the stream. Forget the person here so
    // the next time they speak we subscribe afresh.
    stream.on('error', (e) => {
      this.stats.resets++;
      console.warn(`Audio stream reset: ${e.message}`);
    });
    stream.once('close', () => this.forget(userId, person, true));
    // Packets wait in the stream for the moment it takes the decoder to load.
    person.decoder.ready.then(() => {
      if (this.people.get(userId) === person) stream.on('data', (packet) => this.hear(userId, person, packet));
      else person.decoder.free();
    });
  }

  hear(userId, person, packet) {
    if (this.people.get(userId) !== person || packet.equals(SILENCE)) return;
    const { channelData: [samples], samplesDecoded, errors } = person.decoder.decodeFrame(packet);
    if (errors.length || !samplesDecoded) {
      this.lost('could not decode');
      return;
    }
    const pcm = Buffer.alloc(samplesDecoded * 2);
    for (let i = 0; i < samplesDecoded; i++) {
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), i * 2);
    }
    const now = Date.now();
    // Discord sends nothing during a pause, so put short pauses back.
    const gap = person.bytes ? now - person.last : 0;
    if (gap > 100) this.append(person, Buffer.alloc(Math.min(gap, this.pauseMs) * (RATE / 1000) * 2));
    this.append(person, pcm);
    person.last = now;
    clearTimeout(person.timer);
    if (seconds(person.bytes) >= this.maxSeconds) this.finish(userId, person);
    else person.timer = setTimeout(() => this.finish(userId, person), this.pauseMs);
  }

  append(person, chunk) {
    person.chunks.push(chunk);
    person.bytes += chunk.length;
  }

  finish(userId, person) {
    clearTimeout(person.timer);
    const pcm = Buffer.concat(person.chunks);
    person.chunks = [];
    person.bytes = 0;
    if (seconds(pcm.length) >= this.minSeconds) this.onClip({ userId, pcm, endedAt: person.last });
  }

  forget(userId, person = this.people.get(userId), keepSpeech = false) {
    if (!person || this.people.get(userId) !== person) return;
    if (keepSpeech && !this.stopped) this.finish(userId, person);
    clearTimeout(person.timer);
    this.people.delete(userId);
    person.stream.destroy();
    // Free it only once loaded; if it's still loading, the handler above does it.
    if (person.stream.listenerCount('data')) person.decoder.free();
  }

  stop() {
    this.stopped = true;
    this.connection.receiver.speaking.off('start', this.onStart);
    for (const id of [...this.people.keys()]) this.forget(id);
  }
}
