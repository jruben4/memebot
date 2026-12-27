// Going back to a call after a crash. A normal stop clears the note, so only a crash leaves one behind.
export const FRESH_MS = 10 * 60 * 1000; // after longer than this, people have moved on
const HOUR = 60 * 60 * 1000;
export const MOST = 3; // per hour, so a bot that keeps crashing doesn't keep coming back

/** note: { voiceId, channelId, seen, rejoins: [times] }. Resolves to 'yes', 'too late' or 'too many'. */
export function decide(note, now = Date.now()) {
  if (now - note.seen > FRESH_MS) return 'too late';
  return lately(note, now).length >= MOST ? 'too many' : 'yes';
}

export const lately = (note, now = Date.now()) => (note.rejoins ?? []).filter((at) => now - at < HOUR);
