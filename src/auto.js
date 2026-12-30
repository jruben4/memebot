// Automeme: join when someone who turned it on is in a voice channel, leave when the last of them does.
export class Auto {
  /**
   * session(guildId) is the current session, or undefined. canStart(guildId) is false while one is starting.
   * begin(voice, people) starts one and resolves to true if it did.
   */
  constructor({ store, session, canStart, begin }) {
    Object.assign(this, { store, session, canStart, begin });
    this.quiet = new Set(); // channels where a session ended with these people still there: don't barge back in
  }

  /** People in this channel who turned it on. */
  people(voice) {
    return [...voice.members.values()].filter((m) => !m.user.bot && this.store.auto[voice.guild.id]?.[m.id]);
  }

  /** Call whenever someone joins, leaves or changes the setting, and after a session starts or ends. */
  async check(guild) {
    const channels = [...guild.channels.cache.values()].filter((c) => c.isVoiceBased());
    for (const c of channels) if (!this.people(c).length) this.quiet.delete(c.id);
    const session = this.session(guild.id);
    if (session) {
      if (session.auto && !this.people(session.voice).length) await session.stop('Nobody in the call has automeme on anymore, so I left.');
      return; // ending a session checks again
    }
    if (!this.canStart(guild.id)) return; // checked again once it has started
    const voice = channels.find((c) => c.id !== guild.afkChannelId && !this.quiet.has(c.id) && this.people(c).length);
    if (!voice) return;
    this.quiet.add(voice.id); // if it fails, don't keep trying
    if (await this.begin(voice, this.people(voice))) this.quiet.delete(voice.id);
    await this.check(guild); // they may have left while it connected
  }
}
