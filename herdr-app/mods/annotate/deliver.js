// Send feedback to pi as its next message, as Herdr Annotate does
// (plannotator-tui, crates/plannotator-tui/src/hc/agent.rs and hc/command.rs).
//
// Before `hc send`, the terminal must still be live, its foreground process
// must be the one it had when the popup opened, and pi must have reported its
// state to hc: without a report hc cannot say pi is not at a dialog, and Enter
// there would answer it. `hc send` itself refuses a program that reports it is
// blocked.
//
// One check more than Herdr Annotate: pi's status must be present. In
// a container the foreground process is the host's `docker compose exec`,
// which stays when pi quits to the container's bash, and `reported` stays true.
// Only `status` turns null (tested 2026-11-29). Without this check, Enter would
// run the feedback as bash commands.

import { hc } from "herdr";

/**
 * @returns {Promise<{ ok: true } | { ok: false, kind: "unavailable" | "blocked" | "failed", message: string }>}
 * `unavailable`: nothing reached pi, so the caller copies the text instead.
 */
export async function deliver(terminal, pid, text) {
  const got = await hc(["get", terminal, "--json"]);
  if (got.code !== 0) return failure(got);
  const facts = JSON.parse(got.stdout);
  const reason = unready(facts, pid, terminal);
  if (reason) return { ok: false, kind: "unavailable", message: reason };
  const sent = await hc(["send", terminal, text]);
  return sent.code === 0 ? { ok: true } : failure(sent);
}

/** Why pi cannot take a message, from `hc get` JSON; null when it can. */
export function unready(facts, pid, terminal) {
  if (facts.state !== "live") return `${terminal} has finished`;
  if (facts.foreground?.pid !== pid) return `pi no longer runs in ${terminal}`;
  if (facts.reported !== true) return `pi in ${terminal} has not reported its state to hc`;
  if (!facts.status) return `pi no longer runs in ${terminal}`;
  return null;
}

// hc prints {"error":{"kind","message","hint"}} on stderr.
function failure(r) {
  const raw = (r.stderr || r.stdout || "").trim();
  let kind = null, message = raw || `hc exited ${r.code}`;
  try {
    const e = JSON.parse(raw).error;
    if (e) { kind = e.kind; message = e.message ?? message; }
  } catch {}
  if (kind === "blocked") return { ok: false, kind: "blocked", message };
  if (["not_found", "finished", "machine_unknown", "unavailable"].includes(kind)) return { ok: false, kind: "unavailable", message };
  return { ok: false, kind: "failed", message: kind ? `${kind}: ${message}` : message };
}

/** The footer line for a send that did not land (Herdr Annotate's DeliveryError::status). */
export function failureStatus(f, target, copied, retry) {
  const c = copied ? " · copied to clipboard" : "";
  if (f.kind === "blocked") return `${target} is at a dialog${c} · ${retry} retry`;
  if (f.kind === "unavailable") return `no agent to send to (${f.message})${c} · ${retry} retry`;
  return `send failed: ${f.message} · ${retry} retry`;
}
