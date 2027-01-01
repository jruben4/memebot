import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ActivityType,
  ChannelType, Client, Events, GatewayIntentBits, MessageFlags, Partials, PermissionFlagsBits as P, SlashCommandBuilder, Routes,
} from 'discord.js';
import { Auto } from './auto.js';
import { Codex } from './codex.js';
import { LOOK_AT } from './director.js';
import { canSeeGames, gameIn } from './game.js';
import { keepOpen, lateBy, openAgent } from './connection.js';
import { STYLES } from './diagnostics.js';
import { History } from './history.js';
import { carryingOn, over, Quota, stayingOut, stopping, summary, warning } from './quota.js';
import { decide, lately } from './rejoin.js';
import { activity, arrival, frequency as describePace, notice, results, status as statusText } from './report.js';
import { REMOVE_ID, Session } from './session.js';
import { DEFAULT_PICKY, DEFAULT_STYLE, Store } from './store.js';
import { tryout } from './tryout.js';
import { Votes } from './votes.js';
import { Transcriber } from './transcriber.js';
import { Web } from './web.js';

for (const name of ['DISCORD_TOKEN', 'SEARXNG_URL']) {
  if (process.env[name]) continue;
  console.error(`${name} is empty. Set it in the .env file, or on Unraid in the container's settings.`);
  process.exit(1);
}
const number = (name, fallback) => {
  const value = Number(process.env[name] || fallback);
  if (Number.isFinite(value) && value >= 0) return value;
  console.error(`${name} must be a number.`);
  return process.exit(1);
};
const pace = {
  checkMs: Math.max(30, number('CHECK_SECONDS', 90)) * 1000,
  gapMs: number('MINUTES_BETWEEN_MEMES', 2) * 60000,
  minWords: number('MIN_NEW_WORDS', 25),
};
const DATA = process.env.DATA_DIR || './data';
const LOGIN = '`docker exec -it memebot codex login --device-auth`';

const command = new SlashCommandBuilder().setName('memes').setDescription('Finds memes that fit your voice chat')
  .addSubcommand((s) => s.setName('start').setDescription('Join your voice channel and start finding memes'))
  .addSubcommand((s) => s.setName('stop').setDescription('Leave the voice channel'))
  .addSubcommand((s) => s.setName('auto').setDescription('Automeme: join by myself when you enter a voice channel, and leave when you do')
    .addStringOption((o) => o.setName('automeme').setDescription('Only changes it for you. Leave empty to see if it is on')
      .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' })))
  .addSubcommand((s) => s.setName('now').setDescription('Find a meme for the last couple of minutes right now'))
  .addSubcommand((s) => s.setName('status').setDescription("Show my settings, and how the current session is going"))
  .addSubcommand((s) => s.setName('test').setDescription('Make a meme from text you type, no voice call needed (needs Manage Server)')
    .addStringOption((o) => o.setName('text').setDescription('What just happened, or what the joke is about').setRequired(true).setMaxLength(1000)))
  .addSubcommand((s) => s.setName('ignoreme').setDescription('Stop (or resume) transcribing you'))
  .addSubcommand((s) => s.setName('picky').setDescription(`How funny a meme must be to get posted (starts at ${DEFAULT_PICKY}, needs Manage Server)`)
    .addIntegerOption((o) => o.setName('score').setDescription('1 posts nearly anything, 10 almost nothing').setRequired(true).setMinValue(1).setMaxValue(10)))
  .addSubcommand((s) => s.setName('frequency').setDescription('Show or change how often I post memes')
    .addIntegerOption((o) => o.setName('minutes').setDescription('Shortest time between memes. Leave empty to see it. Changing it needs Manage Server').setMinValue(1).setMaxValue(60)))
  .addSubcommand((s) => s.setName('style').setDescription('Show or change how I come up with memes')
    .addStringOption((o) => o.setName('style').setDescription('Leave empty to see the current style. Changing it needs Manage Server').addChoices(
      { name: 'Find existing memes', value: 'find' },
      { name: 'Caption classic meme templates', value: 'caption' },
      { name: 'Draw new pictures with AI (uses the most ChatGPT allowance)', value: 'draw' },
    )))
  .addSubcommand((s) => s.setName('relearn').setDescription('Forget what votes have taught me so far (needs Manage Server)'))
  .addSubcommand((s) => s.setName('channel').setDescription('Choose where memes are posted (needs Manage Server)')
    .addChannelOption((o) => o.setName('channel').setDescription('Text channel').setRequired(true).addChannelTypes(ChannelType.GuildText)));

const store = new Store(DATA);
const history = new History(store);
const codex = new Codex({ home: join(DATA, 'codex') });
const transcriber = new Transcriber({ dataDir: DATA });
const seesGames = await canSeeGames(process.env.DISCORD_TOKEN);
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMessageReactions,
    ...(seesGames ? [GatewayIntentBits.GuildPresences] : []),
  ],
  partials: [Partials.Message, Partials.Reaction, Partials.User], // so votes on older memes still arrive
  allowedMentions: { parse: [] },
  rest: { agent: openAgent() },
});
const sessions = new Map(); // guildId -> Session
const starting = new Set();
let quitting = false;
const logError = (what) => (e) => console.error(`${what}: ${e.message}`);
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const deps = {
  transcriber, codex, store, history, pace, votes: new Votes(history),
  setup: (guildId) => ({ // saved with each session, so results can be compared after changes
    version,
    'AI model': codex.model,
    'speech model': process.env.WHISPER_MODEL || 'small.en',
    'speech runs on': transcriber.device || 'not ready yet',
    threads: process.env.WHISPER_THREADS || '4',
    style: STYLES[store.style[guildId] ?? DEFAULT_STYLE],
    picky: `${store.picky[guildId] ?? DEFAULT_PICKY}/10`,
    'check every': `${store.pace(guildId, pace).checkMs / 1000}s`,
    gap: `${store.pace(guildId, pace).gapMs / 60000} min`,
    'new words': pace.minWords,
    'pictures compared': LOOK_AT,
  }),
  isBot: (id) => client.users.cache.get(id)?.bot,
  onLook: () => checkQuota(),
  onCommand: (session, command) => spoken[command](session).catch(logError('Spoken command')),
  onEnd: (session) => {
    if (sessions.get(session.guild.id) !== session) return;
    sessions.delete(session.guild.id);
    store.setListening(session.guild.id, null);
    auto.quiet.add(session.voice.id); // cleared once the people with automeme on have left
    checkAuto(session.guild);
    showActivity();
  },
};

const web = new Web(() => ({
  ready: transcriber.ready, sessions: [...sessions.values()].map((s) => s.view()),
  taste: client.guilds.cache.map((g) => ({ server: g.name, ...history.taste(g.id) })).filter((t) => t.liked.length || t.disliked.length),
  version: history.version,
}), history)
  .listen(number('WEB_PORT', 8080));

const missing = (channel, me) => (channel.permissionsFor(me)?.has([P.ViewChannel, P.SendMessages, P.AttachFiles]) ? ''
  : `I need View Channel, Send Messages and Attach Files in <#${channel.id}>.`);

async function start(interaction) {
  const { guild, guildId } = interaction;
  const voice = interaction.member.voice?.channel;
  if (!voice) return 'Join a voice channel first, then run this again.';
  if (sessions.has(guildId) || starting.has(guildId)) return "I'm already listening in this server.";
  const { problem, text } = await begin({ voice, fallback: interaction.channel });
  return problem ?? text;
}

/** Checks everything a session needs, then starts it. Resolves to { problem } or { text }, with the channel if it can be used. */
async function begin({ voice, fallback, ...options }) {
  const { guild } = voice;
  starting.add(guild.id);
  try {
    const { me } = guild.members;
    const chosen = store.channels[guild.id];
    const channel = chosen ? await guild.channels.fetch(chosen).catch(() => null) : fallback;
    if (!channel) return { problem: "I can't find the channel memes are set to go to. Pick another with `/memes channel`." };
    const cantPost = missing(channel, me);
    if (cantPost) return { problem: cantPost };
    if (!voice.permissionsFor(me)?.has([P.ViewChannel, P.Connect])) return { problem: `I need permission to view and connect to <#${voice.id}>.`, channel };
    if (!await codex.signedIn()) return { problem: `Codex isn't signed in to ChatGPT yet. On the server, run ${LOGIN}, then try again.`, channel };
    const spent = over(await quota.read() ?? []);
    if (options.auto && spent.length) return { problem: stayingOut(spent), channel };
    return { text: await listen({ voice, channel, ...options }) };
  } finally {
    starting.delete(guild.id);
  }
}

const settings = (guildId) => ({
  style: STYLES[store.style[guildId] ?? DEFAULT_STYLE], picky: store.picky[guildId] ?? DEFAULT_PICKY, pace: store.pace(guildId, pace),
});

async function listen({ voice, channel, intro = '', rejoins = [], auto = false, mention = [] }) {
  const guildId = voice.guild.id;
  const allowed = over(await quota.read() ?? []); // started anyway, so these don't stop it
  // Tell everyone before listening, never after.
  const message = await channel.send({ content: intro + notice({ voiceId: voice.id, channelId: channel.id, ...settings(guildId) }), allowedMentions: { users: mention } });
  const session = new Session({ voice, message, deps, auto, allowed });
  sessions.set(guildId, session);
  try {
    await session.connected();
  } catch {
    if (session.stopped) return 'I stopped before I finished connecting.';
    await session.stop("I couldn't connect to the voice channel.");
    return "I couldn't connect. Check the bot's log.";
  }
  store.setListening(guildId, { voiceId: voice.id, channelId: channel.id, seen: Date.now(), rejoins, auto });
  checkQuota();
  showActivity();
  return `I'm listening. Memes will go to <#${channel.id}>.${allowed.length ? carryingOn(allowed) : ''}`;
}

const ACTIVITY_MS = 5000; // Discord ignores changes that come faster than about 5 in 20 seconds
let shown = { text: '', at: 0 };
function showActivity() {
  if (quitting || !client.isReady()) return;
  const { status: dot, text } = activity([...sessions.values()].map((s) => s.doing()), client.guilds.cache.size);
  if (text === shown.text || Date.now() - shown.at < ACTIVITY_MS) return; // the timer picks it up
  shown = { text, at: Date.now() };
  client.user.setPresence({ status: dot, activities: [{ type: ActivityType.Custom, name: 'memebot', state: text }] });
}
client.on(Events.ShardReady, () => { // Discord forgets it when the connection is replaced
  shown = { text: '', at: 0 };
  showActivity();
});
setInterval(showActivity, 1000).unref();

const quota = new Quota({ codex, store });
/** Warns or stops calls that are running. Runs after each look for a meme, and every 5 minutes for use outside the bot. */
async function checkQuota() {
  if (!sessions.size || quitting) return;
  const limits = await quota.read();
  const calls = [...sessions.values()].filter((s) => !s.looking); // the others are checked when they're done
  if (!limits?.length || !calls.length) return;
  const fresh = quota.toWarn(limits);
  for (const session of calls) {
    const { stop: full, warn } = Quota.plan(limits, fresh, session.allowed);
    if (full || warn) session.message.channel.send(full ? stopping(full) : warning(warn)).catch(logError('Could not post about the ChatGPT allowance'));
    if (full) session.stop('I stopped to save the ChatGPT allowance.');
  }
}
setInterval(checkQuota, 5 * 60000).unref();

const auto = new Auto({
  store, session: (guildId) => sessions.get(guildId), canStart: (guildId) => !starting.has(guildId) && !quitting,
  async begin(voice, people) {
    const { guild } = voice;
    // Nobody typed a command, so make sure everyone there hears about it.
    const others = [...voice.members.values()].filter((m) => !m.user.bot && !people.includes(m) && !store.ignored.has(m.id)).map((m) => m.id);
    const fallback = await guild.channels.fetch(store.auto[guild.id][people[0].id]).catch(() => null);
    const intro = `${others.length ? `${others.map((id) => `<@${id}>`).join(' ')} ` : ''}I joined because ${people.map((m) => m.displayName).join(' and ')} turned on automeme.\n`;
    const { problem, channel } = await begin({ voice, fallback, auto: true, intro, mention: others });
    if (problem) {
      console.error(`Automeme could not start: ${problem}`);
      await channel?.send(`Automeme couldn't start: ${problem}`).catch(() => {});
    }
    return sessions.get(guild.id)?.voice.id === voice.id;
  },
});
const checkAuto = (guild) => setImmediate(() => auto.check(guild).catch(logError('Automeme')));

async function autoMeme({ guild, guildId, user, channel, options }) {
  const choice = options.getString('automeme');
  const on = Boolean(store.auto[guildId]?.[user.id]);
  if (!choice) return `Automeme is **${on ? 'on' : 'off'}** for you. Change it with \`/memes auto\` and a choice.`;
  store.setAuto(guildId, user.id, choice === 'on' ? channel.id : null);
  checkAuto(guild); // they may be in a call already
  if (choice === 'off') return "Automeme is **off** for you. I won't join by myself when you do.";
  const goesTo = store.channels[guildId] ?? channel.id;
  return `Automeme is **on** for you. I'll join when you enter a voice channel, and leave once everyone with automeme on has left. Memes will go to <#${goesTo}>. This stays on until you turn it off.`;
}

/** Goes back to the call it was in when it crashed. */
async function rejoin(guild, note) {
  if (sessions.has(guild.id) || starting.has(guild.id)) return;
  starting.add(guild.id);
  try {
    store.setListening(guild.id, null); // one try per crash
    const answer = decide(note);
    if (answer === 'too late') return;
    const { me } = guild.members;
    const voice = await guild.channels.fetch(note.voiceId).catch(() => null);
    const channel = await guild.channels.fetch(note.channelId).catch(() => null);
    if (!voice?.members.some((m) => !m.user.bot) || !channel || missing(channel, me)) return;
    if (answer === 'too many') {
      auto.quiet.add(note.voiceId);
      console.error("Not rejoining: I've crashed too often in the last hour");
      await channel.send("I keep crashing, so I'm staying out of the call. The bot's log has details. Use `/memes start` to try again.");
      return;
    }
    if (!voice.permissionsFor(me)?.has([P.ViewChannel, P.Connect]) || !await codex.signedIn()) return;
    console.log(`Rejoining ${voice.name} after a crash`);
    console.log(await listen({ voice, channel, intro: 'I crashed and restarted, so I came back.\n', rejoins: [...lately(note), Date.now()], auto: note.auto }));
  } finally {
    starting.delete(guild.id);
  }
}

setInterval(() => {
  for (const guildId of sessions.keys()) {
    const note = store.listening[guildId];
    if (note) store.setListening(guildId, { ...note, seen: Date.now() });
  }
}, 60000).unref();

async function stop({ guildId }) {
  const session = sessions.get(guildId);
  await session?.stop();
  return session ? 'Stopped. The results are on the live page.' : "I'm not listening right now.";
}

const POSTED = 'Posted one.';
async function now({ guildId }) {
  const session = sessions.get(guildId);
  if (!session) return "I'm not listening right now. Use `/memes start` first.";
  if (session.looking) return "I'm already looking for one.";
  if (!session.talk().length) return "I haven't heard anything in the last 2 minutes.";
  try {
    return await session.look({ force: true }) ? POSTED : "I couldn't find one that fit.";
  } catch (e) {
    return /usage limit/i.test(e.message) ? 'The ChatGPT allowance is used up for now.' : "That didn't work. Check the bot's log.";
  }
}

const testing = new Set(); // guildIds, one test at a time
async function test({ guild, guildId, member, memberPermissions, options }) {
  if (!memberPermissions.has(P.ManageGuild)) return 'You need the Manage Server permission to test, because it uses your ChatGPT allowance.';
  if (testing.has(guildId)) return "I'm still working on the last test.";
  testing.add(guildId);
  try {
    if (!await codex.signedIn()) return `Codex isn't signed in to ChatGPT yet. On the server, run ${LOGIN}, then try again.`;
    return await tryout({
      text: options.getString('text'), guildId, codex, store, history,
      channel: member.voice?.channel?.name, game: gameIn({ guild, members: new Map([[member.id, member]]) }),
    });
  } catch (e) {
    console.error(`Test failed: ${e.message}`);
    return /usage limit/i.test(e.message) ? 'The ChatGPT allowance is used up for now.' : `That didn't work: ${e.message.slice(0, 300)}`;
  } finally {
    testing.delete(guildId);
  }
}

async function ignoreMe({ user }) {
  const optingOut = !store.ignored.has(user.id);
  store.setIgnored(user.id, optingOut);
  if (optingOut) {
    for (const session of sessions.values()) session.forgetPerson(user.id);
    history.forgetPerson(user.id);
  }
  return optingOut
    ? "Done. I won't transcribe you, now or in later sessions, and I've taken your name out of the saved history. Run this again to undo it."
    : "You're back in. I'll transcribe you when I'm listening.";
}

async function channel(interaction) {
  if (!interaction.memberPermissions.has(P.ManageGuild)) return 'You need the Manage Server permission to change this.';
  const chosen = interaction.options.getChannel('channel');
  const problem = missing(chosen, interaction.guild.members.me);
  if (problem) return problem;
  store.setChannel(interaction.guildId, chosen.id);
  return `Memes will go to <#${chosen.id}>.${sessions.has(interaction.guildId) ? ' That takes effect the next time I start.' : ''}`;
}

async function relearn({ guildId, memberPermissions }) {
  if (!memberPermissions.has(P.ManageGuild)) return 'You need the Manage Server permission to change this.';
  store.relearn(guildId);
  history.version++;
  return "Done. I'll ignore votes on every meme up to now and learn your taste from scratch. The history stays on the live page.";
}

async function picky({ guildId, memberPermissions, options }) {
  if (!memberPermissions.has(P.ManageGuild)) return 'You need the Manage Server permission to change this.';
  const before = store.picky[guildId] ?? DEFAULT_PICKY;
  const score = options.getInteger('score');
  store.setPicky(guildId, score);
  return `Memes now need to score at least ${score} out of 10 (it was ${before}). This takes effect right away.`;
}

async function frequency({ guildId, memberPermissions, options }) {
  const minutes = options.getInteger('minutes');
  if (!minutes) return `Right now it's ${describePace(store.pace(guildId, pace))}. To change it, run \`/memes frequency\` with a number of minutes.`;
  if (!memberPermissions.has(P.ManageGuild)) return 'You need the Manage Server permission to change this.';
  store.setMinutes(guildId, minutes);
  return `Done: ${describePace(store.pace(guildId, pace))}. I still skip it when nothing is funny enough.`;
}

async function style({ guildId, memberPermissions, options }) {
  const before = store.style[guildId] ?? DEFAULT_STYLE;
  const chosen = options.getString('style');
  if (!chosen) return `The current style is **${STYLES[before]}**. To change it, run \`/memes style\` and pick one of the choices.`;
  if (!memberPermissions.has(P.ManageGuild)) return 'You need the Manage Server permission to change this.';
  store.setStyle(guildId, chosen);
  return `Style: **${STYLES[chosen]}** (it was ${STYLES[before]}). The next meme will use it.${chosen === 'draw'
    ? ' Each drawing uses several times the ChatGPT allowance of a found meme and can take a few minutes.' : ''}`;
}

async function status({ guildId, user, memberPermissions }) {
  return describe(guildId, {
    auto: Boolean(store.auto[guildId]?.[user.id]), showAllowance: memberPermissions.has(P.ManageGuild), // it's the owner's account
  });
}

async function describe(guildId, { auto: autoOn, showAllowance = false } = {}) {
  const signedIn = await codex.signedIn();
  const session = sessions.get(guildId);
  const memes = session?.record.memes ?? [];
  const sum = (key) => memes.reduce((n, m) => n + m[key], 0);
  return statusText({
    ...settings(guildId), auto: autoOn, channelId: session?.message.channel.id ?? store.channels[guildId], version, signedIn,
    allowance: signedIn && showAllowance ? summary(await quota.read()) : '',
    speech: transcriber.ready ? `ready on the ${transcriber.device}` : 'still loading',
    call: session && {
      auto: session.auto,
      voiceId: session.voice.id, startedAt: session.record.startedAt, waiting: session.waiting(), results: results(session.numbers()),
      game: gameIn(session.voice, (id) => store.ignored.has(id)), votes: { up: sum('up'), down: sum('down') }, checks: session.record.checks.length,
    },
  });
}

// The same commands said out loud. There's no private reply to speech, so these post in the meme channel.
const spoken = {
  async stop(session) {
    await session.stop('Someone said "Memebot, stop", so I stopped.');
    await session.message.channel.send("🛑 Heard you. I've stopped listening. Use `/memes start` to bring me back.");
  },
  async status(session) {
    if (Date.now() - (session.toldStatus ?? 0) < 15000) return; // two people asking, or one repeating it
    session.toldStatus = Date.now();
    await session.message.channel.send(await describe(session.guild.id, { showAllowance: true }));
  },
  async now(session) {
    if (session.looking || session.asked) return;
    session.asked = true;
    try {
      const reply = await session.message.channel.send('🔎 Heard you. Looking for a meme…');
      const answer = await now({ guildId: session.guild.id });
      await (answer === POSTED ? reply.delete() : reply.edit(answer));
    } finally {
      session.asked = false;
    }
  },
};

const handlers = { auto: autoMeme, frequency, status, test, style, start, stop, now, ignoreme: ignoreMe, channel, relearn, picky };

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.inCachedGuild()) return;
  try {
    if (interaction.isButton() && interaction.customId === REMOVE_ID) {
      await interaction.deferUpdate();
      await interaction.deleteReply(); // the message the button is on
      history.removed(interaction.guildId, interaction.message.id);
    } else if (interaction.isChatInputCommand() && interaction.commandName === 'memes') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply(await handlers[interaction.options.getSubcommand()](interaction));
    }
  } catch (e) {
    if (e.code === 10062) {
      console.error(lateBy(interaction.createdTimestamp));
      return;
    }
    console.error('Command failed:', e);
    if (interaction.isChatInputCommand()) await interaction.editReply("Something went wrong. Check the bot's log.").catch(() => {});
  }
});

const onVote = (change) => (reaction, user) => {
  const { guildId, id } = reaction.message;
  if (!guildId || user.id === client.user.id || user.bot) return;
  if (deps.votes.react(guildId, id, user.id, reaction.emoji.name, change)) sessions.get(guildId)?.showSpoken(id);
};
client.on(Events.MessageReactionAdd, onVote(1));
client.on(Events.MessageReactionRemove, onVote(-1));

client.on(Events.VoiceStateUpdate, (before, after) => {
  const session = sessions.get(after.guild.id);
  if (before.channelId === after.channelId) return;
  if (after.id === client.user.id) {
    // Moved by an admin: people there haven't seen the notice, so stop.
    if (session && after.channelId && after.channelId !== session.voice.id) session.stop('I was moved to another channel, so I stopped.');
    return;
  }
  checkAuto(after.guild);
  if (!session) return;
  if (after.channelId === session.voice.id && !after.member?.user.bot && !store.ignored.has(after.id)) {
    session.message.channel.send({
      content: arrival({ userId: after.id, voiceId: session.voice.id }),
      allowedMentions: { users: [after.id] },
    }).catch(logError('Could not notify a new arrival'));
  }
  if (!session.voice.members.some((m) => !m.user.bot)) session.stop('Everyone left, so I did too.');
});

const register = (guild) => guild.commands.set([command]).catch(logError('Could not add the /memes command'));
client.on(Events.GuildCreate, register);
client.once(Events.ClientReady, async (c) => {
  console.log(`memebot ${version} signed in to Discord as ${c.user.tag}`);
  console.log(seesGames ? 'I can see which game people in the call are playing'
    : "I can't see which game people are playing. To allow it, turn on Presence Intent on the bot's page in the Discord Developer Portal, then restart me.");
  c.guilds.cache.forEach(register);
  showActivity();
  keepOpen(() => c.rest.get(Routes.gateway(), { auth: false }));
  for (const guild of c.guilds.cache.values()) {
    const note = store.listening[guild.id];
    (note ? rejoin(guild, note).catch(logError('Could not rejoin the call')) : Promise.resolve()).then(() => checkAuto(guild));
  }
  console.log(await codex.signedIn() ? 'Codex is signed in' : `Codex is NOT signed in. Run: ${LOGIN.replaceAll('`', '')}`);
});
client.on(Events.Error, logError('Discord'));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (quitting) return;
    quitting = true;
    await Promise.all([...sessions.values()].map((s) => s.stop('The bot was shut down.')));
    web.close();
    transcriber.close();
    await client.destroy();
    process.exit(0);
  });
}

client.login(process.env.DISCORD_TOKEN).catch((e) => {
  console.error(`Could not sign in to Discord: ${e.message}`);
  process.exit(1);
});
