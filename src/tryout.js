// /memes test: makes a meme from typed text. Nothing is saved, and it doesn't count toward taste or repeats.
import { join } from 'node:path';
import { AttachmentBuilder } from 'discord.js';
import { MAKERS } from './create.js';
import { checkRows, OUTCOMES, STYLES } from './diagnostics.js';
import { credit } from './report.js';
import { DEFAULT_PICKY, DEFAULT_STYLE } from './store.js';

const SHOW = ['Worth a meme?', 'Time', 'Codex tokens']; // plus searches and ideas

/** Resolves to a Discord reply. */
export async function tryout({ text, guildId, channel = '', game = '', codex, store, history, makers = MAKERS }) {
  const style = store.style[guildId] ?? DEFAULT_STYLE;
  const needed = store.picky[guildId] ?? DEFAULT_PICKY;
  const trace = { at: Date.now(), style };
  const meme = await makers[style]({
    lines: [{ userId: 'test', text }], force: 'test', channel, game, trace,
    seen: store.posted, taste: history.taste(guildId), earlier: history.earlier(guildId),
    used: history.templates(guildId), templateDir: join(store.dir, 'templates'),
    ask: (question) => codex.ask(question), art: (request) => codex.draw(request),
  });
  trace.ms.total = Date.now() - trace.at;
  const facts = checkRows(trace).filter(([k]) => SHOW.includes(k) || /^(Search|Idea)/.test(k)).map(([k, v]) => `-# ${k}: ${v}`);
  const said = meme
    ? [`**${STYLES[style]}**, funny ${meme.score}/10. ${meme.score >= needed ? 'This would be posted in a call' : 'In a call this would be held back'}, where it needs ${needed}.`, meme.why, credit(meme)]
    : [`**${STYLES[style]}** came back with nothing: ${(OUTCOMES[trace.outcome] ?? 'no reason given').toLowerCase()}.`];
  return {
    content: [...said, ...facts, '-# Only you can see this. It isn\'t saved.'].filter(Boolean).join('\n').slice(0, 1900),
    files: meme ? [new AttachmentBuilder(meme.data, { name: `meme.${meme.ext}` })] : [],
  };
}
