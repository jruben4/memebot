// Which game people in the call are playing, from the "Playing ..." status Discord shows.
import { ActivityType, ApplicationFlags } from 'discord.js';

/** Whether Presence Intent is on in the Developer Portal. Asking for it while it's off gets the bot refused, so check first. */
export async function canSeeGames(token, get = fetch) {
  try {
    const answer = await get('https://discord.com/api/v10/applications/@me', {
      headers: { Authorization: `Bot ${token}` }, signal: AbortSignal.timeout(10000),
    });
    if (!answer.ok) throw new Error(`Discord answered ${answer.status}`);
    const { flags = 0 } = await answer.json();
    return Boolean(flags & (ApplicationFlags.GatewayPresence | ApplicationFlags.GatewayPresenceLimited));
  } catch (e) {
    console.error(`Could not check whether I may see games: ${e.message}`);
    return false;
  }
}

/** The game most people in the call are playing, two if it's a tie, or '' if Discord shows none. */
export function gameIn(voice, isIgnored = () => false) {
  const games = new Map(); // lower-case name -> { name, players }
  for (const member of voice.members.values()) {
    if (member.user.bot || isIgnored(member.id)) continue;
    const activity = voice.guild.presences?.cache.get(member.id)?.activities.find((a) => a.type === ActivityType.Playing);
    const name = activity?.name?.replace(/\s+/g, ' ').trim().slice(0, 60); // people can set this to anything
    if (!name) continue;
    const game = games.get(name.toLowerCase()) ?? { name, players: 0 };
    game.players++;
    games.set(name.toLowerCase(), game);
  }
  const most = Math.max(0, ...[...games.values()].map((g) => g.players));
  return [...games.values()].filter((g) => g.players === most).slice(0, 2).map((g) => g.name).join(' or ');
}
