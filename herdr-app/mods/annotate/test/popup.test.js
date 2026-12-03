// node --test herdr-app/mods/annotate/test/popup.test.js
// Runs main.js (the popup) with fake UI modules, a fake sessions.js and a fake hc,
// and presses its keys and clicks its buttons through the handlers it registers.
// It checks the popup's logic. How the window draws it, and if the window passes
// the keys on, needs a person at the window.
import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

import { useFakeHerdr } from "./fake-herdr.js";
import { MemoryStorage, find, textOf } from "./fake-ui.js";

await useFakeHerdr();
const ui = new URL("./fake-ui.js", import.meta.url).href;
const sessions = new URL("./fake-sessions.js", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "gpui-kit" || specifier === "gpui-base") return { url: ui, shortCircuit: true };
    if (specifier === "./sessions.js" && context.parentURL?.endsWith("/main.js")) return { url: sessions, shortCircuit: true };
    return next(specifier, context);
  },
});
const { default: Annotate } = await import("../main.js");

const REPLIES = [
  { id: "r0", ts: "2026-12-03T18:00:00Z", text: "Newest reply.\n\nSecond paragraph." },
  { id: "r1", ts: "2026-12-03T17:00:00Z", text: "# Plan\n\nThe first step reads the file and checks it.\n\n- item one\n- item two" },
  { id: "r2", ts: "2026-12-03T16:00:00Z", text: "Oldest." },
];

/** A fresh window: fake hc and sessions, and an empty or given store. */
function setup({ replies = REPLIES, store = new MemoryStorage(), send = { code: 0, stdout: "", stderr: "" } } = {}) {
  const w = { sends: [], closed: 0, clip: null, store };
  globalThis.localStorage = store;
  globalThis.fakeSessions = {
    locate: async () => ({ machine: null, container: null, id: "t1", pid: 42 }),
    recentReplies: async () => ({ file: "/s.jsonl", name: "sess", replies }),
  };
  globalThis.fakeHerdr = {
    focused: () => ({ terminal: "t1" }),
    agents: () => [],
    props: () => ({ overlay: "ov" }),
    closeOverlay: () => { w.closed++; },
    hc: async (args) => {
      if (args[0] === "get") {
        return { code: 0, stderr: "", stdout: JSON.stringify({ state: "live", foreground: { pid: 42 }, reported: true, status: "idle" }) };
      }
      w.sends.push(args[2]);
      return send;
    },
  };
  return w;
}

/** Opens the popup and waits for it to read the replies. */
async function open() {
  const tasks = [];
  const cx = {
    focus_handle: () => ({ focus() {} }),
    timer: { after() {} },
    notify() {},
    stop_propagation() {},
    write_to_clipboard: (t) => { cx.clip = t; },
    spawn: (fn) => { tasks.push(fn(cx)); },
  };
  const p = new Annotate();
  p.init({}, cx);
  const settle = async () => { while (tasks.length) await tasks.shift(); };
  await settle();
  const root = () => p.render();
  return {
    p, cx, settle, root,
    key: async (k) => { find(root(), "annotate").on.on_key_down({ keystroke: k, key: k }, cx); await settle(); },
    /** Hovers block i (its 👍 💬 ✗ show on hover) and clicks one of them. */
    act: async (id, i) => {
      find(root(), `blk-${i}`).on.on_hover(true, cx);
      const el = find(root(), id);
      assert.ok(el?.on.on_click, `no clickable "${id}"`);
      el.on.on_click({}, cx);
      await settle();
    },
    click: async (id) => {
      const el = find(root(), id);
      assert.ok(el?.on.on_click, `no clickable "${id}"`);
      el.on.on_click({}, cx);
      await settle();
    },
  };
}

test("the picker comes first, and Enter opens the reply under the cursor", async () => {
  setup();
  const v = await open();
  assert.equal(v.p.mode, "pick");
  assert.ok(find(v.root(), "picker"));
  await v.key("down");
  await v.key("enter");
  assert.equal(v.p.mode, "browse");
  assert.equal(v.p.open, 1);
  assert.equal(find(v.root(), "picker"), null);
});

test("after a reply is open, the picker does not come back", async () => {
  setup();
  const v = await open();
  await v.click("pick-1");
  await v.key("p");
  await v.key("P");
  assert.equal(v.p.mode, "browse");
  assert.equal(find(v.root(), "pick"), null, "no Messages (P) link");
  assert.doesNotMatch(textOf(v.root()), /Messages/);
});

test("Esc in the picker opens the newest reply", async () => {
  setup();
  const v = await open();
  await v.key("down");
  await v.key("down");
  await v.key("escape");
  assert.equal(v.p.mode, "browse");
  assert.equal(v.p.open, 0);
});

test("one reply opens without a picker", async () => {
  setup({ replies: [REPLIES[0]] });
  const v = await open();
  assert.equal(v.p.mode, "browse");
  assert.equal(find(v.root(), "picker"), null);
});

test("notes are gone when the popup closes without a send", async () => {
  const w = setup();
  let v = await open();
  await v.click("pick-1");
  await v.act("ap-1", 1);
  assert.equal(v.p.notes.length, 1);
  await v.key("escape");
  assert.equal(w.closed, 1);
  assert.equal(w.store.length, 0, "nothing stored");

  v = await open();
  await v.click("pick-1");
  assert.equal(v.p.notes.length, 0);
  assert.equal(find(v.root(), "sent"), null);
});

test("opening clears notes that older versions stored", async () => {
  const store = new MemoryStorage();
  store.setItem("annotate:/s.jsonl:r1", JSON.stringify([{ id: 1, kind: "approve", block: 0, range: null }]));
  setup({ store });
  const v = await open();
  await v.click("pick-1");
  assert.equal(store.length, 0);
  assert.equal(v.p.notes.length, 0);
});

test("a comment on words inside a paragraph, sent with Send & close", async () => {
  const w = setup();
  const v = await open();
  await v.click("pick-1");
  const para = "The first step reads the file and checks it.";
  const start = para.indexOf("reads the file");
  find(v.root(), "md-1-1").on.on_selection_change({ text: "reads the file", range: { start, end: start + 14 } }, v.cx);
  await v.click("sel-co");
  v.p.ta.set_value("Which file?");
  v.p.ta.h.submit({}, v.cx); // ctrl-enter in the comment box
  await v.click("send-close");
  assert.equal(w.sends.length, 1);
  assert.equal(
    w.sends[0],
    [
      '# Annotations on pi · message 2 of 3 ("Plan")',
      "",
      "## Annotation 1 (line 3)",
      'Comment on: "reads the file"',
      "> Which file?",
      "",
      "",
    ].join("\n"),
  );
  assert.equal(w.closed, 1);
});

test("Send keeps the popup open, marks the notes sent, and a second send sends them all again", async () => {
  const w = setup();
  const v = await open();
  await v.key("escape"); // the newest reply
  await v.act("ap-0", 0);
  await v.click("send");
  assert.equal(w.closed, 0);
  assert.ok(v.p.notes.every((n) => n.sent));
  assert.match(textOf(find(v.root(), "notes")), /1 sent/);
  assert.match(w.sends[0], /^# Annotations on pi · last message\n/);

  await v.act("ap-1", 1);
  await v.key("ctrl-enter");
  assert.equal(w.sends.length, 2);
  assert.match(w.sends[1], /Annotation 1 \(line 1\)[\s\S]*Annotation 2 \(line 3\)/);
});

test("a failed send keeps the notes unsent and copies the message", async () => {
  setup({ send: { code: 3, stdout: "", stderr: JSON.stringify({ error: { kind: "not_found", message: "gone" } }) } });
  const v = await open();
  await v.key("escape");
  await v.act("ap-0", 0);
  await v.click("send");
  assert.ok(v.p.notes.every((n) => !n.sent));
  assert.match(v.cx.clip ?? "", /# Annotations on pi · last message/);
  assert.equal(v.p.status.bad, true);
});
