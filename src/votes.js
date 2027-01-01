// Votes on memes: reactions, and "good bot" or "bad bot" said out loud.
import { thumb } from './history.js';

export const RECENT_MS = 5 * 60000; // after this, it's probably about something else
const MOST = 500;

// Whole sentences only. In a game full of bots, "that was a bad bot" is about the game.
const EXTRA = /^(?:(?:ha(?:ha)*|lol|oh|ooh|aw+|yeah|yes|no|nah|okay|ok|wow|nice|boo+|hey|well|such a|what a|very|really)[\s,]+)+/;
const SAID = /^(good|great|bad|terrible) (?:meme ?)?(?:bot|bots|bought)$/; // "bought" is how Whisper sometimes hears it

/** 1 for "good bot", -1 for "bad bot", 0 for anything else, including both at once. */
export function spokenVote(text) {
  const found = new Set();
  for (const sentence of text.toLowerCase().split(/[.!?;…]+/)) {
    const parts = sentence.trim().replace(EXTRA, '').split(/\s*,\s*|\s+(?=(?:good|great|bad|terrible) )/).filter(Boolean);
    const votes = parts.map((p) => SAID.exec(p.trim())?.[1]);
    if (votes.length && votes.every(Boolean)) for (const v of votes) found.add(v === 'good' || v === 'great' ? 1 : -1);
  }
  return found.size === 1 ? [...found][0] : 0;
}

/** The meme someone was talking about: the last one up when they said it. */
export const aboutMeme = (memes, saidAt) => memes.findLast((m) => m.at < saidAt && saidAt - m.at < RECENT_MS && !m.removed);

/** Keeps one vote per person when they both say it and react. Who voted is never saved. */
export class Votes {
  constructor(history) {
    this.history = history;
    this.people = new Map(); // "meme user" -> { spoken: 1, -1 or 0, reacted: Set }
  }

  person(id, userId) {
    const key = `${id} ${userId}`;
    if (!this.people.has(key)) this.people.set(key, { spoken: 0, reacted: new Set() });
    if (this.people.size > MOST) this.people.delete(this.people.keys().next().value);
    return this.people.get(key);
  }

  /** Resolves to true if it changed anything. Saying the opposite later changes the vote. */
  say(guildId, id, userId, direction) {
    const person = this.person(id, userId);
    if (person.spoken === direction || person.reacted.size) return false; // a reaction is the clearer choice
    this.history.vote(guildId, id, person.spoken, -1);
    person.spoken = direction;
    this.history.vote(guildId, id, direction);
    return true;
  }

  react(guildId, id, userId, emoji, change) {
    const direction = thumb(emoji);
    if (!direction) return;
    const person = this.person(id, userId);
    if (change > 0) {
      this.history.vote(guildId, id, person.spoken, -1);
      person.spoken = 0;
      person.reacted.add(emoji);
    } else person.reacted.delete(emoji);
    this.history.vote(guildId, id, direction, change);
  }
}
