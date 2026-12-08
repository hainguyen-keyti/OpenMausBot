// The shape and timing of a person's hand on a mouse, a trackpad and a
// keyboard: where a click lands inside a button, the path and speed of the
// pointer on its way there, how long a button or a key stays down, the gaps
// between keys and the decay of a scroll flick. Every function is pure over
// the random source it is given, so a test can replay one.

export interface Point {
  x: number;
  y: number;
}

/** What paces input. Without one, the mouse and keyboard send their events at once. */
export interface Pacing {
  /** Uniform in [0, 1). */
  random(): number;
  sleep(ms: number): Promise<void>;
}

export const HUMAN_PACING: Pacing = {
  random: Math.random,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** OMB_BROWSER_HUMAN_INPUT=0 sends every event at once, as the driver did before. */
export function humanInputEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.OMB_BROWSER_HUMAN_INPUT?.trim().toLowerCase();
  return !(value === "0" || value === "false" || value === "off");
}

type Random = () => number;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const between = (random: Random, min: number, max: number) => min + (max - min) * random();

/** Standard normal (Box-Muller). */
export function gaussian(random: Random): number {
  const u = Math.max(random(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * random());
}

/** Median `median`, with the long right tail reaction times have. */
function logNormal(random: Random, median: number, sigma: number): number {
  return median * Math.exp(sigma * gaussian(random));
}

/** Where a click lands inside an element, as a fraction of its half-size on each axis: near the middle, rarely the middle, never the edge. */
export interface Aim {
  fx: number;
  fy: number;
}

export function aimInside(random: Random): Aim {
  return { fx: clamp(gaussian(random) * 0.22, -0.6, 0.6), fy: clamp(gaussian(random) * 0.22, -0.6, 0.6) };
}

/** The aimed point in a quad (x1,y1 … x4,y4, clockwise from the top left), on whole pixels as a mouse reports them. */
export function pointInQuad(quad: readonly number[], aim: Aim): Point {
  const center = { x: (quad[0]! + quad[2]! + quad[4]! + quad[6]!) / 4, y: (quad[1]! + quad[3]! + quad[5]! + quad[7]!) / 4 };
  const along = { x: (quad[2]! - quad[0]!) / 2, y: (quad[3]! - quad[1]!) / 2 };
  const down = { x: (quad[6]! - quad[0]!) / 2, y: (quad[7]! - quad[1]!) / 2 };
  const point = { x: center.x + along.x * aim.fx + down.x * aim.fy, y: center.y + along.y * aim.fx + down.y * aim.fy };
  const rounded = { x: Math.round(point.x), y: Math.round(point.y) };
  // A sliver thinner than a pixel keeps its exact middle: rounding could step outside it.
  return Math.abs(along.x) + Math.abs(down.x) < 2 || Math.abs(along.y) + Math.abs(down.y) < 2 ? center : rounded;
}

export interface PathStep extends Point {
  /** Milliseconds to wait before this event. */
  wait: number;
}

const FRAME_MS = 16;

function bezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

/** Slow, fast, slow: the minimum-jerk profile of a reaching hand. */
const ease = (t: number) => t * t * t * (10 - 15 * t + 6 * t * t);

function segment(from: Point, to: Point, random: Random, durationMs: number, bend: number): PathStep[] {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < 1) return [];
  const normal = { x: -dy / distance, y: dx / distance };
  const side = distance * bend;
  // A hand never draws a ruler's line: the bend has a least size, on either side.
  const first = between(random, side * 0.25, side) * (random() < 0.5 ? -1 : 1);
  const second = first * between(random, 0.2, 0.9);
  const p1 = { x: from.x + dx * 0.3 + normal.x * first, y: from.y + dy * 0.3 + normal.y * first };
  const p2 = { x: from.x + dx * 0.72 + normal.x * second, y: from.y + dy * 0.72 + normal.y * second };
  const count = Math.max(2, Math.round(durationMs / FRAME_MS));
  const steps: PathStep[] = [];
  let last = { x: Math.round(from.x), y: Math.round(from.y) };
  let waited = 0;
  for (let i = 1; i <= count; i++) {
    waited += (durationMs / count) * between(random, 0.75, 1.25);
    const at = i === count ? to : bezier(from, p1, p2, to, ease(i / count));
    const tremor = i === count ? 0 : 0.6;
    const next = { x: Math.round(at.x + gaussian(random) * tremor), y: Math.round(at.y + gaussian(random) * tremor) };
    // A mouse that has not left its pixel reports nothing.
    if (i !== count && next.x === last.x && next.y === last.y) continue;
    steps.push({ ...(i === count ? to : next), wait: Math.round(waited) });
    waited = 0;
    last = next;
  }
  return steps;
}

/**
 * The pointer's way from one point to another: a slightly bent path, slow at
 * both ends, longer for a longer reach (Fitts's law), now and then carried a
 * few pixels past the target and brought back.
 */
export function mousePath(from: Point, to: Point, random: Random): PathStep[] {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  if (distance < 1) return [{ ...to, wait: 0 }];
  const duration = clamp((140 + 115 * Math.log2(1 + distance / 30)) * between(random, 0.8, 1.3), 90, 1_100);
  if (distance > 260 && random() < 0.3) {
    const past = between(random, 4, 14);
    const over = {
      x: to.x + ((to.x - from.x) / distance) * past + gaussian(random) * 2,
      y: to.y + ((to.y - from.y) / distance) * past + gaussian(random) * 2,
    };
    const reach = segment(from, over, random, duration, 0.12);
    const back = segment(over, to, random, between(random, 90, 180), 0.2);
    if (back[0]) back[0].wait += Math.round(between(random, 40, 120));
    return [...reach, ...back, ...(back.length ? [] : [{ ...to, wait: 0 }])];
  }
  return segment(from, to, random, duration, 0.14);
}

/** How long the pointer rests on a target before the button goes down. */
export const settleMs = (random: Random) => Math.round(clamp(logNormal(random, 110, 0.45), 45, 420));

/** How long a mouse button stays down in a click. */
export const buttonHoldMs = (random: Random) => Math.round(clamp(logNormal(random, 85, 0.25), 50, 190));

/** Between the two clicks of a double click. */
export const doubleClickGapMs = (random: Random) => Math.round(between(random, 70, 150));

export interface WheelTick {
  deltaX: number;
  deltaY: number;
  wait: number;
}

const FLICK_PX = 900;
const MAX_FLICKS = 10;

function flick(deltaX: number, deltaY: number, random: Random): WheelTick[] {
  const size = Math.max(Math.abs(deltaX), Math.abs(deltaY));
  const count = clamp(Math.round(size / between(random, 14, 24)), 1, 48);
  const peak = Math.max(1, Math.round(count * between(random, 0.1, 0.22)));
  const weights: number[] = [];
  for (let i = 0; i < count; i++) {
    const shape = i < peak ? (i + 1) / peak : Math.exp((-3.2 * (i - peak)) / Math.max(1, count - peak));
    weights.push(shape * between(random, 0.85, 1.15));
  }
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const ticks: WheelTick[] = [];
  let sentX = 0;
  let sentY = 0;
  let cumulative = 0;
  let waited = 0;
  weights.forEach((weight, i) => {
    cumulative += weight;
    waited += Math.round(between(random, 12, 20));
    // Whole pixels that add up to exactly what was asked for.
    const last = i === weights.length - 1;
    const toX = last ? deltaX : Math.round((deltaX * cumulative) / total);
    const toY = last ? deltaY : Math.round((deltaY * cumulative) / total);
    if (toX === sentX && toY === sentY) return;
    ticks.push({ deltaX: toX - sentX, deltaY: toY - sentY, wait: waited });
    sentX = toX;
    sentY = toY;
    waited = 0;
  });
  return ticks;
}

/** A scroll as a trackpad sends it: flicks that start fast and die away, with a breath between them on a long way. */
export function wheelTicks(deltaX: number, deltaY: number, random: Random): WheelTick[] {
  const size = Math.max(Math.abs(deltaX), Math.abs(deltaY));
  if (size < 1) return [];
  const flicks = clamp(Math.ceil(size / FLICK_PX), 1, MAX_FLICKS);
  const shares = Array.from({ length: flicks }, () => between(random, 0.75, 1.25));
  const total = shares.reduce((sum, share) => sum + share, 0);
  const ticks: WheelTick[] = [];
  let doneX = 0;
  let doneY = 0;
  let cumulative = 0;
  shares.forEach((share, i) => {
    cumulative += share;
    const last = i === shares.length - 1;
    const toX = last ? deltaX : Math.round((deltaX * cumulative) / total);
    const toY = last ? deltaY : Math.round((deltaY * cumulative) / total);
    const part = flick(toX - doneX, toY - doneY, random);
    if (i > 0 && part[0]) part[0].wait += Math.round(between(random, 180, 520));
    ticks.push(...part);
    doneX = toX;
    doneY = toY;
  });
  return ticks;
}

/** How long a key stays down. */
export const keyHoldMs = (random: Random) => Math.round(clamp(logNormal(random, 78, 0.25), 38, 170));

/** How long a modifier is held before and after the key it changes. */
export const modifierLeadMs = (random: Random) => Math.round(between(random, 35, 120));

/** How often the next key of a word goes down while the last one is still held, as a practised typist's fingers roll over the keys. */
export const ROLLOVER_CHANCE = 0.35;

/** From a key going down to the next one following it when the two overlap: always before the first is let go. */
export const rolloverLeadMs = (holdMs: number, random: Random) => Math.max(1, Math.round(holdMs * between(random, 0.3, 0.85)));

const PAUSE_AFTER = new Set([" ", ",", ".", "!", "?", ";", ":", "\n"]);

/**
 * From one key going up to the next going down. Faster inside a word, slower
 * after a space or a mark, and now and then a longer pause to think. `pace`
 * below 1 hurries a long text so it fits the time it has.
 */
export function keyGapMs(previous: string | null, next: string, random: Random, pace = 1): number {
  let gap = logNormal(random, 95, 0.4);
  if (previous !== null && previous === next) gap *= 0.7;
  if (previous !== null && PAUSE_AFTER.has(previous)) gap += between(random, 40, 230);
  if (random() < 0.03) gap += between(random, 300, 1_000);
  return Math.round(clamp(gap, 22, 1_400) * pace);
}

/** The mean cost of one typed character, for fitting a long text into a call's time. */
export const MEAN_KEY_MS = 260;

/** The plain letter a character with marks is typed from ("ệ" from "e", "đ" from "d"), or null when it has none. */
export function baseLetter(char: string): string | null {
  if (char === "đ") return "d";
  if (char === "Đ") return "D";
  const base = char.normalize("NFD")[0];
  return base && base !== char && /^[a-z]$/i.test(base) ? base : null;
}

/** One key of a composed letter, and what the input method shows once it is down. */
export interface ComposeKey {
  key: string;
  shift: boolean;
  text: string;
}

const TELEX_SHAPE: Readonly<Record<string, "double" | "w">> = { "\u0302": "double", "\u0306": "w", "\u031b": "w" };
const TELEX_TONE: Readonly<Record<string, string>> = { "\u0301": "s", "\u0300": "f", "\u0309": "r", "\u0303": "x", "\u0323": "j" };

/**
 * The keys a Vietnamese letter is typed with on a Telex keyboard: its plain letter, then the key that
 * shapes it ("aa" for "â", "uw" for "ư", "dd" for "đ"), then the tone's key ("s f r x j"). Shift is held
 * on the letter's own key for a capital. Null for a letter Telex does not make.
 */
export function telexKeys(char: string): ComposeKey[] | null {
  if (char === "đ" || char === "Đ") {
    const upper = char === "Đ";
    return [
      { key: "d", shift: upper, text: upper ? "D" : "d" },
      { key: "d", shift: false, text: char },
    ];
  }
  const [base, ...marks] = char.normalize("NFD");
  if (!base || !marks.length || !/^[aeiouy]$/i.test(base)) return null;
  let shape = "";
  let tone = "";
  for (const mark of marks) {
    if (TELEX_SHAPE[mark] && !shape) shape = mark;
    else if (TELEX_TONE[mark] && !tone) tone = mark;
    else return null;
  }
  const lower = base.toLowerCase();
  const keys: ComposeKey[] = [{ key: lower, shift: base !== lower, text: base }];
  if (shape) keys.push({ key: TELEX_SHAPE[shape] === "double" ? lower : "w", shift: false, text: (base + shape).normalize("NFC") });
  if (tone) keys.push({ key: TELEX_TONE[tone]!, shift: false, text: char });
  return keys.at(-1)!.text === char ? keys : null;
}

/** A letter an input method takes into the word it is composing. */
export const isWordLetter = (char: string): boolean => /^[a-z]$/i.test(char) || telexKeys(char) !== null;

/** Whether a text is one a person types with the Vietnamese keyboard switched on. */
export const needsTelex = (text: string): boolean => [...text].some((char) => telexKeys(char) !== null);

/**
 * The keys of a whole word on a Telex keyboard, and what the input method shows after each. The macOS
 * input method keeps a word open from its first letter, marked or not, until a space or a mark closes it.
 */
export function telexWordKeys(word: string): ComposeKey[] {
  const keys: ComposeKey[] = [];
  let done = "";
  for (const char of word) {
    const lower = char.toLowerCase();
    for (const step of telexKeys(char) ?? [{ key: lower, shift: char !== lower, text: char }]) keys.push({ ...step, text: done + step.text });
    done += char;
  }
  return keys;
}
