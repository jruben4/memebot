// The wording people see, in Discord and on the live page.
export const WINDOW_MS = 2 * 60 * 1000;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function recent(lines, now = Date.now()) {
  return lines.filter((l) => now - l.at < WINDOW_MS);
}

export function notice({ voiceId }) {
  return `🎧 **I'm listening** in <#${voiceId}> and turning speech into text to find memes that fit.\n`
    + 'Audio is never saved, and the text is erased after 2 minutes. Until then it goes to OpenAI, with the name of the game Discord shows you playing, to pick a meme and can be watched live on our home network. '
    + 'When I look for existing memes, short search phrases go to image search engines.\n'
    + 'Our server keeps the memes, a sentence on why each was picked, votes, search phrases, and how much each person was heard.\n'
    + 'React 👍 or 👎 to a meme to teach me what you find funny. Use `/memes ignoreme` to opt out or `/memes stop` to end it.';
}

export function arrival({ userId, voiceId }) {
  return `<@${userId}> heads up: I'm turning speech in <#${voiceId}> into text and sending it to OpenAI to pick memes. The text is erased after 2 minutes. `
    + 'Use `/memes ignoreme` to opt out.';
}

/** The small line under a meme. */
export const credit = ({ kind, source }) => (kind === 'caption' ? '-# Captioned for this conversation'
  : kind === 'drawing' ? '-# Drawn by AI for this conversation'
    : `-# [from ${new URL(source).hostname.replace(/^www\./, '')}](<${source}>)`);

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
