import { afterAll, afterEach, beforeAll } from "bun:test";
import { GlobalWindow, PropertySymbol } from "happy-dom";

const ORIGIN = "http://localhost";
// Bun's own timers stay: happy-dom's abort() drops a pending 0 ms timeout group without resetting it,
// so on the reused window every later setTimeout(fn, 0) (user-event's default delay) never fires.
const IGNORED = new Set<PropertyKey>([
  "constructor",
  "undefined",
  "NaN",
  "global",
  "globalThis",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "setImmediate",
  "clearImmediate",
  "queueMicrotask",
]);

// One window for the whole run: modules cached by the first DOM test file keep references to it.
const window = new GlobalWindow({ url: `${ORIGIN}/`, console: globalThis.console });
const descriptors: [PropertyKey, PropertyDescriptor][] = Reflect.ownKeys(window)
  .filter((key) => !IGNORED.has(key))
  .flatMap((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(window, key);
    if (!descriptor) return [];
    // Self references (window.window, self, top…) must resolve to the global object.
    const value = descriptor.value === window ? globalThis : descriptor.value;
    return [[key, "value" in descriptor ? { ...descriptor, value } : descriptor]];
  });
Reflect.set(window.document, PropertySymbol.defaultView, globalThis);
// happy-dom rejects a cancelled animation's `finished` without marking it handled (browsers do);
// without Web Animations, Fluent's motion falls back to its test-environment path.
Reflect.deleteProperty(window.Element.prototype, "animate");

let saved: Map<PropertyKey, PropertyDescriptor | undefined> | null = null;

function install() {
  if (saved) return;
  saved = new Map();
  for (const [key, descriptor] of descriptors) {
    const current = Object.getOwnPropertyDescriptor(globalThis, key);
    if (current?.value !== undefined && current.value === descriptor.value) continue;
    saved.set(key, current);
    Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
  }
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
}

async function uninstall() {
  if (!saved) return;
  await window.happyDOM.abort();
  for (const [key, previous] of saved) {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved = null;
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
}

/**
 * Registers happy-dom globals for the calling test file only and restores Bun's own globals
 * (fetch, Request, Response…) after it, so other test files in the same process are unaffected.
 * Call it before importing anything that touches the DOM, then load those modules with `await import()`.
 */
export function installDom() {
  install();
  beforeAll(install);
  afterEach(async () => {
    const { cleanup } = await import("@testing-library/react/pure");
    cleanup();
    window.happyDOM.setURL(`${ORIGIN}/`);
    window.document.body.innerHTML = "";
  });
  afterAll(uninstall);
}

/**
 * happy-dom lays nothing out; virtual lists need a viewport (`clientHeight`) and measured rows
 * (`offsetHeight`). Every element reports both heights for the calling test file.
 */
export function fakeHeights(heights: { clientHeight: number; offsetHeight: number }) {
  const prototype = window.HTMLElement.prototype;
  const originals = Object.entries(heights).map(
    ([key, px]) => [key, px, Object.getOwnPropertyDescriptor(prototype, key)] as const,
  );
  beforeAll(() => {
    for (const [key, px] of originals)
      Object.defineProperty(prototype, key, { configurable: true, get: () => px });
  });
  afterAll(() => {
    for (const [key, , original] of originals)
      if (original) Object.defineProperty(prototype, key, original);
      else Reflect.deleteProperty(prototype, key);
  });
}
