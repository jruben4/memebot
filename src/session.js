// One listening session in one server.
import { join } from 'node:path';
import { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle } from 'discord.js';
import { entersState, joinVoiceChannel, VoiceConnectionStatus as V } from '@discordjs/voice';
import { MAKERS } from './create.js';
import { STYLES } from './diagnostics.js';
import { gameIn } from './game.js';
import { Listener, RATE } from './listener.js';
import { spokenCommand } from './spoken.js';
import { aboutMeme, spokenVote } from './votes.js';
import { credit, recent, results, spokenLine } from './report.js';
import { DEFAULT_PICKY, DEFAULT_STYLE } from './store.js';

export const REMOVE_ID = 'memes:remove';
const removeButton = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(REMOVE_ID).setLabel('Remove').setStyle(ButtonStyle.Secondary),
);
const logError = (what) => (e) => console.error(`${what}: ${e.message}`);
const LATE_MS = 60000; // a spoken command this old would only confuse people, except stop
const RETRY_MS = 10 * 60 * 1000;

export class Session {
  /** deps: { transcriber, codex, store, history, setup, isBot, pace: { checkMs, gapMs, minWords }, onEnd } */
  constructor({ voice, message, deps, auto = false, allowed = [] }) {
    Object.assign(this, { voice, guild: voice.guild, message, deps, auto, allowed });
    this.lines = [];
    this.notes = []; // what the bot is doing, for the live page
    this.people = new Map(); // userId -> { name, clips }
    this.posts = new Map(); // memeId -> its Discord message
    this.delays = [];
    this.dropped = 0;
    this.errors = 0;
    this.posted = 0;
    this.newWords = 0;
    this.nextCheck = Date.now() + this.pace().checkMs;
    this.lastMeme = 0;
    this.ended = new AbortController();
    this.record = {
      guildId: voice.guild.id, server: voice.guild.name, voice: voice.name, startedAt: Date.now(), memes: [],
      setup: deps.setup(voice.guild.id), checks: [],
    };
    this.speech = {
      clips: 0, seconds: 0, words: 0, workMs: 0, worstWaitMs: 0, scoreSum: 0, scored: 0, empty: 0, rejected: 0, reconnects: 0,
    };

    this.connection = joinVoiceChannel({
      channelId: voice.id, guildId: voice.guild.id, adapterCreator: voice.guild.voiceAdapterCreator,
      selfDeaf: false, selfMute: true, debug: true,
    });
    this.connection.on('error', logError('Voice connection'));
    this.connection.on('debug', (m) => { if (m.includes('Failed to decrypt a packet')) this.listener.lost('could not decrypt'); });
    this.connection.on(V.Disconnected, async () => {
      try { // brief drops recover by themselves
        await Promise.any([V.Signalling, V.Connecting].map((s) => entersState(this.connection, s, 5000)));
        await entersState(this.connection, V.Ready, 20000);
        this.speech.reconnects++;
      } catch { this.stop('I got disconnected.'); }
    });
    this.listener = new Listener(this.connection, {
      isIgnored: (id) => deps.store.ignored.has(id) || deps.isBot(id),
      onClip: (clip) => this.onClip(clip),
    });
    this.timer = setInterval(() => this.tick(), 3000);
  }

  connected() {
    return entersState(this.connection, V.Ready, AbortSignal.any([this.ended.signal, AbortSignal.timeout(30000)]));
  }

  async onClip({ userId, pcm, endedAt }) {
    const gone = () => this.stopped || this.deps.store.ignored.has(userId);
    const result = await this.deps.transcriber.transcribe(pcm, { session: this, userId });
    if (gone()) return;
    if (result.dropped) { this.dropped++; return; }
    if (result.error) { this.errors++; return; }
    const { speech } = this;
    speech.clips++;
    speech.seconds += pcm.length / 2 / RATE;
    speech.workMs += result.workMs ?? 0;
    speech.worstWaitMs = Math.max(speech.worstWaitMs, result.waitMs ?? 0);
    speech.rejected += result.rejected ?? 0;
    if (!result.text) {
      speech.empty++;
      this.hearUnsure(userId, result.unsure, endedAt);
      return;
    }
    if (Number.isFinite(result.score)) { speech.scoreSum += result.score; speech.scored++; }
    const member = this.guild.members.cache.get(userId) ?? await this.guild.members.fetch(userId).catch(() => null);
    if (gone()) return;
    const name = member?.displayName ?? 'Someone';
    const command = spokenCommand(result.text);
    this.lines.push({ userId, name, text: result.text, at: endedAt, command });
    this.lines.sort((a, b) => a.at - b.at);
    const words = result.text.split(/\s+/).length;
    this.newWords += words;
    speech.words += words;
    this.people.set(userId, { name, clips: (this.people.get(userId)?.clips ?? 0) + 1 });
    this.delays.push(Date.now() - endedAt);
    this.hearVote(userId, result.text, endedAt);
    this.obey(command, endedAt);
    if (spokenVote(result.unsure ?? '') || spokenCommand(result.unsure ?? '')) this.hearUnsure(userId, result.unsure, endedAt);
  }

  /** "Good bot" and "bad bot" count as 👍 and 👎 for the last meme. The line under the meme shows it heard. */
  hearVote(userId, text, at) {
    const direction = spokenVote(text);
    if (!direction) return;
    const heard = `Heard "${direction > 0 ? 'good' : 'bad'} bot"`;
    const meme = aboutMeme(this.record.memes, at);
    if (!meme) {
      this.note(`${heard}, but there's no meme from the last 15 minutes of this call to vote on.`);
      return;
    }
    if (!this.deps.votes.say(this.guild.id, meme.id, userId, direction)) {
      this.note(`${heard}, but that person already voted on the last meme.`);
      return;
    }
    this.note(`${heard}: counted as ${direction > 0 ? '👍' : '👎'} for the last meme.`);
    this.showSpoken(meme.id);
  }

  /** Speech too unclear for the transcript can still be a vote or command: noise doesn't turn into those words. */
  hearUnsure(userId, text, at) {
    if (!text) return;
    const command = spokenCommand(text);
    if (spokenVote(text)) this.hearVote(userId, text, at);
    else if (command) this.obey(command, at);
    else this.note(`Too unclear to use: "${text.slice(0, 80)}"`); // on the live page only, and gone in 2 minutes like the rest
  }

  obey(command, at) {
    if (command === 'stop' || (command && Date.now() - at < LATE_MS)) this.deps.onCommand?.(this, command);
  }

  /** Updates the count under a meme. One edit at a time, so an older count can't land last. */
  showSpoken(id) {
    const shown = this.posts.get(id);
    if (!shown) return;
    shown.edited = shown.edited.then(() => shown.post.edit({ content: shown.line + spokenLine(this.deps.votes.spoken(id)) }))
      .catch((e) => { if (e.code !== 10008) console.error(`Could not show the spoken votes: ${e.message}`); }); // 10008: it was removed
  }

  /** What was said lately, without commands to the bot. */
  talk() {
    return recent(this.lines).filter((l) => !l.command);
  }

  tick(now = Date.now()) {
    this.lines = recent(this.lines, now);
    this.notes = recent(this.notes, now);
    if (now - (this.record.lastSeen ?? this.record.startedAt) > 60000) this.save(); // so a crash loses a minute at most
    if (this.looking || now < this.nextCheck) return;
    const { checkMs, gapMs } = this.pace();
    if (now - this.lastMeme < gapMs || this.newWords < this.deps.pace.minWords) return;
    this.nextCheck = now + checkMs;
    this.newWords = 0;
    this.look().catch(() => {}); // look() has already reported it
  }

  /** Looks for a meme and posts it. Resolves to true if one was posted. */
  async look({ force = false } = {}) {
    if (this.looking) return false;
    this.looking = new AbortController();
    const { signal } = this.looking;
    const { codex, store, history } = this.deps;
    const trace = { at: Date.now(), trigger: force ? 'now' : 'auto', style: this.style(), gapMs: this.pace().gapMs };
    this.trace = trace;
    try {
      const meme = await MAKERS[trace.style]({
        lines: this.talk(), force, seen: store.posted, taste: history.taste(this.guild.id),
        earlier: history.earlier(this.guild.id), signal, trace,
        channel: this.voice.name, game: gameIn(this.voice, (id) => store.ignored.has(id)), minScore: this.minScore(),
        note: (text) => this.note(text), ask: (question) => codex.ask(question),
        art: (request) => codex.draw(request), used: history.templates(this.guild.id), templateDir: join(store.dir, 'templates'),
      });
      signal.throwIfAborted();
      if (!meme) return false;
      const post = await this.message.channel.send({
        content: credit(meme),
        files: [new AttachmentBuilder(meme.data, { name: `meme.${meme.ext}` })],
        components: [removeButton()],
      });
      this.posts.set(post.id, { post, line: credit(meme), edited: Promise.resolve() });
      this.offerVotes(post);
      if (meme.image) store.addPosted(meme.image);
      this.posted++;
      trace.outcome = 'posted';
      trace.memeId = post.id;
      history.addMeme(this.record, { ...meme, id: post.id });
      this.lastMeme = Date.now();
      return true;
    } catch (e) {
      if (signal.aborted) return false;
      trace.outcome = 'error';
      trace.error = e.message.slice(0, 300);
      console.error(`Could not find a meme: ${e.message}`);
      this.note('Something went wrong. Trying again in 10 minutes. The log has details.');
      this.nextCheck = Date.now() + RETRY_MS;
      if (!this.warned) {
        this.warned = true;
        this.message.channel.send(/usage limit/i.test(e.message)
          ? "I've used up the ChatGPT allowance for now. I'll keep trying every 10 minutes."
          : "I'm having trouble finding memes. I'll try again in 10 minutes. The bot's log has details.")
          .catch(logError('Could not post a warning'));
      }
      throw e;
    } finally {
      this.looking = null;
      this.addCheck(trace, signal.aborted);
      this.deps.onLook?.();
    }
  }

  pace() {
    return this.deps.store.pace(this.guild.id, this.deps.pace);
  }

  style() {
    return this.deps.store.style[this.guild.id] ?? DEFAULT_STYLE;
  }

  minScore() {
    return this.deps.store.picky[this.guild.id] ?? DEFAULT_PICKY;
  }

  /** Records what a check did. A cancelled one keeps no details: its searches may come from someone who just opted out. */
  addCheck(trace, cancelled) {
    if (trace.ms) trace.ms.total = Date.now() - trace.at;
    const posted = trace.outcome === 'posted';
    this.record.checks.push(cancelled && !posted ? { at: trace.at, trigger: trace.trigger, outcome: 'cancelled' } : trace);
    this.save();
  }

  /** Adds the thumbs so voting is one click. People can still react if this fails. */
  async offerVotes(post) {
    try {
      await post.react('👍');
      await post.react('👎');
    } catch (e) {
      if (e.code === 10008) return; // already removed
      console.error(`Could not add 👍 and 👎: ${e.message}`);
      this.note('I need the Add Reactions and Read Message History permissions to add 👍 and 👎.');
    }
  }

  note(text) {
    if (!this.stopped && !this.looking?.signal.aborted) this.notes.push({ at: Date.now(), text });
  }

  numbers() {
    const { posted, delays, dropped, errors } = this;
    return {
      posted,
      people: [...this.people].map(([userId, p]) => ({ userId, ...p })),
      delay: delays.length ? { average: delays.reduce((a, b) => a + b, 0) / delays.length, worst: delays.reduce((a, b) => Math.max(a, b), 0) } : null,
      audio: { ...this.listener.stats, causes: { ...this.listener.stats.causes } },
      speech: { ...this.speech },
      dropped,
      errors,
    };
  }

  /** Sessions where nothing was heard aren't worth keeping. */
  save() {
    this.record.setup = this.deps.setup(this.guild.id); // settings can change mid-call, and speech-to-text may have been loading at first
    if (this.listener.stats.packets || this.posted) this.deps.history.saveSession(this.record, this.numbers());
  }

  /** Why nothing is happening right now, for the live page. */
  waiting(now = Date.now()) {
    const { minWords } = this.deps.pace;
    const { gapMs } = this.pace();
    if (this.looking) return 'Looking for a meme now…';
    const until = Math.max(this.nextCheck, this.lastMeme + gapMs);
    if (now < until) return { until, reason: this.lastMeme + gapMs >= this.nextCheck ? 'gap' : 'check' };
    return `Waiting for more talk: ${Math.min(this.newWords, minWords)} of ${minWords} words.`;
  }

  /** For the bot's status: what it's working on, or when it looks next. */
  doing() {
    return this.looking ? { stage: this.trace?.stage ?? 'idea', style: this.style() } : this.waiting();
  }

  /** What the live page shows. */
  view() {
    const lines = recent(this.lines).map(({ name, text, at }) => ({ name, text, at }));
    return { server: this.guild.name, voice: this.voice.name, results: results(this.numbers()), lines, notes: recent(this.notes), waiting: this.waiting(), minScore: this.minScore(), style: STYLES[this.style()] };
  }

  /** Someone opted out: drop everything of theirs, including a request in progress. */
  forgetPerson(userId) { // the saved history is cleaned separately
    this.listener.forget(userId);
    this.deps.transcriber.discard((o) => o.session === this && o.userId === userId);
    this.looking?.abort();
    this.lines = this.lines.filter((l) => l.userId !== userId);
    this.notes = []; // searches can hint at what they said
    this.people.delete(userId);
    this.save();
  }

  async stop(reason = '') {
    if (this.stopped) return;
    this.stopped = true;
    this.ended.abort();
    this.looking?.abort();
    this.deps.onEnd(this);
    clearInterval(this.timer);
    this.listener.stop();
    this.record.endReason = reason || '/memes stop';
    this.save();
    this.lines = [];
    this.deps.transcriber.discard((o) => o.session === this);
    if (this.connection.state.status !== V.Destroyed) this.connection.destroy();
    await this.message.edit(reason || "I've stopped listening.").catch(logError('Could not update the notice'));
  }
}
