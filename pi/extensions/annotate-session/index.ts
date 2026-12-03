// annotate-session: tell Herdr which session file this pi writes.
//
// Herdr starts each terminal with HC_TERMINAL_ID (t1, t18, …). A Herdr mod
// knows the terminal, but not which pi session file belongs to it: sessions
// and sub-agent sessions share one folder. On every session start (startup,
// /reload, /new, /resume, /fork) and every /tree move this writes
//
//   ~/.pi/agent/herdr-terminals/<terminal>.json
//   { terminal, session, cwd, pid, at, leaf, tip }
//
// `session` is the absolute session file, or null for `pi --no-session`.
// `leaf` is the entry pi stands on, and `tip` the newest entry in the file at
// that time. /tree moves the leaf without writing to the session file, so a
// reader follows the branch from `leaf` while the file's newest entry is still
// `tip`, and from the newest entry once pi has appended. Herdr Annotate's pi
// extension (plannotator-tui) records the same two fields for the same reason.
// On quit the record is removed if it still names this process. Without
// HC_TERMINAL_ID (pi outside Herdr) the extension does nothing.
//
// Reader: the Herdr desktop annotate mod in this repo
// (herdr-app/mods/annotate/sessions.js). It ignores a record older than its
// terminal or whose pid is gone.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";

export interface Options {
  dir: string;
  env: Record<string, string | undefined>;
  pid: number;
  now: () => number;
}

export interface TerminalRecord {
  terminal: string;
  session: string | null;
  cwd: string;
  pid: number;
  at: number;
  leaf: string | null;
  tip: string | null;
}

export function recordDir(): string {
  return path.join(homedir(), ".pi", "agent", "herdr-terminals");
}

// Terminal ids are short names such as t18. Anything else is not used as a file name.
export function terminalId(env: Record<string, string | undefined>): string | null {
  const id = env.HC_TERMINAL_ID?.trim() ?? "";
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
}

export function setup(pi: any, opts: Options): void {
  const id = terminalId(opts.env);
  if (!id) return;
  const file = path.join(opts.dir, `${id}.json`);

  const write = (ctx: any) => {
    const sm = ctx.sessionManager;
    const record: TerminalRecord = {
      terminal: id,
      session: sm?.getSessionFile?.() ?? null,
      cwd: ctx.cwd ?? process.cwd(),
      pid: opts.pid,
      at: opts.now(),
      leaf: sm?.getLeafId?.() ?? null,
      tip: sm?.getEntries?.()?.at(-1)?.id ?? null,
    };
    try {
      mkdirSync(opts.dir, { recursive: true });
      // Write then rename, so a reader never sees half a record.
      const tmp = `${file}.${opts.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(record)}\n`);
      renameSync(tmp, file);
    } catch {
      // A missing record only means Herdr cannot find this session.
    }
  };

  pi.on("session_start", (_event: unknown, ctx: any) => write(ctx));
  pi.on("session_tree", (_event: unknown, ctx: any) => write(ctx));

  pi.on("session_shutdown", (event: any) => {
    if (event?.reason !== "quit") return;
    try {
      const old = JSON.parse(readFileSync(file, "utf8")) as TerminalRecord;
      if (old.pid === opts.pid) rmSync(file, { force: true });
    } catch {
      // No record, or another process's record: leave it.
    }
  });
}

export default function (pi: any): void {
  setup(pi, { dir: recordDir(), env: process.env, pid: process.pid, now: Date.now });
}
