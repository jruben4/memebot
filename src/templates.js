// Classic meme templates: what each is for and where its text goes. The pictures
// aren't part of this project. Each is downloaded from the memegen project the
// first time it's used, then kept in the data folder.
// Text positions are adapted from memegen, (c) 2020 Jace Browning, MIT License.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { download, imageType } from './images.js';

const FROM = 'https://raw.githubusercontent.com/jacebrowning/memegen/c435ac45c7ea0f275b91f3a0863d73f86616109e/templates';
const top = [0.02, 0.01, 0.96, 0.2, 'white'];
const bottom = [0.02, 0.79, 0.96, 0.2, 'white'];

// boxes: [left, top, width, height, color, angle], as fractions of the picture
export const TEMPLATES = {
  pooh: { name: 'Tuxedo Winnie the Pooh', file: 'png', use: 'the plain way to do something, then the absurdly fancy way to say or do the same thing', slots: ['plain way', 'fancy way'], boxes: [[0.51, 0.02, 0.47, 0.46, 'black'], [0.51, 0.52, 0.47, 0.46, 'black']] },
  ds: { name: 'Two Buttons', file: 'jpg', use: 'sweating over two choices that contradict each other', slots: ['choice (max 4 words)', 'choice (max 4 words)', 'who is sweating'], boxes: [[0.09, 0.1, 0.33, 0.1, 'black', 12.5], [0.45, 0.065, 0.26, 0.095, 'black', 10.5], [0.04, 0.82, 0.92, 0.15, 'white']] },
  db: { name: 'Distracted Boyfriend', file: 'jpg', use: 'someone drops what they should care about for a tempting new thing', slots: ['the tempting thing (max 3 words)', 'who is distracted (max 3 words)', 'what they should care about (max 3 words)'], boxes: [[0.1, 0.66, 0.36, 0.16, 'white'], [0.5, 0.38, 0.27, 0.15, 'white'], [0.72, 0.62, 0.27, 0.15, 'white']] },
  gru: { name: "Gru's Plan", file: 'jpg', use: 'a plan with an obvious flaw noticed too late; slots 3 and 4 are the same words', slots: ['step one', 'step two', 'the thing that goes wrong', 'exactly the same as slot 3'], boxes: [[0.285, 0.12, 0.195, 0.33, 'black'], [0.785, 0.12, 0.195, 0.33, 'black'], [0.285, 0.62, 0.195, 0.33, 'black'], [0.785, 0.62, 0.195, 0.33, 'black']] },
  gb: { name: 'Galaxy Brain', file: 'jpg', use: 'four ideas, each dumber than the last but treated as smarter', slots: ['normal idea', 'odd idea', 'bad idea', 'gloriously stupid idea'], boxes: [[0.01, 0.01, 0.47, 0.225, 'black'], [0.01, 0.262, 0.47, 0.225, 'black'], [0.01, 0.515, 0.47, 0.21, 'black'], [0.01, 0.75, 0.47, 0.235, 'black']] },
  same: { name: "They're the Same Picture", file: 'jpg', use: 'two things that are supposed to be different but are not', slots: ['one thing', 'other thing', 'who thinks so'], boxes: [[0.1, 0.05, 0.33, 0.28, 'black', -8], [0.57, 0.1, 0.4, 0.28, 'black', 8], [0.3, 0.76, 0.6, 0.12, 'white']] },
  exit: { name: 'Left Exit 12 Off Ramp', file: 'png', use: 'swerving away from the sensible option at the last second', slots: ['sensible option (max 4 words)', 'what they swerve to (max 4 words)', 'who is swerving'], boxes: [[0.235, 0.14, 0.16, 0.24, 'white'], [0.525, 0.14, 0.235, 0.24, 'white'], [0.3, 0.86, 0.6, 0.12, 'white']] },
  'panik-kalm-panik': { name: 'Panik Kalm Panik', file: 'png', use: 'a scare, a relief, then a worse scare', slots: ['scare', 'relief', 'worse scare'], boxes: [[0.02, 0.02, 0.44, 0.3, 'black'], [0.02, 0.36, 0.44, 0.3, 'black'], [0.02, 0.7, 0.44, 0.28, 'black']] },
  balloon: { name: 'Running Away Balloon', file: 'jpg', use: 'something holds a person back from the thing they want', slots: ['what they want (max 3 words)', 'the same as slot 1', 'what holds them back (max 4 words)'], boxes: [[0.63, 0.09, 0.35, 0.2, 'black'], [0.79, 0.58, 0.2, 0.18, 'black'], [0.01, 0.7, 0.27, 0.22, 'black']] },
  bike: { name: 'Bike Fall', file: 'jpg', use: 'someone causes their own problem and blames something else', slots: ['who is riding', 'what they do to themselves', 'who or what they blame'], boxes: [[0.53, 0.06, 0.38, 0.2, 'black'], [0.08, 0.41, 0.36, 0.2, 'black'], [0.07, 0.82, 0.48, 0.14, 'black']] },
  boardroom: { name: 'Boardroom Meeting Suggestion', file: 'jpg', use: 'two silly ideas are welcomed and the one sensible idea gets thrown out of the window', slots: ['the question', 'silly idea (max 2 words)', 'silly idea (max 2 words)', 'sensible idea (max 4 words)'], boxes: [[0.28, 0.015, 0.63, 0.075, 'black'], [0.03, 0.378, 0.21, 0.05, 'black'], [0.325, 0.385, 0.165, 0.05, 'black'], [0.6, 0.39, 0.29, 0.08, 'black']] },
  'buff-doge': { name: 'Buff Doge vs. Cheems', file: 'jpg', use: 'how impressive something was before against how pathetic it is now', slots: ['strong one', 'weak one', 'what the strong one says', 'what the weak one says'], boxes: [[0.02, 0.01, 0.46, 0.1, 'black'], [0.52, 0.01, 0.46, 0.1, 'black'], [0.02, 0.75, 0.46, 0.23, 'black'], [0.52, 0.75, 0.46, 0.23, 'black']] },
  clown: { name: 'Putting on Clown Makeup', file: 'jpg', use: 'someone talks themselves step by step into looking like a fool', slots: ['first excuse', 'second excuse', 'third excuse', 'final delusion'], boxes: [[0.02, 0.02, 0.5, 0.21, 'black'], [0.02, 0.27, 0.5, 0.21, 'black'], [0.02, 0.52, 0.5, 0.21, 'black'], [0.02, 0.77, 0.5, 0.21, 'black']] },
  handshake: { name: 'Epic Handshake', file: 'jpg', use: 'two opposites that agree on exactly one thing', slots: ['one side (max 4 words)', 'other side (max 4 words)', 'what they agree on'], boxes: [[0.02, 0.45, 0.4, 0.3, 'white'], [0.45, 0.48, 0.4, 0.3, 'white'], [0.1, 0.03, 0.8, 0.17, 'white']] },
  'woman-cat': { name: 'Woman Yelling at a Cat', file: 'jpg', use: 'a furious accusation against a calm, clueless or smug answer', slots: ['accusation', 'calm answer'], boxes: [[0.01, 0.01, 0.48, 0.2, 'black'], [0.51, 0.01, 0.48, 0.2, 'black']] },
  fine: { name: 'This Is Fine', file: 'png', use: 'pretending everything is okay in the middle of a disaster', slots: ['the disaster', 'the denial'], boxes: [top, bottom] },
  rollsafe: { name: 'Roll Safe', file: 'jpg', use: 'terrible logic presented as clever', slots: ["you can't have the problem", "if you do this ridiculous thing"], boxes: [[0.02, 0.01, 0.96, 0.22, 'white'], [0.02, 0.76, 0.96, 0.23, 'white']] },
  pigeon: { name: 'Is This a Pigeon?', file: 'jpg', use: 'someone confidently mistakes one thing for another', slots: ['who (max 3 words)', 'what it really is (max 4 words)', 'Is this ...?'], boxes: [[0.1, 0.01, 0.42, 0.17, 'white'], [0.62, 0.28, 0.36, 0.16, 'white'], [0.02, 0.8, 0.96, 0.18, 'white']] },
  pikachu: { name: 'Surprised Pikachu', file: 'jpg', use: 'shock at the completely predictable result of their own choice', slots: ['what they did', 'the obvious result', 'who is shocked, or leave empty'], boxes: [[0.03, 0.015, 0.94, 0.12, 'black'], [0.03, 0.145, 0.94, 0.12, 'black'], [0.03, 0.275, 0.94, 0.11, 'black']] },
  spiderman: { name: 'Spider-Man Pointing at Spider-Man', file: 'jpg', use: 'two people equally guilty of the same thing accuse each other', slots: ['one of them', 'the other'], boxes: [[0.02, 0.01, 0.55, 0.17, 'white'], [0.43, 0.81, 0.55, 0.17, 'white']] },
  spongebob: { name: 'Mocking SpongeBob', file: 'jpg', use: 'repeating a silly claim back in a mocking tone; write slot 2 in aLtErNaTiNg CaPs', slots: ['the claim', 'the claim mocked'], boxes: [top, bottom] },
  harold: { name: 'Hide the Pain Harold', file: 'jpg', use: 'smiling through quiet suffering', slots: ['what they say', 'what is really happening'], boxes: [top, bottom] },
  home: { name: 'We Have Food at Home', file: 'jpg', use: 'wanting something good and getting a sad version of it instead', slots: ['Can we get ...?', 'We have ... at home', '... at home: then a short description of the sad version'], boxes: [[0.04, 0.02, 0.92, 0.13, 'black'], [0.04, 0.18, 0.92, 0.13, 'black'], [0.04, 0.34, 0.92, 0.2, 'black']] },
  stonks: { name: 'Stonks', file: 'png', use: 'being proud of a terrible decision as if it were profit', slots: ['the terrible decision', 'a one-word misspelled boast, like Stonks'], boxes: [top, bottom] },
  fry: { name: 'Futurama Fry', file: 'png', use: 'suspicion between two explanations', slots: ['Not sure if ...', 'or ...'], boxes: [top, bottom] },
  bihw: { name: "It Ain't Much, But It's Honest Work", file: 'jpg', use: 'modest pride in a tiny contribution', slots: ['the tiny contribution', "It ain't much, but it's honest work"], boxes: [top, bottom] },
  buzz: { name: 'X, X Everywhere', file: 'jpg', use: 'something annoying is absolutely everywhere', slots: ['the thing', 'the thing, everywhere'], boxes: [top, bottom] },
  'math-lady': { name: 'Confused Math Lady', file: 'jpg', use: 'trying to work out something that makes no sense', slots: ['the baffling thing', 'more of it, or leave empty'], boxes: [top, bottom] },
  headaches: { name: 'Types of Headaches', file: 'png', use: 'one thing is the worst headache of all', slots: ['the worst headache'], boxes: [[0.49, 0.6, 0.49, 0.12, 'black']] },
  cmm: { name: 'Change My Mind', file: 'png', use: 'a stubborn, funny opinion someone is defending', slots: ['the opinion'], boxes: [[0.37, 0.42, 0.42, 0.24, 'black', -21]] },
  astronaut: { name: 'Always Has Been', file: 'png', use: 'someone realizes a thing was true the whole time', slots: ["Wait, it's all ...?", 'Always has been'], boxes: [[0.3, 0.12, 0.42, 0.22, 'white'], [0.68, 0.8, 0.31, 0.18, 'white']] },
  right: { name: 'Change the World For the Better', file: 'png', use: 'a worrying pause after someone assumes the best', slots: ['the announcement', 'the hopeful assumption, ending in "right?"', 'leave empty', 'right?'], boxes: [[0.01, 0.35, 0.48, 0.14, 'white'], [0.51, 0.35, 0.48, 0.14, 'white'], [0.01, 0.85, 0.48, 0.14, 'white'], [0.51, 0.85, 0.48, 0.14, 'white']] },
  uno: { name: 'UNO Draw 25', file: 'jpg', use: 'someone would rather suffer than do one simple thing', slots: ['the simple thing', 'who refuses'], boxes: [[0.14, 0.27, 0.29, 0.24, 'black'], [0.51, 0.01, 0.48, 0.14, 'white']] },
  reaper: { name: 'Grim Reaper Knocking on Doors', file: 'jpg', use: 'something ruins one thing after another and picks its next victim', slots: ['first victim (max 2 words)', 'second victim (max 2 words)', 'what does the ruining (max 3 words)', 'next victim (max 2 words)'], boxes: [[0.02, 0.27, 0.23, 0.2, 'white'], [0.27, 0.27, 0.23, 0.2, 'white'], [0.42, 0.6, 0.36, 0.2, 'white'], [0.68, 0.24, 0.25, 0.2, 'white']] },
  drowning: { name: 'Drowning High Five', file: 'png', use: 'someone needs help and gets useless encouragement instead', slots: ['who needs help (max 4 words)', 'who arrives (max 3 words)', 'the useless help (max 4 words)'], boxes: [[0.03, 0.3, 0.45, 0.18, 'white'], [0.52, 0.12, 0.27, 0.2, 'white'], [0.03, 0.78, 0.45, 0.18, 'white']] },
  trade: { name: 'Trade Offer', file: 'jpg', use: 'a hilariously unfair deal', slots: ['what I receive', 'what you receive'], boxes: [[0.02, 0.23, 0.46, 0.18, 'white'], [0.52, 0.23, 0.46, 0.18, 'white']] },
  regret: { name: 'I Immediately Regret This Decision', file: 'jpg', use: 'instant regret', slots: ['the decision', 'I immediately regret this decision'], boxes: [top, bottom] },
  'fellow-kids': { name: 'How Do You Do, Fellow Kids?', file: 'jpg', use: 'badly pretending to belong', slots: ['who is pretending', 'How do you do, fellow ...?'], boxes: [top, bottom] },
  tried: { name: 'At Least You Tried', file: 'jpg', use: 'gentle pity for a hopeless effort', slots: ['the hopeless effort', 'the comfort'], boxes: [top, bottom] },
  trophy: { name: "This Is Where I'd Put My Trophy", file: 'jpg', use: 'bitter about never getting something', slots: ["This is where I'd put my ...", 'If I had one!'], boxes: [[0.02, 0.01, 0.96, 0.16, 'white'], [0.02, 0.83, 0.96, 0.16, 'white']] },
  'tap-sign': { name: "Don't Make Me Tap the Sign", file: 'jpg', use: 'a rule everyone keeps ignoring', slots: ['the rule'], boxes: [[0.16, 0.615, 0.7, 0.14, 'black']] },
  gandalf: { name: 'Confused Gandalf', file: 'jpg', use: 'being lost in a place or topic they should know', slots: ['the situation', 'I have no memory of this place, or a twist on it'], boxes: [top, bottom] },
  midwit: { name: 'Midwit', file: 'jpg', use: 'the fool and the genius agree on the simple answer while the person in the middle overthinks it', slots: ['simple answer', 'overcomplicated answer', 'the same simple answer'], boxes: [[0.01, 0.42, 0.33, 0.15, 'black'], [0.08, 0.005, 0.84, 0.115, 'black'], [0.67, 0.33, 0.32, 0.15, 'black']] },
  bus: { name: 'Two Guys on a Bus', file: 'jpg', use: 'two people in the same situation, one miserable and one delighted', slots: ['the miserable view', 'the delighted view'], boxes: [[0.01, 0.2, 0.36, 0.3, 'white'], [0.48, 0.1, 0.5, 0.3, 'white']] },
  tdk: { name: "They Don't Know", file: 'png', use: 'someone alone and proud of something nobody else cares about', slots: ["They don't know ..."], boxes: [[0.3, 0.01, 0.68, 0.19, 'black']] },
};

/** The template's picture, from the data folder or downloaded into it. */
export async function templatePicture(id, dir, { signal, get = download } = {}) {
  const { file } = TEMPLATES[id];
  const saved = join(dir, `${id}.${file}`);
  if (existsSync(saved)) {
    const data = readFileSync(saved);
    if (imageType(data)) return data;
  }
  const { data } = await get(`${FROM}/${id}/default.${file}`, { signal });
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${saved}.new`, data);
  renameSync(`${saved}.new`, saved);
  return data;
}
