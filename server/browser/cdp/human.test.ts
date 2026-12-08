import { describe, expect, it } from "vitest";

import { viewportFor } from "../viewers/viewport.ts";
import { aimInside, baseLetter, humanInputEnabled, keyGapMs, mousePath, pointInQuad, telexKeys, wheelTicks } from "./human.ts";
import { Mouse } from "./input.ts";
import { Keyboard } from "./keyboard.ts";
import type { CdpSession } from "./connection.ts";

/** A repeatable random source (mulberry32). */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function recording() {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const slept: number[] = [];
  const session = { send: async (method: string, params: Record<string, unknown> = {}) => { sent.push({ method, params }); return {}; } } as unknown as CdpSession;
  const pacing = { random: seeded(7), sleep: async (ms: number) => { slept.push(ms); } };
  return { session, sent, slept, pacing };
}

describe("human input", () => {
  it("is on unless the environment turns it off", () => {
    expect(humanInputEnabled({})).toBe(true);
    expect(humanInputEnabled({ OMB_BROWSER_HUMAN_INPUT: "0" })).toBe(false);
    expect(humanInputEnabled({ OMB_BROWSER_HUMAN_INPUT: "off" })).toBe(false);
    expect(humanInputEnabled({ OMB_BROWSER_HUMAN_INPUT: "1" })).toBe(true);
  });

  it("aims inside an element, on whole pixels, and seldom at its middle", () => {
    const random = seeded(1);
    const quad = [100, 200, 300, 200, 300, 260, 100, 260];
    const points = Array.from({ length: 200 }, () => pointInQuad(quad, aimInside(random)));
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(140);
      expect(point.x).toBeLessThanOrEqual(260);
      expect(point.y).toBeGreaterThanOrEqual(212);
      expect(point.y).toBeLessThanOrEqual(248);
      expect(Number.isInteger(point.x) && Number.isInteger(point.y)).toBe(true);
    }
    expect(points.filter((point) => point.x === 200 && point.y === 230).length).toBeLessThan(10);
    expect(pointInQuad([10, 10, 11, 10, 11, 40, 10, 40], { fx: 0.5, fy: 0.5 })).toEqual({ x: 10.5, y: 25 });
  });

  it("moves the pointer along a path that ends on the target and takes longer for a longer reach", () => {
    const random = seeded(2);
    const time = (steps: Array<{ wait: number }>) => steps.reduce((sum, step) => sum + step.wait, 0);
    const near: number[] = [];
    const far: number[] = [];
    for (let i = 0; i < 40; i++) {
      const short = mousePath({ x: 400, y: 300 }, { x: 440, y: 310 }, random);
      const long = mousePath({ x: 50, y: 60 }, { x: 1100, y: 700 }, random);
      expect(short.at(-1)).toMatchObject({ x: 440, y: 310 });
      expect(long.at(-1)).toMatchObject({ x: 1100, y: 700 });
      expect(long.length).toBeGreaterThan(12);
      // Not a straight line: some step is off the chord.
      expect(long.some((step) => Math.abs((step.x - 50) * 640 - (step.y - 60) * 1050) / Math.hypot(1050, 640) > 3)).toBe(true);
      near.push(time(short));
      far.push(time(long));
    }
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(mean(far)).toBeGreaterThan(mean(near) * 1.8);
    expect(mousePath({ x: 5, y: 5 }, { x: 5, y: 5 }, random)).toEqual([{ x: 5, y: 5, wait: 0 }]);
  });

  it("scrolls in whole-pixel ticks that add up exactly, in either direction and on a long way", () => {
    const random = seeded(3);
    for (const [dx, dy] of [[0, 400], [0, -700], [0, 5_000], [120, 0], [0, 37], [0, 100_000], [-300, 900]] as const) {
      const ticks = wheelTicks(dx, dy, random);
      expect(ticks.reduce((sum, tick) => sum + tick.deltaX, 0)).toBe(dx);
      expect(ticks.reduce((sum, tick) => sum + tick.deltaY, 0)).toBe(dy);
      expect(ticks.every((tick) => Number.isInteger(tick.deltaX) && Number.isInteger(tick.deltaY))).toBe(true);
      expect(ticks.every((tick) => Math.sign(tick.deltaY) === Math.sign(dy) || tick.deltaY === 0)).toBe(true);
    }
    expect(wheelTicks(0, 0, random)).toEqual([]);
    expect(wheelTicks(0, 400, random).length).toBeGreaterThan(8);
    // A long way is several flicks with a breath between them.
    expect(wheelTicks(0, 5_000, random).filter((tick) => tick.wait >= 180).length).toBeGreaterThanOrEqual(4);
  });

  it("paces keys within a person's range and hurries when asked", () => {
    const random = seeded(4);
    const gaps = Array.from({ length: 500 }, () => keyGapMs("a", "b", random));
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(22);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(1_400);
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
    expect(mean(gaps)).toBeGreaterThan(80);
    expect(mean(gaps)).toBeLessThan(200);
    expect(mean(Array.from({ length: 500 }, () => keyGapMs("a", "b", random, 0.25)))).toBeLessThan(mean(gaps) / 2);
    expect(mean(Array.from({ length: 500 }, () => keyGapMs(" ", "b", random)))).toBeGreaterThan(mean(gaps) + 60);
  });

  it("knows the plain letter of a Vietnamese one", () => {
    expect(baseLetter("ệ")).toBe("e");
    expect(baseLetter("đ")).toBe("d");
    expect(baseLetter("Ư")).toBe("U");
    expect(baseLetter("a")).toBeNull();
    expect(baseLetter("😂")).toBeNull();
    expect(baseLetter("好")).toBeNull();
  });

  it("keeps the page a tall panel asks for within its screen, as a real window is", () => {
    const screen = { width: 1920, height: 937 };
    expect(viewportFor({ mode: "fill" }, { width: 600, height: 1200 }, screen)).toEqual({ width: 1280, height: 937 });
    expect(viewportFor({ mode: "fill" }, { width: 1600, height: 900 }, screen)).toEqual({ width: 1600, height: 900 });
    expect(viewportFor({ mode: "fill" }, null, screen)).toEqual({ width: 1280, height: 800 });
  });

  it("spells a Vietnamese letter in Telex keys, Shift on the letter of a capital", () => {
    const spelt = (char: string) => telexKeys(char)?.map((step) => `${step.shift ? "⇧" : ""}${step.key}=${step.text}`).join(" ");
    expect(spelt("á")).toBe("a=a s=á");
    expect(spelt("ệ")).toBe("e=e e=ê j=ệ");
    expect(spelt("ư")).toBe("u=u w=ư");
    expect(spelt("Ờ")).toBe("⇧o=O w=Ơ f=Ờ");
    expect(spelt("ẵ")).toBe("a=a w=ă x=ẵ");
    expect(spelt("đ")).toBe("d=d d=đ");
    expect(spelt("Đ")).toBe("⇧d=D d=Đ");
    expect(telexKeys("ü")).toBeNull();
    expect(telexKeys("ç")).toBeNull();
    expect(telexKeys("a")).toBeNull();
  });

  it("holds each key and composes a whole word in Telex keys when paced, closed by its space", async () => {
    const { session, sent, pacing } = recording();
    await new Keyboard(session, { mac: true, pacing }).type("Aế đ");
    expect(sent.map(({ method, params }) => `${method.replace("Input.", "")}:${params.type ?? ""}:${params.key ?? params.text ?? ""}:${params.windowsVirtualKeyCode ?? ""}:${params.code ?? ""}:${params.modifiers ?? ""}`)).toEqual([
      "dispatchKeyEvent:rawKeyDown:Shift:16:ShiftLeft:8",
      "dispatchKeyEvent:rawKeyDown:A:229:KeyA:8",
      "imeSetComposition::A:::",
      "dispatchKeyEvent:keyUp:A:65:KeyA:8",
      "dispatchKeyEvent:keyUp:Shift:16:ShiftLeft:0",
      "dispatchKeyEvent:rawKeyDown:e:229:KeyE:0",
      "imeSetComposition::Ae:::",
      "dispatchKeyEvent:keyUp:e:69:KeyE:0",
      "dispatchKeyEvent:rawKeyDown:e:229:KeyE:0",
      "imeSetComposition::Aê:::",
      "dispatchKeyEvent:keyUp:e:69:KeyE:0",
      "dispatchKeyEvent:rawKeyDown:s:229:KeyS:0",
      "imeSetComposition::Aế:::",
      "dispatchKeyEvent:keyUp:s:83:KeyS:0",
      // The space closes the word: it commits word and space in one step.
      "dispatchKeyEvent:rawKeyDown: :229:Space:0",
      "insertText::Aế :::",
      "dispatchKeyEvent:keyUp: :32:Space:0",
      // The last word has nothing after it, so it is committed once its last key is up.
      "dispatchKeyEvent:rawKeyDown:d:229:KeyD:0",
      "imeSetComposition::d:::",
      "dispatchKeyEvent:keyUp:d:68:KeyD:0",
      "dispatchKeyEvent:rawKeyDown:d:229:KeyD:0",
      "imeSetComposition::đ:::",
      "dispatchKeyEvent:keyUp:d:68:KeyD:0",
      "insertText::đ:::",
    ]);
  });

  it("types a text without Vietnamese letters on plain keys, and one without pacing with no composition", async () => {
    const paced = recording();
    await new Keyboard(paced.session, { mac: true, pacing: paced.pacing }).type("xe");
    expect(paced.sent.map(({ params }) => `${params.type}:${params.windowsVirtualKeyCode}`)).toEqual(["keyDown:88", "keyUp:88", "keyDown:69", "keyUp:69"]);
    const { session, sent, slept, pacing } = recording();
    await new Keyboard(session, { mac: true, pacing }).type("đi");
    expect(sent.some(({ method }) => method === "Input.imeSetComposition")).toBe(true);
    expect(slept.every((ms) => ms >= 20)).toBe(true);
  });

  it("sends a click as a reach, a rest and a held press when paced, and at once when not", async () => {
    const paced = recording();
    const keyboard = new Keyboard(paced.session, { mac: true, pacing: paced.pacing });
    const mouse = new Mouse(paced.session, keyboard, { pacing: paced.pacing });
    await mouse.click(900, 500);
    const types = paced.sent.map(({ params }) => params.type);
    expect(types.slice(-2)).toEqual(["mousePressed", "mouseReleased"]);
    expect(types.filter((type) => type === "mouseMoved").length).toBeGreaterThan(5);
    expect(paced.sent.at(-3)!.params).toMatchObject({ type: "mouseMoved", x: 900, y: 500 });
    expect(paced.slept.at(-1)).toBeGreaterThanOrEqual(50);
    expect(mouse.position).toEqual({ x: 900, y: 500 });

    const plain = recording();
    await new Mouse(plain.session, new Keyboard(plain.session, { mac: true })).click(900, 500);
    expect(plain.sent.map(({ params }) => params.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    await new Mouse(plain.session, new Keyboard(plain.session, { mac: true })).wheel(0, 400);
    expect(plain.sent.at(-1)!.params).toMatchObject({ type: "mouseWheel", deltaY: 400 });
  });
});
