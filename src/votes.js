// Votes on memes: reactions, and "good bot" or "bad bot" said out loud.
import { thumb } from './history.js';

export const RECENT_MS = 15 * 60000; // after this, it's probably about something else
const MOST = 500;

// Said to the bot, not about one. In a game full of bots, "that was a bad bot" is about the game.
const EXTRA = /^(?:(?:ha(?:ha)*|lol|oh|ooh|aw+|yeah|yep|yes|no|nah|okay|ok|wow|nice|boo+|hey|well|such a|what a|very|really)[\s,]+)+/;
const WORTH = { good: 1, great: 1, bad: -1, terrible: -1 };
const SURE = /^(good|great|bad|terrible) (?:meme ?)?bots?(?: (?:that's|that was|lol|haha|i love|love it|i hate)\b.*)?$/;
// How Whisper may hear "bot" when that's all there is to go on. Only trusted when it's the whole sentence.
const MISHEARD = /^(good|great|bad|terrible) (?:meme ?)?(?:bots?|bott|bought|bod|bop|bob|bock|bud|but|butt|boat|pot|boy)$/;

const REPEATED = /\b((?:good|great|bad|terrible) bots?)(?: \1)+\b/g;

/** 1 for "good bot", -1 for "bad bot", 0 for anything else, including both at once. */
export function spokenVote(text) {
  const found = new Set();
  const look = (pattern, words) => {
    const word = pattern.exec(words.trim().replace(EXTRA, ''))?.[1];
    if (word) found.add(WORTH[word]);
  };
  for (const sentence of text.toLowerCase().replace(/’/g, "'").replace(REPEATED, '$1').split(/[.!?;…]+/)) {
    look(MISHEARD, sentence);
    for (const part of sentence.split(',')) look(SURE, part);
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

  /** How many people said each, for the line under the meme. */
  spoken(id) {
    const said = [...this.people].filter(([key]) => key.startsWith(`${id} `)).map(([, p]) => p.spoken);
    return { good: said.filter((v) => v > 0).length, bad: said.filter((v) => v < 0).length };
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

  /** Returns true if it replaced a spoken vote. */
  react(guildId, id, userId, emoji, change) {
    const direction = thumb(emoji);
    if (!direction) return false;
    const person = this.person(id, userId);
    const had = person.spoken;
    if (change > 0) {
      this.history.vote(guildId, id, person.spoken, -1);
      person.spoken = 0;
      person.reacted.add(emoji);
    } else person.reacted.delete(emoji);
    this.history.vote(guildId, id, direction, change);
    return had !== person.spoken;
  }
}
