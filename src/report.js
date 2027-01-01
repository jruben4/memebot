// The wording people see, in Discord and on the live page.
export const WINDOW_MS = 2 * 60 * 1000;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function recent(lines, now = Date.now()) {
  return lines.filter((l) => now - l.at < WINDOW_MS);
}

export function notice({ voiceId, channelId, style, picky, pace }) {
  return `🎧 **I'm listening** in <#${voiceId}> and turning speech into text to find memes that fit.\n`
    + 'Audio is never saved, and the text is erased after 2 minutes. Until then it goes to OpenAI, with the name of the game Discord shows you playing, to pick a meme and can be watched live on our home network. '
    + 'When I look for existing memes, short search phrases go to image search engines.\n'
    + 'Our server keeps the memes, a sentence on why each was picked, votes, search phrases, and how much each person was heard.\n'
    + 'Use `/memes ignoreme` to opt out or `/memes stop` to end it.\n'
    + '\n**Say it out loud** (as its own sentence)\n'
    + '- "Memebot, now": get a meme right away\n'
    + '- "Memebot, status": see the settings and how it\'s going\n'
    + '- "Memebot, stop": stop listening and leave\n'
    + '- "Good bot" or "bad bot": vote on the last meme, like 👍 or 👎\n\n'
    + `**Style:** ${style}\n**Frequency:** ${frequency(pace)}\n**Picky:** memes need ${picky}/10\n**Memes go to:** <#${channelId}>`;
}

export function arrival({ userId, voiceId }) {
  return `<@${userId}> heads up: I'm turning speech in <#${voiceId}> into text and sending it to OpenAI to pick memes. The text is erased after 2 minutes. `
    + 'Use `/memes ignoreme` to opt out.';
}

// Discord drops status changes that come too fast, so the countdown moves in steps.
const STEPS = [15, 30, 60, 90];
function soon(ms) {
  const left = Math.max(0, ms) / 1000;
  const step = STEPS.find((n) => left <= n);
  return step ? `${step}s` : `${Math.ceil(left / 60)} min`;
}

const WORKING = {
  idea: '🤔 Thinking of a joke', search: '🔎 Searching for memes', download: '🔎 Searching for memes', pick: '👀 Picking the funniest',
};

/**
 * What shows under the bot's name. Every server sees the same one, so details show only if there's one server.
 * calls: what each session is doing(), from Session.
 */
export function activity(calls, servers, now = Date.now()) {
  if (!calls.length) return { status: 'idle', text: '💤 Not listening' };
  const online = (text) => ({ status: 'online', text });
  if (servers > 1) return online(`🎧 Listening in ${plural(calls.length, 'server')}`);
  const [{ stage, style, until }] = calls;
  if (stage === 'draw' || (stage === 'download' && style === 'caption')) return online(style === 'draw' ? '🎨 Drawing a meme' : '✍️ Captioning a meme');
  if (stage) return online(WORKING[stage] ?? '🔎 Searching for memes');
  return online(until ? `🎧 Listening · next in ${soon(until - now)}` : '🎧 Listening · need more talk');
}

/** The small line under a meme. */
export const credit = ({ kind, source }) => (kind === 'caption' ? '-# Captioned for this conversation'
  : kind === 'drawing' ? '-# Drawn by AI for this conversation'
    : `-# [from ${new URL(source).hostname.replace(/^www\./, '')}](<${source}>)`);

const at = (ms) => `<t:${Math.floor(ms / 1000)}:R>`; // Discord shows it as "5 minutes ago"

/** pace: { gapMs, checkMs } */
export const frequency = ({ gapMs, checkMs }) => `at most one meme every ${gapMs === 60000 ? 'minute' : `${gapMs / 60000} minutes`}, looking for one every ${checkMs / 1000} seconds`;

/** The reply to /memes status. call is null when it isn't in one. */
export function status({ style, picky, pace, auto, channelId, version, speech, signedIn, allowance, call }) {
  const lines = [
    `**Style:** ${style}`,
    `**Picky:** memes need ${picky}/10`,
    `**Frequency:** ${frequency(pace)}`,
    ...(auto === undefined ? [] : [`**Automeme:** ${auto ? 'on' : 'off'} for you`]),
    `**Memes go to:** ${channelId ? `<#${channelId}>` : 'the channel where `/memes start` is used'}`,
    `**ChatGPT:** ${signedIn ? 'signed in' : 'not signed in'}`,
    ...(allowance ? [`**ChatGPT allowance used:** ${allowance}`] : []),
    `**Speech-to-text:** ${speech}`,
  ];
  if (!call) lines.push('**Voice:** not in a call. Use `/memes start` to begin.');
  else {
    const { waiting } = call;
    lines.push(
      `**Voice:** listening in <#${call.voiceId}>, started ${call.auto ? 'automatically ' : ''}${at(call.startedAt)}`,
      `**Right now:** ${typeof waiting === 'string' ? waiting : `${waiting.reason === 'gap' ? 'pausing after the last meme, next check' : 'next check'} ${at(waiting.until)}`}`,
      ...(call.game ? [`**Game:** ${call.game}`] : []),
      '', '**This session**',
      ...call.results.map(([k, v]) => `${k}: ${v}`),
      `Votes: 👍 ${call.votes.up}  👎 ${call.votes.down}`,
      `Checks for a meme: ${call.checks}`,
    );
  }
  return [...lines, '', `-# memebot ${version}`].join('\n').slice(0, 1950);
}

export const spokenLine = ({ good, bad }) => (good || bad
  ? ` · 🎙️ ${[good && `${good} good bot`, bad && `${bad} bad bot`].filter(Boolean).join(', ')}` : '');

/** Session numbers for the live page, as [label, value] rows. */
export function results({ posted, people, delay, audio, dropped, errors }) {
  const share = (n) => `${n} of ${audio.packets} packets (${audio.packets ? (100 * n / audio.packets).toFixed(1) : '0.0'}%)`;
  const rows = [['Memes posted', String(posted)]];
  for (const { name, clips } of people) rows.push([name, `${plural(clips, 'clip')} understood`]);
  if (delay) rows.push(['Delay after someone stops talking', `${(delay.average / 1000).toFixed(1)}s average, ${(delay.worst / 1000).toFixed(1)}s worst`]);
  rows.push(['Audio lost in the first 10 seconds', share(audio.lostEarly)], ['Audio lost after that', share(audio.lostLater)]);
  if (audio.unknownSpeaker) rows.push(['Audio with no known speaker', share(audio.unknownSpeaker)]);
  if (dropped) rows.push(['Clips skipped because the server fell behind', String(dropped)]);
  if (errors) rows.push(['Clips that failed to transcribe', String(errors)]);
  return rows;
}
