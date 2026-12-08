// Human input on real Chrome: what a page can observe of the bot's mouse,
// keyboard and wheel when the browser is opened with `humanInput`.
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hostTimeout } from "../../testing/host-timeout.ts";
import type { CdpPage } from "./page.ts";
import { FixtureServer } from "./testing/fixtures.ts";
import { CHROME, startChrome, type RunningChrome } from "./testing/real-chrome.ts";

const suite = CHROME ? describe : describe.skip;

interface Seen {
  t: number;
  type: string;
  trusted: boolean;
  x?: number;
  y?: number;
  key?: string;
  code?: string;
  keyCode?: number;
  composing?: boolean;
  dy?: number;
  inputType?: string;
  data?: string | null;
}

const RECORDER = `<script>
  const log = [];
  const start = performance.now();
  const names = ["mousemove", "mousedown", "mouseup", "click", "dblclick", "focus", "scroll", "keydown", "keyup", "beforeinput", "input", "compositionstart", "compositionupdate", "compositionend", "wheel"];
  for (const name of names) addEventListener(name, (event) => {
    const seen = { t: performance.now() - start, type: event.type, trusted: event.isTrusted };
    if (event instanceof WheelEvent) seen.dy = event.deltaY;
    if (event instanceof MouseEvent) { seen.x = event.clientX; seen.y = event.clientY; }
    if (event instanceof KeyboardEvent) { seen.key = event.key; seen.code = event.code; seen.keyCode = event.keyCode; seen.composing = event.isComposing; }
    if (event instanceof InputEvent) { seen.inputType = event.inputType; seen.data = event.data; }
    if (event instanceof CompositionEvent) seen.data = event.data;
    log.push(seen);
    document.documentElement.dataset.log = JSON.stringify(log);
  }, true);
</script>`;

suite("human input on real Chrome", () => {
  let fx: FixtureServer;
  let run: RunningChrome;
  let page: CdpPage;
  let pages = 0;

  beforeAll(async () => {
    fx = await FixtureServer.start();
    run = await startChrome("human", { browser: { humanInput: true } });
    page = await run.browser.waitForPage();
  }, hostTimeout(180_000));

  afterAll(async () => {
    await run?.close();
    await fx?.close();
  });

  async function open(html: string): Promise<void> {
    await page.navigate(fx.page(`/h${++pages}`, `<!doctype html><meta charset="utf-8"><title>h${pages}</title>${RECORDER}${html}`));
  }

  const seen = async (): Promise<Seen[]> => JSON.parse((await page.evaluate(`document.documentElement.dataset.log ?? "[]"`)) as string) as Seen[];
  const of = (events: Seen[], ...types: string[]) => events.filter((event) => types.includes(event.type));

  it("reaches a button along a path, rests, and holds the button down, away from its exact middle", async () => {
    await open(`<button id="b" style="position:absolute;left:700px;top:420px;width:200px;height:60px">Go</button>`);
    const points: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 6; i++) points.push(await page.click({ selector: "#b" }));
    const events = await seen();
    expect(events.every((event) => event.trusted)).toBe(true);
    expect(of(events, "click")).toHaveLength(6);
    // Inside the button, on whole pixels, and not the same point each time.
    for (const point of points) {
      expect(point.x).toBeGreaterThan(710);
      expect(point.x).toBeLessThan(890);
      expect(point.y).toBeGreaterThan(425);
      expect(point.y).toBeLessThan(475);
      expect(Number.isInteger(point.x) && Number.isInteger(point.y)).toBe(true);
    }
    expect(new Set(points.map((point) => `${point.x},${point.y}`)).size).toBeGreaterThan(3);
    // The first reach is a path of many moves that takes time.
    const firstDown = events.findIndex((event) => event.type === "mousedown");
    const reach = events.slice(0, firstDown).filter((event) => event.type === "mousemove");
    expect(reach.length).toBeGreaterThan(8);
    expect(reach.at(-1)!.t - reach[0]!.t).toBeGreaterThan(100);
    // The button is held, after the pointer has rested on it.
    const downs = of(events, "mousedown");
    const ups = of(events, "mouseup");
    downs.forEach((down, i) => {
      const held = ups[i]!.t - down.t;
      expect(held).toBeGreaterThan(40);
      expect(held).toBeLessThan(400);
    });
    expect(downs[0]!.t - reach.at(-1)!.t).toBeGreaterThan(35);
  }, hostTimeout(60_000));

  it("types with keys that stay down and follow each other at a person's pace", async () => {
    await open(`<input id="i" style="width:400px">`);
    await page.type({ selector: "#i" }, "Xe dep qua, nhin me ghe!");
    const events = await seen();
    expect(await page.evaluate(`document.getElementById("i").value`)).toBe("Xe dep qua, nhin me ghe!");
    const downs = of(events, "keydown").filter((event) => event.key !== "Shift");
    const ups = of(events, "keyup").filter((event) => event.key !== "Shift");
    expect(downs).toHaveLength(24);
    // Keys may overlap, so a key's release is the first one of its own code after it went down.
    const holds = downs.map((down) => ups.find((up) => up.code === down.code && up.t > down.t)!.t - down.t);
    const gaps = downs.slice(1).map((down, i) => down.t - downs[i]!.t);
    expect(Math.min(...holds)).toBeGreaterThan(30);
    expect(Math.min(...gaps)).toBeGreaterThan(8);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeGreaterThan(40);
    console.log("typing", JSON.stringify({ holds: holds.map(Math.round), gaps: gaps.map(Math.round) }));
  }, hostTimeout(60_000));

  it("composes Vietnamese letters on their plain key, in a field, a text area and an editable block", async () => {
    await open(`<input id="i"><textarea id="t"></textarea><div id="c" contenteditable style="min-height:30px;border:1px solid"></div>`);
    await page.type({ selector: "#i" }, "đẹp quá");
    await page.type({ selector: "#t" }, "xế xịn ghê");
    await page.type({ selector: "#c" }, "mê quá trời");
    expect(await page.evaluate(`document.getElementById("i").value`)).toBe("đẹp quá");
    expect(await page.evaluate(`document.getElementById("t").value`)).toBe("xế xịn ghê");
    expect(await page.evaluate(`document.getElementById("c").textContent`)).toBe("mê quá trời");
    const events = await seen();
    console.log("compose", JSON.stringify(events.slice(0, 14).map((event) => `${event.type}:${event.key ?? event.data ?? ""}:${event.code ?? event.inputType ?? ""}:${event.keyCode ?? ""}`)));
    // A field already on screen is reached without the wheel.
    expect(of(events, "wheel")).toHaveLength(0);
    const firstDown = of(events, "keydown")[0]!;
    expect(firstDown).toMatchObject({ code: "KeyD", keyCode: 229, trusted: true });
    expect(of(events, "compositionstart").length).toBeGreaterThan(0);
    // "đẹp" is d d, e j, p on a Telex keyboard: five keys for three letters.
    const first = events.slice(0, events.findIndex((event) => event.type === "keydown" && event.code === "KeyQ"));
    expect(of(first, "keydown").map((event) => event.code)).toEqual(["KeyD", "KeyD", "KeyE", "KeyJ", "KeyP", "Space"]);
    console.log("composition trust", JSON.stringify(of(events, "compositionstart", "compositionupdate", "compositionend", "beforeinput", "input").slice(0, 12).map((event) => `${event.type}:${event.data}:${event.trusted}`)));
  }, hostTimeout(60_000));

  it("keeps a whole word open, marked letters or not, and closes it with the space after it, as the macOS Telex keyboard does", async () => {
    await open(`<textarea id="t" style="width:400px"></textarea>`);
    await page.type({ selector: "#t" }, "Là sao ? ưng ghê");
    expect(await page.evaluate(`document.getElementById("t").value`)).toBe("Là sao ? ưng ghê");
    const events = await seen();
    const downs = of(events, "keydown").filter((event) => event.key !== "Shift");
    // L a f space, s a o space: every key of a word and the space that closes it are the input method's.
    expect(downs.slice(0, 8).map((event) => `${event.key}:${event.keyCode}`)).toEqual(["L:229", "a:229", "f:229", " :229", "s:229", "a:229", "o:229", " :229"]);
    // The mark and the space typed on their own are plain keys.
    expect(downs.slice(8, 10).map((event) => `${event.key}:${event.keyCode}`)).toEqual(["?:191", " :32"]);
    // One composition per word: "Là ", "sao ", "ưng ", and "ghê" closed with nothing after it.
    expect(of(events, "compositionstart")).toHaveLength(4);
    expect(of(events, "compositionend").map((event) => event.data)).toEqual(["Là ", "sao ", "ưng ", "ghê"]);
    expect(of(events, "compositionupdate").map((event) => event.data).slice(0, 4)).toEqual(["L", "La", "Là", "Là "]);
    console.log("word", JSON.stringify(events.filter((event) => event.type !== "mousemove").slice(0, 40).map((event) => `${event.type}:${event.key ?? event.data ?? ""}:${event.inputType ?? event.keyCode ?? ""}:${event.trusted ? 1 : 0}`)));
  }, hostTimeout(60_000));

  it("closes a word with the mark typed straight after it, then types the space as a plain key, as the macOS Telex keyboard does", async () => {
    await open(`<textarea id="t" style="width:400px"></textarea>`);
    await page.type({ selector: "#t" }, "đẹp, quá!\n");
    expect(await page.evaluate(`document.getElementById("t").value`)).toBe("đẹp, quá!\n");
    const events = await seen();
    const downs = of(events, "keydown");
    // The person's own sample: d d e j p , are the input method's keys, the space after the comma is not; Shift goes down inside the open word.
    expect(downs.map((event) => `${event.key}:${event.code}:${event.keyCode}`)).toEqual([
      "d:KeyD:229", "d:KeyD:229", "e:KeyE:229", "j:KeyJ:229", "p:KeyP:229", ",:Comma:229", " :Space:32",
      "q:KeyQ:229", "u:KeyU:229", "a:KeyA:229", "s:KeyS:229", "Shift:ShiftLeft:16", "!:Digit1:229", "Enter:Enter:13",
    ]);
    expect(downs.find((event) => event.key === "Shift")).toMatchObject({ composing: true });
    expect(downs.find((event) => event.key === "Enter")).toMatchObject({ composing: false });
    expect(of(events, "compositionstart")).toHaveLength(2);
    expect(of(events, "compositionend").map((event) => event.data)).toEqual(["đẹp,", "quá!"]);
    expect(of(events, "compositionupdate").map((event) => event.data)).toEqual(["d", "đ", "đe", "đẹ", "đẹp", "đẹp,", "q", "qu", "qua", "quá", "quá!"]);
    const inputs = of(events, "input").map((event) => event.inputType);
    expect(inputs.filter((type) => type === "insertCompositionText")).toHaveLength(11);
    expect(inputs.filter((type) => type !== "insertCompositionText")).toEqual(["insertText", "insertLineBreak"]);
    expect(of(events, "keyup").find((event) => event.code === "Comma")).toMatchObject({ keyCode: 188, composing: false });
  }, hostTimeout(60_000));

  it("lets the next key of a word go down before the last one is up, now and then, and never the same key twice", async () => {
    await open(`<textarea id="t" style="width:400px;height:120px"></textarea>`);
    const text = "hôm nay trời đẹp ghê luôn á mọi người ơi, xe này nhìn mê thiệt sự chứ hông đùa đâu nha";
    await page.type({ selector: "#t" }, text);
    await page.type({ selector: "#t" }, " the quick brown fox jumps over the lazy dog and runs away");
    expect(await page.evaluate(`document.getElementById("t").value`)).toBe(`${text} the quick brown fox jumps over the lazy dog and runs away`);
    // The full log of a text this long is too large to read back in one piece: only its key events are.
    const keys = JSON.parse(
      (await page.evaluate(`JSON.stringify(JSON.parse(document.documentElement.dataset.log).filter((e) => e.type === "keydown" || e.type === "keyup").map((e) => ({ type: e.type, key: e.key, code: e.code, keyCode: e.keyCode })))`)) as string,
    ) as Seen[];
    const held = new Set<string>();
    let overlaps = 0;
    let composedOverlaps = 0;
    for (const event of keys) {
      if (event.type === "keyup") {
        expect(held.has(event.code!)).toBe(true);
        held.delete(event.code!);
        continue;
      }
      // A key that is still down never goes down again, and Shift is never typed over a held key.
      expect(held.has(event.code!)).toBe(false);
      if (event.key === "Shift") expect(held.size).toBe(0);
      if (held.size > 0) {
        overlaps++;
        if (event.keyCode === 229) composedOverlaps++;
      }
      held.add(event.code!);
    }
    expect(held.size).toBe(0);
    const downs = keys.filter((event) => event.type === "keydown").length;
    console.log("rollover", JSON.stringify({ downs, overlaps, composedOverlaps }));
    expect(composedOverlaps).toBeGreaterThan(3);
    expect(overlaps - composedOverlaps).toBeGreaterThan(1);
    expect(overlaps).toBeLessThan(downs * 0.6);
  }, hostTimeout(120_000));

  it("leaves a plain text to plain keys, and commits an open word before Enter", async () => {
    await open(`<textarea id="t" style="width:400px"></textarea>`);
    await page.type({ selector: "#t" }, "xe dep");
    await page.type({ selector: "#t" }, " quá\nhông");
    expect(await page.evaluate(`document.getElementById("t").value`)).toBe("xe dep quá\nhông");
    const downs = of(await seen(), "keydown");
    expect(downs.slice(0, 6).every((event) => event.keyCode !== 229)).toBe(true);
    expect(downs.find((event) => event.key === "Enter")).toMatchObject({ keyCode: 13, composing: false });
  }, hostTimeout(60_000));

  it("fills a short text with keys and skips clearing an empty field", async () => {
    await open(`<input id="i" style="width:400px"><input id="j" value="cu" style="width:400px">`);
    await page.fill({ selector: "#i" }, "xe xinh");
    await page.fill({ selector: "#j" }, "moi");
    expect(await page.evaluate(`document.getElementById("i").value`)).toBe("xe xinh");
    expect(await page.evaluate(`document.getElementById("j").value`)).toBe("moi");
    const downs = of(await seen(), "keydown").map((event) => event.key);
    expect(downs.slice(0, 7)).toEqual(["x", "e", " ", "x", "i", "n", "h"]);
    expect(downs.slice(7)).toEqual(["Meta", "a", "Backspace", "m", "o", "i"].map((key) => (key === "Meta" && process.platform !== "darwin" ? "Control" : key)));
  }, hostTimeout(60_000));

  it("holds Shift on the first key of a capital Vietnamese letter", async () => {
    await open(`<input id="i" style="width:400px">`);
    await page.type({ selector: "#i" }, "Đà");
    expect(await page.evaluate(`document.getElementById("i").value`)).toBe("Đà");
    const keys = of(await seen(), "keydown", "keyup").map((event) => `${event.type}:${event.code}`);
    expect(keys.slice(0, 4)).toEqual(["keydown:ShiftLeft", "keydown:KeyD", "keyup:KeyD", "keyup:ShiftLeft"]);
  }, hostTimeout(60_000));

  it("clicks a field before typing into it, and keeps typing at the end of what it held", async () => {
    await open(`<input id="i" value="xe " style="width:400px"><div id="c" contenteditable style="min-height:30px;border:1px solid">xe</div>`);
    await page.type({ selector: "#i" }, "dep");
    await page.type({ selector: "#c" }, " xin");
    await page.type({ selector: "#c" }, " qua");
    expect(await page.evaluate(`document.getElementById("i").value`)).toBe("xe dep");
    expect(await page.evaluate(`document.getElementById("c").textContent`)).toBe("xe xin qua");
    const events = await seen();
    const firstKey = events.findIndex((event) => event.type === "keydown");
    const before = events.slice(0, firstKey).map((event) => event.type);
    expect(before.filter((type) => type === "mousemove").length).toBeGreaterThan(5);
    expect(before.slice(before.indexOf("mousedown"))).toEqual(expect.arrayContaining(["mousedown", "focus", "mouseup", "click"]));
    // The second field is clicked once: typing on into a focused field needs no second click.
    expect(of(events, "click")).toHaveLength(2);
    expect(events.every((event) => event.trusted)).toBe(true);
  }, hostTimeout(60_000));

  it("wheels down to a button below the fold before clicking it", async () => {
    await open(`<div style="height:2600px"></div><button id="b" style="width:200px;height:60px">Go</button><div style="height:2600px"></div>`);
    await page.click({ selector: "#b" });
    const events = await seen();
    expect(of(events, "click")).toHaveLength(1);
    const wheels = of(events, "wheel");
    expect(wheels.length).toBeGreaterThan(10);
    const travelled = wheels.reduce((sum, wheel) => sum + wheel.dy!, 0);
    expect(Math.abs(travelled - (await page.evaluate("Math.round(scrollY)") as number))).toBeLessThan(3);
    // No scroll before the first wheel: nothing jumped.
    expect(events.findIndex((event) => event.type === "scroll")).toBeGreaterThan(events.findIndex((event) => event.type === "wheel"));
    console.log("wheel into view", JSON.stringify({ wheels: wheels.length, travelled, ms: Math.round(wheels.at(-1)!.t - wheels[0]!.t) }));
  }, hostTimeout(60_000));

  it("wheels a scrolling box, pointer over it, to reach a button the box cuts off", async () => {
    await open(`<div id="box" style="height:200px;width:500px;overflow:auto;border:1px solid"><div style="height:1500px"></div><button id="b">Go</button><div style="height:900px"></div></div><div style="height:3000px"></div>`);
    await page.evaluate(`(() => { window.jumps = []; let wheelAt = -1e9; addEventListener("wheel", () => { wheelAt = performance.now(); }, true); addEventListener("scroll", (event) => { if (performance.now() - wheelAt > 500) window.jumps.push(event.target.id || "page"); }, true); })()`);
    await page.click({ selector: "#b" });
    const events = await seen();
    expect(of(events, "click")).toHaveLength(1);
    const wheels = of(events, "wheel");
    expect(wheels.length).toBeGreaterThan(10);
    for (const wheel of wheels) {
      expect(wheel.x).toBeLessThan(502);
      expect(wheel.y).toBeLessThan(210);
    }
    expect(await page.evaluate("window.jumps")).toEqual([]);
    expect(await page.evaluate("Math.round(scrollY)")).toBe(0);
    expect(await page.evaluate(`document.getElementById("box").scrollTop`)).toBeGreaterThan(1200);
  }, hostTimeout(60_000));

  it("leaves a moment between one chord and the next, and names the composing key as macOS does", async () => {
    await open(`<input id="i" value="xe" style="width:400px">`);
    await page.type({ selector: "#i" }, "a");
    await page.press("ControlOrMeta+A");
    await page.press("Backspace");
    await page.type(null, "ế");
    expect(await page.evaluate(`document.getElementById("i").value`)).toBe("ế");
    const events = await seen();
    const keys = of(events, "keydown", "keyup");
    for (let i = 1; i < keys.length; i++) {
      if (keys[i]!.type === "keydown" && keys[i - 1]!.type === "keyup") expect(keys[i]!.t - keys[i - 1]!.t).toBeGreaterThan(20);
    }
    const composing = of(events, "keydown").filter((event) => event.keyCode === 229);
    expect(composing.map((event) => event.key)).toEqual(process.platform === "darwin" ? ["e", "e", "s"] : ["Process", "Process", "Process"]);
  }, hostTimeout(60_000));

  it("scrolls in the decaying ticks of a flick that add up to the distance", async () => {
    await open(`<div style="height:6000px"></div>`);
    await page.scroll(null, 0, 700);
    await page.waitFor({ ms: 600 });
    const wheels = of(await seen(), "wheel");
    expect(wheels.length).toBeGreaterThan(10);
    expect(Math.round(wheels.reduce((sum, wheel) => sum + wheel.dy!, 0))).toBe(700);
    expect(wheels.at(-1)!.t - wheels[0]!.t).toBeGreaterThan(200);
    expect(Math.max(...wheels.map((wheel) => wheel.dy!))).toBeLessThan(120);
    expect(await page.evaluate("Math.round(scrollY)")).toBe(700);
    console.log("wheel", JSON.stringify(wheels.map((wheel) => wheel.dy)));
  }, hostTimeout(60_000));
});
