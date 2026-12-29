// The permanent record: sessions, posted memes, why they were picked, and votes.
// One JSON file per day plus the pictures. Transcripts never come here.
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkRows, OUTCOMES, sessionRows } from './diagnostics.js';
import { results } from './report.js';

const SHOW = 12;
const tidy = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const localDay = (at) => {
  const d = new Date(at);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};

/** 1 for a thumbs up in any skin tone, -1 for a thumbs down, 0 for anything else. */
export function thumb(emoji = '') {
  if (emoji?.startsWith('👍')) return 1;
  return emoji?.startsWith('👎') ? -1 : 0;
}

export class History {
  constructor(store) {
    this.store = store;
    this.dir = join(store.dir, 'history');
    this.pictures = join(this.dir, 'memes');
    mkdirSync(this.pictures, { recursive: true });
    this.version = 1; // changes when the page should reload something
    this.days = new Map(); // "2026-12-24" -> [session], oldest first
    this.memes = new Map(); // Discord message id -> { day, session, meme }
    for (const file of readdirSync(this.dir).filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f)).sort()) {
      const day = file.slice(0, 10);
      try {
        const sessions = JSON.parse(readFileSync(join(this.dir, file), 'utf8'));
        this.days.set(day, sessions);
        for (const session of sessions) for (const meme of session.memes) this.memes.set(meme.id, { day, session, meme });
      } catch (e) { // set it aside rather than overwrite it
        console.error(`History for ${day} is damaged and was renamed: ${e.message}`);
        renameSync(join(this.dir, file), join(this.dir, `${file}.damaged`));
      }
    }
    // Votes from the version before this one still count towards taste.
    this.older = store.read('feedback.json', {});
  }

  save(day) {
    this.version++;
    try {
      const file = join(this.dir, `${day}.json`);
      writeFileSync(`${file}.new`, JSON.stringify(this.days.get(day)));
      renameSync(`${file}.new`, file);
    } catch (e) { // a full disk shouldn't stop the memes
      console.error(`Could not save history: ${e.message}`);
    }
  }

  /** Call as often as you like; the session is added the first time. A session stays under the day it began. */
  saveSession(record, numbers) {
    const day = localDay(record.startedAt);
    if (!this.days.has(day)) this.days.set(day, []);
    const sessions = this.days.get(day);
    if (!sessions.includes(record)) sessions.push(record);
    Object.assign(record, { numbers, lastSeen: Date.now() });
    this.save(day);
  }

  addMeme(record, { id, about, why, score, source, title, ext, data, kind, template }) {
    const meme = {
      id, at: Date.now(), about: tidy(about, 120), why: tidy(why, 250), score, title: tidy(title, 150), source, file: `${id}.${ext}`, up: 0, down: 0, kind, template,
    };
    try {
      writeFileSync(join(this.pictures, meme.file), data);
    } catch (e) {
      console.error(`Could not save a meme picture: ${e.message}`);
    }
    record.memes.push(meme);
    this.memes.set(id, { day: localDay(record.startedAt), session: record, meme });
  }

  /** change is 1 when a vote is added and -1 when it is taken back. */
  vote(guildId, id, direction, change = 1) {
    const found = this.memes.get(id);
    if (!direction || found?.session.guildId !== guildId) return;
    const side = direction > 0 ? 'up' : 'down';
    found.meme[side] = Math.max(0, found.meme[side] + change);
    this.save(found.day);
  }

  /** Someone took it off Discord. It stays in the history, marked, and counts as a thumbs down. */
  removed(guildId, id) {
    const found = this.memes.get(id);
    if (found?.session.guildId !== guildId || found.meme.removed) return;
    found.meme.removed = true;
    this.vote(guildId, id, -1);
  }

  /** Someone opted out: take their name and counts out of every saved session. */
  forgetPerson(userId) {
    for (const [day, sessions] of this.days) {
      let changed = false;
      for (const { numbers } of sessions) {
        const kept = numbers.people.filter((p) => p.userId !== userId);
        changed ||= kept.length !== numbers.people.length;
        numbers.people = kept;
      }
      if (changed) this.save(day);
    }
  }

  /** What the AI gets to see. Newest first; ties say nothing about taste. */
  taste(guildId) {
    const since = this.store.relearned[guildId] ?? 0;
    const memes = [...this.memes.values()].filter(({ session, meme }) => session.guildId === guildId && meme.at > since).map(({ meme }) => meme);
    const list = [...(since ? [] : this.older[guildId] ?? []), ...memes].reverse().filter((m) => m.about);
    const pick = (test) => list.filter(test).slice(0, SHOW).map(({ about, up, down }) => ({ about, up, down }));
    return { liked: pick((m) => m.up > m.down), disliked: pick((m) => m.down > m.up) };
  }

  /** What was posted in the last week, newest first, so it isn't repeated. */
  earlier(guildId, now = Date.now()) {
    return [...this.memes.values()].filter(({ session, meme }) => session.guildId === guildId && now - meme.at < 7 * 864e5 && meme.about)
      .map(({ meme }) => meme.about).reverse().slice(0, 25);
  }

  /** Templates used lately, so the bot doesn't lean on a favorite. */
  templates(guildId, most = 8) {
    return [...this.memes.values()].filter(({ session, meme }) => session.guildId === guildId && meme.template)
      .map(({ meme }) => meme.template).slice(-most);
  }

  /** For the live page: newest day first. */
  index() {
    return [...this.days].sort(([a], [b]) => (a < b ? 1 : -1))
      .map(([day, sessions]) => ({ day, sessions: sessions.length, memes: sessions.reduce((n, s) => n + s.memes.length, 0) }));
  }

  day(day) {
    return this.days.get(day)?.map((session) => {
      const { server, voice, startedAt, lastSeen, numbers, checks = [] } = session;
      const details = new Map(checks.map((c) => [c.memeId, checkRows(c)]));
      return {
        server, voice, startedAt, lastSeen,
        results: results(numbers),
        diagnostics: sessionRows(session),
        checks: checks.map((c) => ({ at: c.at, outcome: OUTCOMES[c.outcome] ?? c.outcome, rows: checkRows(c) })),
        memes: session.memes.map((m) => ({ ...m, details: details.get(m.id) })),
      };
    }).reverse();
  }

  /** Everything saved for a day as one file to share, with people's names and IDs taken out. */
  report(day) {
    return this.days.get(day)?.map(({ guildId, server, ...session }) => ({
      ...session,
      numbers: { ...session.numbers, people: session.numbers.people.map((p, i) => ({ name: `Person ${i + 1}`, clips: p.clips })) },
    }));
  }

  picture(file) {
    const { meme } = this.memes.get(file.split('.')[0]) ?? {};
    return meme?.file === file ? readFileSync(join(this.pictures, file)) : null;
  }
}
