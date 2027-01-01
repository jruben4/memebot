// "Memebot: status", "Memebot: now" and "Memebot: stop", said out loud.

// What Whisper tends to write for "memebot"
const NAME = '(?:me+mes?|meem|mean|mem|mim)[\\s-]?(?:bot|bots|bought)';
const PAUSE = new RegExp(`\\b(${NAME})\\s*[.,:;!?…–—-]+\\s*`, 'g');
const COMMAND = new RegExp(`^(?:(?:hey|ok|okay|yo|oh|um|uh|alright|all right)[\\s,]+)*${NAME},? (?:(status)(?: report| update)?|(?:give us a |meme )?(now)|(stop)(?: listening| now)?)(?:,? please)?$`);

/** 'status', 'now', 'stop' or ''. It has to be a sentence of its own, so talking about the bot doesn't set it off. */
export function spokenCommand(text) {
  for (const sentence of text.toLowerCase().replace(PAUSE, '$1 ').split(/[.!?;…]+/)) {
    const found = COMMAND.exec(sentence.trim());
    if (found) return found[1] ?? found[2] ?? found[3];
  }
  return '';
}
