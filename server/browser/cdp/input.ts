import type { CdpSession } from "./connection.ts";
import { buttonHoldMs, doubleClickGapMs, mousePath, settleMs, wheelTicks, type Pacing } from "./human.ts";
import type { Keyboard } from "./keyboard.ts";

export type MouseButton = "left" | "right" | "middle" | "back" | "forward";

const BUTTON_BITS: Readonly<Record<MouseButton, number>> = { left: 1, right: 2, middle: 4, back: 8, forward: 16 };
const BUTTON_ORDER: readonly MouseButton[] = ["left", "right", "middle", "back", "forward"];

/** A real mouse reports half pressure while a button is down. */
const PRESSED_FORCE = 0.5;

export interface Point {
  x: number;
  y: number;
}

/**
 * Trusted mouse input in the page's viewport (CSS pixels); every event goes through Input.dispatchMouseEvent.
 * With a pacing, the pointer travels, rests and presses as a person's hand does (./human.ts).
 */
export class Mouse {
  readonly #session: CdpSession;
  readonly #keyboard: Keyboard;
  readonly #pacing: Pacing | null;
  #x = 0;
  #y = 0;
  #buttons = 0;

  constructor(session: CdpSession, keyboard: Keyboard, { pacing = null }: { pacing?: Pacing | null } = {}) {
    this.#session = session;
    this.#keyboard = keyboard;
    this.#pacing = pacing;
    if (pacing) {
      // A pointer is somewhere on the page before it is first moved, and not in its corner.
      this.#x = Math.round(200 + pacing.random() * 700);
      this.#y = Math.round(120 + pacing.random() * 400);
    }
  }

  get position(): Point {
    return { x: this.#x, y: this.#y };
  }

  #pressedButton(): MouseButton | "none" {
    return BUTTON_ORDER.find((button) => this.#buttons & BUTTON_BITS[button]) ?? "none";
  }

  /** To a point: along a person's path when paced, otherwise in `steps` straight ones. */
  async move(x: number, y: number, { steps = 1 }: { steps?: number } = {}): Promise<void> {
    if (this.#pacing) return this.#glide(x, y, this.#pacing);
    await this.#straight(x, y, steps);
  }

  async #event(x: number, y: number): Promise<void> {
    await this.#session.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      button: this.#pressedButton(),
      buttons: this.#buttons,
      modifiers: this.#keyboard.modifiers,
      pointerType: "mouse",
      ...(this.#buttons ? { force: PRESSED_FORCE } : {}),
    });
  }

  async #glide(x: number, y: number, pacing: Pacing): Promise<void> {
    for (const step of mousePath({ x: this.#x, y: this.#y }, { x, y }, pacing.random)) {
      if (step.wait > 0) await pacing.sleep(step.wait);
      await this.#event(step.x, step.y);
      this.#x = step.x;
      this.#y = step.y;
    }
    this.#x = x;
    this.#y = y;
  }

  async #straight(x: number, y: number, steps: number): Promise<void> {
    const from = { x: this.#x, y: this.#y };
    for (let step = 1; step <= steps; step++) {
      await this.#event(from.x + ((x - from.x) * step) / steps, from.y + ((y - from.y) * step) / steps);
    }
    this.#x = x;
    this.#y = y;
  }

  async down({ button = "left", clickCount = 1 }: { button?: MouseButton; clickCount?: number } = {}): Promise<void> {
    this.#buttons |= BUTTON_BITS[button];
    await this.#session.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: this.#x,
      y: this.#y,
      button,
      buttons: this.#buttons,
      clickCount,
      modifiers: this.#keyboard.modifiers,
      pointerType: "mouse",
      force: PRESSED_FORCE,
    });
  }

  async up({ button = "left", clickCount = 1 }: { button?: MouseButton; clickCount?: number } = {}): Promise<void> {
    this.#buttons &= ~BUTTON_BITS[button];
    await this.#session.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: this.#x,
      y: this.#y,
      button,
      buttons: this.#buttons,
      clickCount,
      modifiers: this.#keyboard.modifiers,
      pointerType: "mouse",
    });
  }

  /** Moves, then presses and releases `clickCount` times (a double click is two clicks counted 1 and 2). */
  async click(x: number, y: number, { button = "left", clickCount = 1 }: { button?: MouseButton; clickCount?: number } = {}): Promise<void> {
    await this.move(x, y);
    const pacing = this.#pacing;
    if (pacing) await pacing.sleep(settleMs(pacing.random));
    for (let count = 1; count <= clickCount; count++) {
      if (pacing && count > 1) await pacing.sleep(doubleClickGapMs(pacing.random));
      await this.down({ button, clickCount: count });
      if (pacing) await pacing.sleep(buttonHoldMs(pacing.random));
      await this.up({ button, clickCount: count });
    }
  }

  /** One wheel event, or when paced the flicks of a trackpad that add up to the same distance. */
  async wheel(deltaX: number, deltaY: number): Promise<void> {
    const pacing = this.#pacing;
    const ticks = pacing ? wheelTicks(deltaX, deltaY, pacing.random) : [{ deltaX, deltaY, wait: 0 }];
    for (const tick of ticks) {
      if (pacing && tick.wait > 0) await pacing.sleep(tick.wait);
      await this.#session.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: this.#x,
        y: this.#y,
        deltaX: tick.deltaX,
        deltaY: tick.deltaY,
        buttons: this.#buttons,
        modifiers: this.#keyboard.modifiers,
        pointerType: "mouse",
      });
    }
  }

  async releaseAll(): Promise<void> {
    for (const button of BUTTON_ORDER) {
      if (this.#buttons & BUTTON_BITS[button]) await this.up({ button }).catch(() => {});
    }
    this.#buttons = 0;
  }
}
