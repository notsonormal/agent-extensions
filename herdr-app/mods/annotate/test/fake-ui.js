// Stand-ins for the Herdr app's "gpui-kit" and "gpui-base" modules, for Node tests
// of main.js. An element records its id, text, children and event handlers, and
// every other builder call (layout, colour, size) returns the element unchanged.
// It checks the popup's logic, not how the window draws it.

const HANDLERS = new Set(["on_click", "on_key_down", "on_selection_change", "on_hover"]);

function element(kind, fields = {}) {
  const node = { kind, id: null, kids: [], on: {}, ...fields };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop === "node") return target;
      if (typeof prop === "symbol" || prop === "then") return undefined;
      if (prop === "id") return (id) => { target.id = id; return proxy; };
      if (prop === "child") return (c) => { if (c != null) target.kids.push(c); return proxy; };
      if (prop === "children") return (cs) => { target.kids.push(...cs); return proxy; };
      if (prop === "when") return (cond, fn) => (cond ? fn(proxy) : proxy);
      if (HANDLERS.has(prop)) return (fn) => { target.on[prop] = fn; return proxy; };
      return () => proxy;
    },
  });
  return proxy;
}

export class View {}
export const div = () => element("div");
export const v_flex = () => element("v_flex");
export const h_flex = () => element("h_flex");
export const TextView = { markdown: (id, text) => element("markdown", { id, text }) };
export const Textarea = { new: () => element("textarea") };
export const TextareaState = {
  new: () => ({
    v: "",
    h: {},
    set_rows() {},
    on(event, fn) { this.h[event] = fn; },
    set_value(v) { this.v = v; },
    value() { return this.v; },
    focus() {},
  }),
};

/** The first element with this id, depth first. */
export function find(root, id) {
  const node = root?.node ?? root;
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const k of node.kids) {
    const hit = find(k, id);
    if (hit) return hit;
  }
  return null;
}

/** Every string inside an element, joined. */
export function textOf(root) {
  const node = root?.node ?? root;
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  return [node.text ?? "", ...node.kids.map(textOf)].join(" ");
}

/** A Storage like the app's localStorage. */
export class MemoryStorage {
  constructor() { this.m = new Map(); }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
}
