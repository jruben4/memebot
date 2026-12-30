// Keeps connections to Discord open between commands. Discord gives up on a
// command after 3 seconds, and on a slow line opening a connection can take that
// long by itself.
import { Agent } from 'undici';

const PING_MS = 25000;

export const openAgent = () => new Agent({ keepAliveTimeout: 120000, keepAliveMaxTimeout: 120000 });

/** Two, so one is free while the other is busy, such as sending a meme. */
export function keepOpen(ping, every = PING_MS) {
  const both = () => Promise.allSettled([ping(), ping()]);
  both();
  const timer = setInterval(both, every);
  timer.unref();
  return () => clearInterval(timer);
}

/** One line for the log. Discord's own error is long and holds the command's key. */
export const lateBy = (createdAt, now = Date.now()) => `Discord gave up on a command because my answer took ${((now - createdAt) / 1000).toFixed(1)}s and the limit is 3s. The connection to Discord is slow.`;
