// Find the pi session behind a terminal and read its recent replies.
//
// pi's annotate-session extension (pi/extensions/annotate-session/ in this repo)
// writes ~/.pi/agent/herdr-terminals/<id>.json on every session start:
// { terminal, session, cwd, pid, at, leaf, tip }. <id> is Herdr's
// HC_TERMINAL_ID, so the record names this terminal's session file exactly.
// A record older than the terminal, or whose pi has exited, is stale.
//
// The reading runs as a small Node script where pi runs: on this computer, on a
// remote machine, or inside pi's container (docker exec). Node is there because
// pi needs it.

import { appHome, exec, hc, readTextFile } from "herdr";
import { CONFIG_FILE, PICK, findContainer, parseContainers } from "./config.js";
import { readReplies } from "./reader.js";

/** Where pi runs for this terminal: { machine, container, id, created, pid } or { error }.
 *  `pid` is the terminal's foreground process now; a send needs it still there. */
export async function locate(address) {
  const r = await hc(["get", address, "--json"]);
  if (r.code !== 0) return { error: `hc get ${address} failed: ${r.stderr.trim() || r.code}` };
  const info = JSON.parse(r.stdout);
  const full = info.address ?? address;
  const cut = full.lastIndexOf("/");
  const machine = cut >= 0 ? full.slice(0, cut) : null;
  const id = full.slice(cut + 1);
  const argv = info.foreground?.argv ?? [];
  const isDockerExec = argv.length > 1 && /(^|[\/\\])docker(\.exe)?$/.test(argv[0]) && argv.includes("exec");
  let container = null;
  if (isDockerExec) {
    const file = `${appHome()}/${CONFIG_FILE}`;
    let containers;
    try {
      containers = parseContainers(await readTextFile(file));
    } catch (err) {
      return { error: `${file}: ${err.message}` };
    }
    const c = findContainer(containers, machine, argv);
    if (!c) return { error: `pi runs in a container that ${file} does not list (${argv.join(" ")}). See the annotate README.` };
    container = c.container;
  }
  return { machine, container, id, created: info.created_ms ?? 0, pid: info.foreground?.pid ?? null };
}

// Reads the terminal's record, then the whole session file through
// readReplies (reader.js), where pi runs. Only the picked replies come back.
const SCRIPT = String.raw`
const fs = require("fs"), path = require("path"), os = require("os");
const [id, created, pick] = process.argv.slice(-3);
const out = { record: null, stale: null, exists: false, name: null, replies: [], beforeFirst: false };
try { out.record = JSON.parse(fs.readFileSync(path.join(os.homedir(), ".pi", "agent", "herdr-terminals", id + ".json"), "utf8")); } catch {}
const rec = out.record;
if (rec) {
  let alive = true;
  try { process.kill(rec.pid, 0); } catch (e) { alive = e.code === "EPERM"; }
  out.stale = !(rec.at >= +created) ? "it is older than the terminal" : !alive ? "its pi has exited" : null;
}
const f = rec && !out.stale && rec.session;
if (f && fs.existsSync(f)) {
  out.exists = true;
  // A record written before the extension knew /tree has no leaf: read the newest branch.
  const leaf = "leaf" in rec ? rec.leaf : undefined, tip = "tip" in rec ? rec.tip : undefined;
  Object.assign(out, readReplies(fs.readFileSync(f, "utf8"), leaf, tip, +pick));
}
process.stdout.write(JSON.stringify(out));
` + `\nfunction ${readReplies.toString().replace(/^(export\s+)?function\s+/, "")}\n`;

/** The terminal's session and its recent replies, newest first:
 *  { file, name, replies: [{ text, id, ts }] } or { error }. */
export async function recentReplies(loc) {
  const args = ["-e", SCRIPT, "--", loc.id, String(loc.created), String(PICK)];
  const [cmd, argv] = loc.container ? ["docker", ["exec", loc.container, "node", ...args]] : ["node", args];
  const r = await exec(cmd, argv, { on: loc.machine, timeout: 60000 });
  if (r.code !== 0) throw new Error(`reading pi's session failed (${cmd}${loc.machine ? ` on ${loc.machine}` : ""}): ${r.stderr.trim()}`);
  const out = JSON.parse(r.stdout);
  const who = `pi in ${loc.id}`;
  if (!out.record) {
    return { error: `${who} has not reported its session. Run /reload in pi. If that does not help: pi needs the ` +
      `annotate-session extension, and a pi in a container needs HC_TERMINAL_ID passed in by its launcher.` };
  }
  if (out.stale) return { error: `The session record for ${loc.id} is stale: ${out.stale}. Run /reload in pi.` };
  if (!out.record.session) return { error: `${who} does not save its session (--no-session), so there is no reply to annotate.` };
  if (out.beforeFirst) {
    return { error: "Pi stands before the first reply of its session tree (moved there with /tree); choose a reply in /tree, or send a message, then try again." };
  }
  if (!out.exists || !out.replies.length) return { error: `${who} has no reply in this session yet.` };
  return { file: out.record.session, name: out.name, replies: out.replies };
}
