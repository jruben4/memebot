// Small settings files. Transcripts are never saved.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_PICKY = 7;
export const DEFAULT_STYLE = 'find'; // or 'caption' or 'draw'

export class Store {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    // A damaged file throws here on purpose: a lost opt-out list must not
    // quietly opt everyone back in.
    this.ignored = new Set(this.read('ignored.json', []));
    this.channels = this.read('channels.json', {});
    this.posted = new Set(this.read('posted.json', []));
    this.picky = this.read('picky.json', {}); // guildId -> lowest funny score worth posting
    this.warned = this.read('warned.json', []); // ChatGPT limits people have been told are past half
    this.auto = this.read('auto.json', {}); // guildId -> { userId: the channel they turned it on in }
    this.minutes = this.read('minutes.json', {}); // guildId -> shortest time between memes
    this.style = this.read('style.json', {}); // guildId -> how it comes up with memes
    this.listening = this.read('listening.json', {}); // guildId -> the call it's in, to go back after a crash
    this.relearned = this.read('relearned.json', {}); // guildId -> ignore votes on memes before this time
  }

  read(name, fallback) {
    try {
      return JSON.parse(readFileSync(join(this.dir, name), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw e;
    }
  }

  write(name, value) {
    const file = join(this.dir, name);
    writeFileSync(`${file}.new`, JSON.stringify(value));
    renameSync(`${file}.new`, file);
  }

  setIgnored(id, on) {
    if (on) this.ignored.add(id); else this.ignored.delete(id);
    this.write('ignored.json', [...this.ignored]);
  }

  setChannel(guildId, channelId) {
    this.channels[guildId] = channelId;
    this.write('channels.json', this.channels);
  }

  setPicky(guildId, score) {
    this.picky[guildId] = score;
    this.write('picky.json', this.picky);
  }

  setWarned(limits) {
    this.warned = limits;
    this.write('warned.json', this.warned);
  }

  /** channelId is null to turn it off. */
  setAuto(guildId, userId, channelId) {
    const people = { ...this.auto[guildId] };
    if (channelId) people[userId] = channelId; else delete people[userId];
    this.auto[guildId] = people;
    this.write('auto.json', this.auto);
  }

  setMinutes(guildId, minutes) {
    this.minutes[guildId] = minutes;
    this.write('minutes.json', this.minutes);
  }

  /** How long to wait after a meme, and between checks. A server's own choice beats the container's settings. */
  pace(guildId, { checkMs, gapMs }) {
    const chosen = this.minutes[guildId] * 60000;
    return chosen ? { gapMs: chosen, checkMs: Math.min(checkMs, chosen) } : { gapMs, checkMs };
  }

  setStyle(guildId, style) {
    this.style[guildId] = style;
    this.write('style.json', this.style);
  }

  /** note is null once it leaves the call. A full disk shouldn't stop a session, so this never throws. */
  setListening(guildId, note) {
    if (note) this.listening[guildId] = note; else delete this.listening[guildId];
    try {
      this.write('listening.json', this.listening);
    } catch (e) {
      console.error(`Could not save which call I'm in: ${e.message}`);
    }
  }

  relearn(guildId) {
    this.relearned[guildId] = Date.now();
    this.write('relearned.json', this.relearned);
  }

  addPosted(image) {
    this.posted = new Set([...this.posted, image].slice(-500));
    this.write('posted.json', [...this.posted]);
  }
}
