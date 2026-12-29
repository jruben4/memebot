// Turns the saved debugging details into readable [label, value] rows.
// None of it contains what anyone said.
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const counts = (o = {}) => Object.entries(o).map(([k, n]) => `${k} ×${n}`).join(', ');
const some = (rows) => rows.filter(([, v]) => v !== undefined && v !== '' && v !== null).map(([k, v]) => [k, String(v)]);

export const OUTCOMES = {
  posted: 'Posted a meme', not_funny: 'Nothing worth a meme', no_pictures: 'No usable pictures', none_fit: 'No picture fit',
  repeat: 'Only repeats', below_bar: 'Not funny enough', not_drawn: 'The picture came back empty', cancelled: 'Cancelled', error: 'Error',
};
const VERDICTS = {
  yes: 'Yes', dull: 'No: dull', unclear: 'No: hard to follow', too_short: 'No: too little talk', only_memes: 'No: only about memes or the bot', off_limits: 'No: not a joking matter',
};

export const STYLES = { find: 'Find existing memes', caption: 'Caption classic templates', draw: 'Draw new pictures' };

export function checkRows(c) {
  const t = c.ms ?? {};
  return some([
    ['Started by', c.trigger === 'now' ? '/memes now' : 'Automatic check'],
    ['Result', OUTCOMES[c.outcome] ?? c.outcome],
    ['Error', c.error],
    ['Talk it had to go on', c.lines && `${c.lines} lines, ${c.words} words`],
    ['Style', STYLES[c.style]],
    ['Shortest time between memes', c.gapMs === undefined ? undefined : `${c.gapMs / 60000} min`],
    ['Game', c.game],
    ['Worth a meme?', VERDICTS[c.verdict] ?? c.verdict],
    ...(c.searches ?? []).map((s) => [`Search: ${s.phrase}`, s.error ? `failed: ${s.error}` : `${s.found} found${s.down ? `; engines down: ${s.down}` : ''}`]),
    ['Filtered out', counts(c.skipped)],
    ['Left to try', c.shortlisted],
    ['Downloads that failed', counts(c.failed)],
    ...(c.candidates ?? []).map((p, i) => [`Picture ${i + 1}`, `${p.title || 'untitled'} (${p.site})${p.score === undefined ? '' : `; funny ${p.score}/10`}${p.repeatOf ? `; rejected as a repeat of "${p.repeatOf}"` : ''}${p.picked ? '; picked' : ''}`]),
    ...(c.templates ?? []).map((p, i) => [`Idea ${i + 1}`, `${p.name}; funny ${p.score}/10${p.picked ? '; picked' : ''}`]),
    ['Funny score needed', c.minScore],
    ['Time', t.total && `${secs(t.total)} total${['idea', 'search', 'download', 'pick', 'draw'].filter((k) => t[k]).map((k) => `, ${k} ${secs(t[k])}`).join('')}`],
    ['Codex tokens', c.tokens && `${c.tokens.in} in (${c.tokens.cached} cached), ${c.tokens.out} out, ${c.tokens.calls} request${c.tokens.calls === 1 ? '' : 's'}`],
    ['Shown for context', c.context && `${c.context.earlier} earlier memes, ${c.context.liked} liked, ${c.context.disliked} disliked`],
  ]);
}

export function sessionRows({ startedAt, lastSeen, endReason, setup, numbers: { audio, delay, speech } = {}, checks = [] }) {
  const outcomes = {};
  const errors = {};
  for (const c of checks) {
    const name = OUTCOMES[c.outcome] ?? c.outcome;
    outcomes[name] = (outcomes[name] ?? 0) + 1;
    if (c.error) errors[c.error] = (errors[c.error] ?? 0) + 1;
  }
  const timed = checks.filter((c) => c.ms?.total);
  const tokens = checks.reduce((n, c) => n + (c.tokens ? c.tokens.in + c.tokens.out : 0), 0);
  const s = speech ?? {};
  return some([
    ['Length', `${Math.max(1, Math.round((lastSeen - startedAt) / 60000))} min`],
    ['Ended because', endReason],
    ['Checks', checks.length ? `${checks.length}: ${counts(outcomes)}` : speech && 'none'],
    ['Time per check', timed.length > 0 && `${secs(timed.reduce((n, c) => n + c.ms.total, 0) / timed.length)} average, ${secs(Math.max(...timed.map((c) => c.ms.total)))} worst`],
    ['Codex tokens', tokens || ''],
    ['Errors while looking', counts(errors)],
    ['Speech heard', s.seconds > 0 && `${Math.round(s.seconds)}s in ${s.clips} clips, ${s.words} words`],
    ['Speech-to-text speed', s.seconds > 0 && s.workMs > 0 && `${(s.seconds * 1000 / s.workMs).toFixed(1)}× real time`],
    ['Longest wait for speech-to-text', s.worstWaitMs !== undefined && secs(s.worstWaitMs)],
    ['Speech-to-text confidence', s.scored > 0 && `${Math.round(100 * Math.exp(s.scoreSum / s.scored))}%`],
    ['Clips with no words', s.empty],
    ['Phrases dropped as likely noise', s.rejected],
    ['Lost audio by cause', audio && counts(Object.fromEntries(Object.entries(audio.causes ?? {}).filter(([, n]) => n)))],
    ['Last lost audio', audio?.lastLostAt > 0 && `${Math.round((audio.lastLostAt - startedAt) / 1000)}s into the session`],
    ['Audio streams reset', audio?.resets],
    ['Reconnects', s.reconnects],
    ['Setup', setup && Object.entries(setup).map(([k, v]) => `${k} ${v}`).join(', ')],
  ].map(([k, v]) => [k, v === false ? '' : v]));
}
