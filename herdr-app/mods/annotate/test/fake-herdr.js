// A stand-in for the Herdr app's "herdr" module, for Node tests.
// Each function calls the matching handler in globalThis.fakeHerdr, which a test sets.

const call = (name, args) => {
  const fn = globalThis.fakeHerdr?.[name];
  if (!fn) throw new Error(`fake herdr: no handler for ${name}`);
  return fn(...args);
};

export const hc = (...a) => call("hc", a);
export const exec = (...a) => call("exec", a);
export const appHome = (...a) => call("appHome", a);
export const readTextFile = (...a) => call("readTextFile", a);
// The window side, for main.js.
export const focused = (...a) => call("focused", a);
export const agents = (...a) => call("agents", a);
export const props = (...a) => call("props", a);
export const closeOverlay = (...a) => call("closeOverlay", a);
export const checking = () => false;
/** Every theme colour is its own name. */
export const theme = () => new Proxy({}, { get: (_t, k) => String(k) });

/** Make `import ... from "herdr"` load this file. Import the module under test after this. */
export async function useFakeHerdr() {
  const { registerHooks } = await import("node:module");
  const url = import.meta.url;
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier === "herdr") return { url, shortCircuit: true };
      return next(specifier, context);
    },
  });
}
