// Annotate pi's replies, as Herdr Annotate (plannotator-tui `hc last`) does in
// the Herdr TUI: pick one of pi's recent replies, mark blocks or selected text
// 👍 looks good / 💬 comment / ✗ remove, and send the notes to pi as its next
// message. Opens from ctrl-shift-a (keys.json) or the palette, for the focused
// terminal.
//
// Differences from Herdr Annotate, each for a reason:
// - The picker sits in the notes panel's place, beside the preview. The popup
//   is already an overlay, and the list there leaves the preview uncovered.
// - Notes are kept per reply in localStorage, not only in memory: the popup
//   closes on Esc or a click outside, and closing it must not lose notes.
// - One 👍 or ✗ per block or selection: a user decision (feedback.js).
// - The extra status check before a send: see deliver.js.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { focused, agents, props, closeOverlay, theme, checking } from "herdr";
import { locate, recentReplies } from "./sessions.js";
import { splitBlocks, plain } from "./blocks.js";
import { KINDS, verdictOn, addNote, pending, placed, sendGroups, formatFeedback } from "./feedback.js";
import { deliver, failureStatus } from "./deliver.js";

export default class Annotate extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.state = "loading"; // loading | ready | error
    this.error = null;
    this.loc = null; // { machine, container, id, created, pid }
    this.session = null; // { file, name, replies: [{ id, text, ts }] }, newest first
    this.mode = "browse"; // pick | browse
    this.open = 0; // the reply shown
    this.pickCursor = 0;
    this.pickReturn = 0; // the reply Esc in the picker goes back to
    this.blocks = [];
    this.notes = [];
    this.sel = null; // { block, text, range }
    this.editing = null; // { id?, kind, block, quote, range, comment? }
    this.hover = -1;
    this.status = null; // { text, bad }
    this.sending = false;
    this.ta = TextareaState.new({ placeholder: "Your comment…" });
    this.ta.set_rows(4);
    // The textarea keeps ctrl-enter to itself and reports it as "submit".
    this.ta.on("submit", (_e, cx) => { this.saveEdit(); cx.notify(); });
    // As the shipped menu and help mods: take the keys at once, and again a
    // moment later in case the overlay opened before the window was ready.
    this.handle.focus();
    cx.timer.after(600, () => { if (!this.editing) this.handle.focus(); });
    const f = focused();
    this.terminal = f?.terminal ?? null;
    this.agent = agents().find((a) => a.address === this.terminal) ?? null;
    if (checking()) return;
    if (!this.terminal) return this.fail("Focus a pi terminal first, then open Annotate again.");
    cx.spawn(async (cx) => {
      try {
        const loc = await locate(this.terminal);
        if (loc.error) return this.fail(loc.error, cx);
        const s = await recentReplies(loc);
        if (s.error) return this.fail(s.error, cx);
        this.loc = loc;
        this.session = s;
        this.show(0);
        // As Herdr Annotate: the picker comes first when there is a choice.
        if (s.replies.length > 1) this.mode = "pick";
        this.state = "ready";
        this.handle.focus();
      } catch (e) {
        this.fail(String(e?.message ?? e));
      }
      cx.notify();
    });
  }

  fail(message, cx) {
    this.state = "error";
    this.error = message;
    cx?.notify();
  }

  get who() { return `pi in ${this.terminal ?? "?"}`; }
  get replies() { return this.session?.replies ?? []; }
  get reply() { return this.replies[this.open]; }

  // ---- replies and their notes ----

  keyOf(i) { return `annotate:${this.session.file}:${this.replies[i].id}`; }

  notesOf(i) {
    if (i === this.open) return this.notes;
    return load(this.keyOf(i));
  }

  show(i) {
    this.open = i;
    this.blocks = splitBlocks(this.reply.text);
    this.notes = load(this.keyOf(i));
    this.sel = null;
    this.editing = null;
    this.hover = -1;
  }

  store() {
    const key = this.keyOf(this.open);
    if (this.notes.length) localStorage.setItem(key, JSON.stringify(this.notes));
    else localStorage.removeItem(key);
  }

  close() { closeOverlay(props().overlay); }

  // ---- picker ----

  openPicker() {
    if (this.replies.length < 2 || this.editing) return;
    this.pickReturn = this.open;
    this.pickCursor = this.open;
    this.mode = "pick";
  }

  pickMove(to) {
    this.pickCursor = Math.max(0, Math.min(this.replies.length - 1, to));
    this.show(this.pickCursor);
  }

  pickOpen(i) {
    this.show(i);
    this.pickCursor = i;
    this.mode = "browse";
    this.status = { text: `message ${i + 1} of ${this.replies.length}` };
    this.handle.focus();
  }

  pickCancel() {
    this.show(this.pickReturn);
    this.pickCursor = this.pickReturn;
    this.mode = "browse";
  }

  // ---- notes ----

  blockTarget(i) { return { block: i, quote: plain(this.blocks[i].text), range: null }; }

  act(kind, target) {
    this.status = null;
    const verdict = verdictOn(this.notes, target);
    if (kind === "approve") {
      // 👍 toggles. On a target marked ✗, it replaces the ✗.
      const now = Date.now();
      this.notes = verdict?.kind === "approve"
        ? this.notes.filter((n) => n !== verdict)
        : addNote(this.notes, { id: now, updated: now, kind, ...target, comment: "" });
      this.store();
      return;
    }
    // ✗ on a target that is already marked ✗ opens that note, so you can change its reason.
    // A new ✗ replaces a 👍 only when you save it; Cancel keeps the 👍.
    if (kind === "remove" && verdict?.kind === "remove") return this.edit({ ...verdict });
    this.edit({ kind, ...target });
  }

  edit(target) {
    this.editing = target;
    this.ta.set_value(target.comment ?? "");
    this.ta.focus();
  }

  saveEdit() {
    const e = this.editing;
    if (!e) return;
    const comment = this.ta.value().trim();
    if (!comment && e.kind === "comment") return this.cancelEdit();
    const now = Date.now();
    if (e.id) {
      this.notes = this.notes.map((n) => (n.id === e.id && n.comment !== comment ? { ...n, comment, updated: now } : n));
    } else {
      this.notes = addNote(this.notes, { id: now, updated: now, kind: e.kind, block: e.block, quote: e.quote, range: e.range, comment });
    }
    this.store();
    this.editing = null;
    this.sel = null;
    this.handle.focus();
  }

  cancelEdit() {
    this.editing = null;
    this.handle.focus();
  }

  remove(id) {
    this.notes = this.notes.filter((n) => n.id !== id);
    if (this.editing?.id === id) this.editing = null;
    this.store();
  }

  // ---- send ----

  /** What a send covers now: Herdr Annotate's scope All over every reply with notes. */
  groups() {
    if (!this.session) return [];
    const replies = this.replies
      .map((r, index) => ({ index, text: r.text, notes: this.notesOf(index), open: index === this.open }))
      .filter((r) => r.notes.length);
    return sendGroups(replies, this.replies.length);
  }

  send(cx, closeAfter) {
    if (this.sending || this.state !== "ready") return;
    const groups = this.groups();
    const count = groups.reduce((n, g) => n + g.entries.length, 0);
    if (!count) {
      this.status = { text: "nothing to send" };
      if (closeAfter) this.close();
      return;
    }
    const text = formatFeedback(groups);
    const target = this.who;
    this.sending = true;
    this.status = { text: `Sending to ${target}… (hc waits while pi's prompt has unsent text)` };
    cx.spawn(async (cx) => {
      let r;
      try {
        r = await deliver(this.terminal, this.loc.pid, text);
      } catch (e) {
        r = { ok: false, kind: "failed", message: String(e?.message ?? e) };
      }
      this.sending = false;
      if (r.ok) {
        const at = Date.now();
        for (const g of groups) {
          const ids = new Set(g.entries.map((e) => e.note.id));
          const notes = this.notesOf(g.index).map((n) => (ids.has(n.id) ? { ...n, sent: at } : n));
          if (g.index === this.open) { this.notes = notes; this.store(); }
          else localStorage.setItem(this.keyOf(g.index), JSON.stringify(notes));
        }
        const across = groups.length > 1 ? ` across ${groups.length} replies` : "";
        this.status = { text: `sent ${count} annotation(s)${across} → ${target}` };
        if (closeAfter) return this.close();
      } else {
        const copied = r.kind === "unavailable" && copyText(cx, text);
        this.status = { text: failureStatus(r, target, copied, "Ctrl+Enter"), bad: true };
      }
      cx.notify();
    });
  }

  copy(cx) {
    const groups = this.groups();
    if (!groups.length) return;
    copyText(cx, formatFeedback(groups));
    this.status = { text: "Copied to the clipboard." };
  }

  key(e, cx) {
    const k = e.keystroke;
    let used = true;
    if (this.mode === "pick") {
      const page = 5;
      if (k === "down") this.pickMove(this.pickCursor + 1);
      else if (k === "up") this.pickMove(this.pickCursor - 1);
      else if (k === "pagedown") this.pickMove(this.pickCursor + page);
      else if (k === "pageup") this.pickMove(this.pickCursor - page);
      else if (k === "home") this.pickMove(0);
      else if (k === "end") this.pickMove(this.replies.length - 1);
      else if (k === "enter") this.pickOpen(this.pickCursor);
      else if (k === "escape") this.pickCancel();
      else used = false;
    } else if (k === "escape") {
      if (this.editing) this.cancelEdit(); else this.close();
    } else if (k === "ctrl-enter" || k === "cmd-enter") {
      if (this.editing) this.saveEdit(); else this.send(cx, false);
    } else if (k === "ctrl-shift-enter" || k === "cmd-shift-enter") {
      if (!this.editing) this.send(cx, true);
    } else if (k === "p" && !this.editing) {
      this.openPicker();
    } else {
      used = false;
    }
    if (used) { cx.stop_propagation(); cx.notify(); }
  }

  // ---- view ----

  render() {
    const t = theme();
    return v_flex().id("annotate").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().bg(t.popover).text_color(t.foreground).text_size(13)
      .child(this.header(t))
      .when(this.state !== "ready", (el) => el.child(this.placeholder(t)))
      .when(this.state === "ready", (el) => el
        .child(h_flex().flex_1().min_h(0).items_start()
          .child(this.replyView(t))
          .child(this.mode === "pick" ? this.picker(t) : this.panel(t)))
        .child(this.footer(t)));
  }

  header(t) {
    const r = this.reply;
    const s = this.session;
    const n = this.replies.length;
    const label = s && r
      ? `${s.name ?? s.file.split(/[\/\\]/).pop()} · message ${this.open + 1} of ${n} · ${clock(r.ts)}`
      : "";
    return v_flex().px(18).pt(14).pb(10).gap(4).border_b_1().border_color(t.border)
      .child(h_flex().items_center().gap(10)
        .child(div().flex_1().text_size(15).font_semibold().child(`Annotate reply · ${this.who}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .when(Boolean(label), (el) => el.child(h_flex().items_center().gap(8)
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(label))
        .when(n > 1 && this.mode !== "pick", (el) => el
          .child(link(t, "pick", "Messages (P)", (_e, cx) => { this.openPicker(); cx.notify(); })))));
  }

  placeholder(t) {
    return this.state === "loading"
      ? div().p(18).text_color(t.dim).child("Reading pi's replies…")
      : div().p(18).text_color(t.blocked).child(this.error);
  }

  replyView(t) {
    return v_flex().id(`reply-${this.open}`).flex_1().min_w(0).h_full().overflow_y_scrollbar().px(10).py(10).gap(2)
      .children(this.blocks.map((b, i) => this.block(t, b, i)));
  }

  block(t, b, i) {
    const mine = this.notes.filter((n) => n.block === i);
    const whole = (k) => mine.some((n) => n.kind === k && !n.range);
    const bar = mine.some((n) => n.kind === "remove") ? t.blocked : mine.some((n) => n.kind === "comment") ? t.accent : mine.length ? t.done : null;
    const show = this.mode === "browse" && (this.hover === i || mine.length > 0);
    let md = TextView.markdown(`md-${this.open}-${i}`, b.text).selectable(true)
      .on_selection_change((s, cx) => {
        if (s?.text?.trim() && this.mode === "browse") { this.sel = { block: i, text: s.text.trim(), range: s.range ?? null }; cx.notify(); }
      });
    for (const n of mine) if (n.range) md = md.highlight_range(n.range.start, n.range.end, t.selection);
    return h_flex().id(`blk-${i}`).items_start().gap(8).py(2).pl(8 + b.indent * 22).pr(6).rounded(6)
      .bg(this.hover === i ? t.hover : t.popover)
      .on_hover((h, cx) => { if (h) this.hover = i; else if (this.hover === i) this.hover = -1; cx.notify(); })
      .child(div().w(3).h_full().min_h(18).rounded(2).bg(bar ?? t.popover))
      .child(div().flex_1().min_w(0).child(md))
      .child(h_flex().w(92).flex_none().gap(2).justify_end()
        .when(show, (el) => el
          .child(icon(t, `ap-${i}`, "👍", whole("approve"), (_e, cx) => { this.act("approve", this.blockTarget(i)); cx.notify(); }))
          .child(icon(t, `co-${i}`, "💬", whole("comment"), (_e, cx) => { this.act("comment", this.blockTarget(i)); cx.notify(); }))
          .child(icon(t, `rm-${i}`, "✗", whole("remove"), (_e, cx) => { this.act("remove", this.blockTarget(i)); cx.notify(); }))));
  }

  picker(t) {
    return v_flex().id("picker").w(330).flex_none().h_full().border_l_1().border_color(t.border).bg(t.surface)
      .child(v_flex().px(12).py(8).gap(2).border_b_1().border_color(t.border)
        .child(div().font_semibold().child("Which message?"))
        .child(div().text_size(11).text_color(t.dim).child("↑↓ preview · Enter open · Esc cancel")))
      .child(v_flex().id("picker-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(1)
        .children(this.replies.map((r, i) => {
          const on = i === this.pickCursor;
          return h_flex().id(`pick-${i}`).px(8).py(5).gap(10).rounded(6).cursor_pointer()
            .bg(on ? t.selected : t.surface).hover((s) => s.bg(on ? t.selected : t.hover))
            .on_click((_e, cx) => { this.pickOpen(i); cx.notify(); })
            .child(div().flex_none().text_size(12).text_color(t.dim).child(clock(r.ts)))
            .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(firstLine(r.text)));
        })));
  }

  panel(t) {
    const list = placed(this.notes, this.reply.text, this.blocks).map((p) => p.note);
    const sent = this.notes.filter((n) => !pending(n)).length;
    return v_flex().id("notes").w(330).flex_none().h_full().border_l_1().border_color(t.border).bg(t.surface)
      .child(h_flex().px(12).py(8).items_center().border_b_1().border_color(t.border)
        .child(div().flex_1().font_semibold().child(`Notes (${this.notes.length})`))
        .when(sent > 0, (el) => el.child(div().text_size(11.5).text_color(t.dim).child(`${sent} sent`))))
      .when(Boolean(this.editing), (el) => el.child(this.editor(t)))
      .child(v_flex().id("notes-list").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8)
        .when(!list.length && !this.editing, (el) => el.child(div().text_color(t.dim).text_size(12)
          .child("Use a block's 👍 💬 ✗ buttons, or select text in the reply and pick an action below it.")))
        .children(list.map((n) => this.note(t, n))));
  }

  editor(t) {
    const e = this.editing;
    const k = KINDS[e.kind];
    return v_flex().p(10).gap(8).border_b_1().border_color(t.border)
      .child(div().text_size(12).font_semibold().child(`${k.icon} ${k.label}${e.kind === "comment" ? "" : " (optional)"}`))
      .when(Boolean(e.quote), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(clip(e.quote, 220))))
      .child(Textarea.new(this.ta).h(110).p(8).rounded(8).border_1().border_color(t.accent).bg(t.background).text_size(12.5))
      .child(h_flex().gap(8).justify_end().items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child("Ctrl+Enter saves"))
        .child(button(t, "ed-cancel", "Cancel", false, (_e, cx) => { this.cancelEdit(); cx.notify(); }))
        .child(button(t, "ed-save", "Save", true, (_e, cx) => { this.saveEdit(); cx.notify(); })));
  }

  note(t, n) {
    const k = KINDS[n.kind];
    return v_flex().id(`note-${n.id}`).p(8).gap(4).rounded(8).border_1().border_color(t.border).bg(t.popover)
      .cursor_pointer().hover((s) => s.border_color(t.input))
      .on_click((_e, cx) => { this.edit({ ...n }); cx.notify(); })
      .child(h_flex().items_center().gap(6)
        .child(div().flex_1().text_size(12).font_semibold().child(`${k.icon} ${k.label}`))
        .when(!pending(n), (el) => el.child(div().text_size(11).text_color(t.dim).child("sent")))
        .child(div().id(`del-${n.id}`).px(6).rounded(4).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.remove(n.id); cx.stop_propagation(); cx.notify(); }).child("×")))
      .when(Boolean(n.quote), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(clip(n.quote, 160))))
      .when(Boolean(n.comment), (el) => el.child(div().text_size(12.5).child(n.comment)));
  }

  footer(t) {
    const s = this.mode === "browse" ? this.sel : null;
    const count = this.groups().reduce((n, g) => n + g.entries.length, 0);
    const off = !count || this.sending;
    return v_flex().border_t_1().border_color(t.border)
      .when(Boolean(s), (el) => el.child(h_flex().px(14).py(8).gap(8).items_center().bg(t.surface).border_b_1().border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(`Selected: “${clip(s.text, 140)}”`))
        .child(button(t, "sel-ap", "👍 Looks good", false, (_e, cx) => { this.act("approve", { block: s.block, quote: s.text, range: s.range }); this.sel = null; cx.notify(); }))
        .child(button(t, "sel-co", "💬 Comment", false, (_e, cx) => { this.act("comment", { block: s.block, quote: s.text, range: s.range }); cx.notify(); }))
        .child(button(t, "sel-rm", "✗ Remove", false, (_e, cx) => { this.act("remove", { block: s.block, quote: s.text, range: s.range }); cx.notify(); }))
        .child(link(t, "sel-x", "clear", (_e, cx) => { this.sel = null; cx.notify(); }))))
      .child(h_flex().px(14).py(10).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(this.status?.bad ? t.blocked : t.dim)
          .child(this.status?.text ?? "Ctrl+Enter sends · Ctrl+Shift+Enter sends and closes"))
        .child(button(t, "copy", "Copy", false, (_e, cx) => { this.copy(cx); cx.notify(); }, !count))
        .child(button(t, "send-close", "Send & close", false, (_e, cx) => { this.send(cx, true); cx.notify(); }, off))
        .child(button(t, "send", this.sending ? "Sending…" : `Send ${count} ▸ ${this.who}`, true,
          (_e, cx) => { this.send(cx, false); cx.notify(); }, off)));
  }
}

/** A reply's notes. General notes (a removed feature) are left out. */
function load(key) {
  try { return JSON.parse(localStorage.getItem(key) ?? "[]").filter((n) => KINDS[n.kind]); } catch { return []; }
}

function copyText(cx, text) {
  try { cx.write_to_clipboard(text); return true; } catch { return false; }
}

/** `HH:MM` in local time, as Herdr Annotate's picker shows it. */
function clock(ts) {
  if (!ts) return "     ";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "     ";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function firstLine(text) {
  return (text.split("\n").find((l) => l.trim()) ?? "").trim();
}

function clip(text, n) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

function button(t, id, text, primary, action, disabled = false) {
  return h_flex().id(id).h(30).px(12).items_center().rounded(7).flex_none()
    .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click(action))
    .child(text);
}

function icon(t, id, glyph, on, action) {
  return div().id(id).w(28).h(24).flex().items_center().justify_center().rounded(5).cursor_pointer()
    .bg(on ? t.selected : t.popover).border_1().border_color(on ? t.accent : t.border)
    .hover((s) => s.bg(t.hover)).on_click(action).child(glyph);
}

function link(t, id, text, action) {
  return div().id(id).px(6).rounded(5).cursor_pointer().text_size(11.5).text_color(t.accent)
    .hover((s) => s.bg(t.hover)).on_click(action).child(text);
}
