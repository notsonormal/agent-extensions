#!/usr/bin/env node
// Measures how often a coding agent re-reads a file just after editing it in pi session logs.
// For each successful edit on path P (result not an error and starting with "Successfully replaced"),
// a re-read is a read of the same normalised path P, or a bash command naming P's basename with
// cat, sed -n, head, tail, grep or nl, within the next 3 tool calls of the same session (same agent).
// Usage: node scripts/edit-rereads.mjs [--since YYYY-MM-DD] [session-folder ...]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const DEFAULT_FOLDERS = [
  path.join(HOME, '.pi/agent/sessions'),
  path.join(HOME, '.pi/agent/sessions-remote/wsl'),
];
const READ_CMD_RE = /\b(?:cat|head|tail|grep|nl)\b|\bsed\s+-n\b/;

function usage() {
  console.error(
    'Usage: node scripts/edit-rereads.mjs [--since YYYY-MM-DD] [session-folder ...]\n' +
      'Defaults: ~/.pi/agent/sessions and ~/.pi/agent/sessions-remote/wsl\n' +
      '--since includes only sessions whose header timestamp is on or after that UTC date.',
  );
}

function parseArgs(argv) {
  let since = null;
  const folders = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') {
      usage();
      process.exit(0);
    } else if (a === '--since') {
      since = argv[++i];
      if (!since || !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
        console.error('Invalid --since value; expected YYYY-MM-DD');
        process.exit(2);
      }
    } else if (a.startsWith('--since=')) {
      since = a.slice('--since='.length);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(since)) {
        console.error('Invalid --since value; expected YYYY-MM-DD');
        process.exit(2);
      }
    } else if (a.startsWith('-')) {
      console.error(`Unknown option: ${a}`);
      usage();
      process.exit(2);
    } else {
      folders.push(a);
    }
  }
  const expanded = (folders.length ? folders : DEFAULT_FOLDERS).map((f) =>
    f.startsWith('~') ? path.join(HOME, f.slice(1)) : f,
  );
  return { since, folders: expanded };
}

function machineFor(root) {
  const norm = root.replace(/\\/g, '/');
  if (/sessions-remote|\/wsl(?:\/|$)/.test(norm)) return 'wsl';
  return 'minipc';
}

function findJsonlFiles(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      const full = path.join(current, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (ent.isFile() && ent.name.endsWith('.jsonl')) out.push(full);
    }
  }
  out.sort();
  return out;
}

function normalizePath(cwd, rawPath) {
  if (typeof rawPath !== 'string' || !rawPath) return null;
  let p = rawPath;
  if (p === '~' || p.startsWith('~/')) {
    const homeMatch = /^\/home\/[^/]+/.exec(cwd || '');
    const home = homeMatch ? homeMatch[0] : HOME;
    p = p === '~' ? home : path.posix.join(home, p.slice(2));
  }
  return path.posix.resolve(cwd || '/', p);
}

function parseArgsObject(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // ignore invalid arguments JSON
    }
  }
  return {};
}

function resultText(message) {
  if (Array.isArray(message.content)) {
    return message.content
      .filter((c) => c && typeof c === 'object' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('');
  }
  return typeof message.content === 'string' ? message.content : '';
}

function newTally() {
  return { edits: 0, read1: 0, rb1: 0, read3: 0, rb3: 0, bash3: 0 };
}

function addTally(target, source) {
  target.edits += source.edits;
  target.read1 += source.read1;
  target.rb1 += source.rb1;
  target.read3 += source.read3;
  target.rb3 += source.rb3;
  target.bash3 += source.bash3;
}

function processSession(file, machine, since, stats) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  const entries = [];
  let parseErrors = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      parseErrors++;
    }
  }
  if (!entries.length) return;

  const header = entries.find((e) => e && e.type === 'session') || entries[0];
  const sessionTs = header.timestamp || entries.find((e) => e && e.timestamp)?.timestamp || '';
  if (since && sessionTs.slice(0, 10) < since) return;
  const cwd = header.cwd || '/';

  stats.sessions++;
  stats.byMachine[machine].sessions++;
  if (sessionTs) {
    if (!stats.minTs || sessionTs < stats.minTs) stats.minTs = sessionTs;
    if (!stats.maxTs || sessionTs > stats.maxTs) stats.maxTs = sessionTs;
  }

  const byId = new Map();
  entries.forEach((e, i) => {
    if (e && e.id != null) byId.set(e.id, i);
  });
  const parentOf = new Map();
  const children = new Map();
  const roots = [];
  entries.forEach((e, i) => {
    const pid = e ? e.parentId : null;
    if (pid != null && byId.has(pid) && byId.get(pid) !== i) {
      const parent = byId.get(pid);
      parentOf.set(i, parent);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(i);
    } else {
      roots.push(i);
    }
  });

  const leaves = [];
  entries.forEach((_, i) => {
    if (!children.has(i)) leaves.push(i);
  });

  const editOutcomes = new Map();
  const excludedKeys = new Set();
  const failedKeys = new Set();

  for (const leaf of leaves) {
    const pathIndices = [];
    let cur = leaf;
    while (cur != null) {
      pathIndices.push(cur);
      cur = parentOf.has(cur) ? parentOf.get(cur) : null;
    }
    pathIndices.reverse();
    if (pathIndices.length === 1 && entries[pathIndices[0]]?.type === 'session') continue;

    const pos = new Map();
    pathIndices.forEach((idx, p) => pos.set(idx, p));

    const events = [];
    for (let p = 0; p < pathIndices.length; p++) {
      const idx = pathIndices[p];
      const e = entries[idx];
      if (!e || e.type !== 'message') continue;
      const m = e.message;
      if (!m || m.role !== 'assistant' || !Array.isArray(m.content)) continue;
      let ci = 0;
      for (const c of m.content) {
        if (!c || c.type !== 'toolCall') continue;
        events.push({
          pos: p,
          entryIdx: idx,
          ci,
          name: c.name,
          args: parseArgsObject(c.arguments),
          id: c.id,
          model: m.model || 'unknown',
        });
        ci++;
      }
    }

    const resultsById = new Map();
    for (let p = 0; p < pathIndices.length; p++) {
      const idx = pathIndices[p];
      const e = entries[idx];
      if (!e || e.type !== 'message') continue;
      const m = e.message;
      if (!m || m.role !== 'toolResult' || !m.toolCallId) continue;
      const list = resultsById.get(m.toolCallId) || [];
      list.push({ pos: p, index: idx, isError: !!m.isError, text: resultText(m) });
      resultsById.set(m.toolCallId, list);
    }
    const usedResults = new Set();
    const matchedResult = new Map();
    for (const ev of events) {
      if (!ev.id) continue;
      const list = resultsById.get(ev.id);
      if (!list) continue;
      for (const r of list) {
        if (r.pos > ev.pos && !usedResults.has(r.index)) {
          usedResults.add(r.index);
          matchedResult.set(ev, r);
          break;
        }
      }
    }

    for (let ei = 0; ei < events.length; ei++) {
      const ev = events[ei];
      if (ev.name !== 'edit') continue;
      const res = matchedResult.get(ev) || null;
      if (!res) continue;
      const resultPos = res.pos;
      const key = `${ev.entryIdx}:${ev.ci}`;
      if (res.isError) {
        if (!failedKeys.has(key)) {
          failedKeys.add(key);
          stats.failedEdits++;
        }
        continue;
      }
      const rawPath = ev.args.path ?? ev.args.file_path;
      const editPath = normalizePath(cwd, rawPath);
      if (!editPath) continue;
      const startsWithOk = res.text.trimStart().startsWith('Successfully replaced');
      if (!startsWithOk) {
        if (!excludedKeys.has(key)) {
          excludedKeys.add(key);
          stats.excludedDiffEdits++;
        }
        continue;
      }

      let start = -1;
      for (let k = ei + 1; k < events.length; k++) {
        if (events[k].pos > resultPos) {
          start = k;
          break;
        }
      }
      const next3 = start === -1 ? [] : events.slice(start, start + 3);
      const base = path.posix.basename(editPath);

      const isReadMatch = (e) => {
        if (e.name !== 'read') return false;
        const rp = normalizePath(cwd, e.args.path ?? e.args.file_path);
        return rp === editPath;
      };
      const isBashMatch = (e) => {
        if (e.name !== 'bash') return false;
        const cmd = e.args.command;
        if (typeof cmd !== 'string') return false;
        return cmd.includes(base) && READ_CMD_RE.test(cmd);
      };

      const read1 = next3.length > 0 && isReadMatch(next3[0]);
      const bash1 = next3.length > 0 && isBashMatch(next3[0]);
      const read3 = next3.some(isReadMatch);
      const bash3 = next3.some(isBashMatch);

      let outcome = editOutcomes.get(key);
      if (!outcome) {
        outcome = {
          model: ev.model,
          read1: false,
          rb1: false,
          read3: false,
          rb3: false,
          bash3: false,
        };
        editOutcomes.set(key, outcome);
      }
      outcome.read1 ||= read1;
      outcome.rb1 ||= read1 || bash1;
      outcome.read3 ||= read3;
      outcome.rb3 ||= read3 || bash3;
      outcome.bash3 ||= bash3;
    }
  }

  for (const outcome of editOutcomes.values()) {
    stats.total.edits++;
    if (outcome.read1) stats.total.read1++;
    if (outcome.rb1) stats.total.rb1++;
    if (outcome.read3) stats.total.read3++;
    if (outcome.rb3) stats.total.rb3++;
    if (outcome.bash3) stats.total.bash3++;

    const mt = stats.byMachine[machine];
    mt.edits++;
    if (outcome.read1) mt.read1++;
    if (outcome.rb1) mt.rb1++;
    if (outcome.read3) mt.read3++;
    if (outcome.rb3) mt.rb3++;
    if (outcome.bash3) mt.bash3++;

    if (!stats.byModel.has(outcome.model)) stats.byModel.set(outcome.model, newTally());
    const mod = stats.byModel.get(outcome.model);
    mod.edits++;
    if (outcome.read1) mod.read1++;
    if (outcome.rb1) mod.rb1++;
    if (outcome.read3) mod.read3++;
    if (outcome.rb3) mod.rb3++;
    if (outcome.bash3) mod.bash3++;
  }
  stats.parseErrors += parseErrors;
}

function pct(n, d) {
  return d === 0 ? '0.0%' : `${((n / d) * 100).toFixed(1)}%`;
}

function formatTable(rows) {
  const headers = [
    'Group',
    'Edits',
    'read<=3',
    'read%',
    'read+bash<=3',
    'r+b%',
    'bash<=3',
    'read<=1',
    'read%1',
    'r+b<=1',
    'r+b%1',
  ];
  const cellRows = rows.map((r) => [
    r.label,
    String(r.t.edits),
    String(r.t.read3),
    pct(r.t.read3, r.t.edits),
    String(r.t.rb3),
    pct(r.t.rb3, r.t.edits),
    String(r.t.bash3),
    String(r.t.read1),
    pct(r.t.read1, r.t.edits),
    String(r.t.rb1),
    pct(r.t.rb1, r.t.edits),
  ]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...cellRows.map((r) => r[i].length)),
  );
  const fmt = (row, rightAlign) =>
    row
      .map((c, i) => (rightAlign && i > 0 ? c.padStart(widths[i]) : c.padEnd(widths[i])))
      .join('  ')
      .trimEnd();
  const lines = [fmt(headers, false)];
  lines.push(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of cellRows) lines.push(fmt(r, true));
  return lines.join('\n');
}

function main() {
  const { since, folders } = parseArgs(process.argv.slice(2));
  const stats = {
    sessions: 0,
    minTs: '',
    maxTs: '',
    parseErrors: 0,
    excludedDiffEdits: 0,
    failedEdits: 0,
    total: newTally(),
    byMachine: { minipc: { ...newTally(), sessions: 0 }, wsl: { ...newTally(), sessions: 0 } },
    byModel: new Map(),
  };

  let filesProcessed = 0;
  for (const folder of folders) {
    if (!fs.existsSync(folder)) {
      console.error(`Session folder not found: ${folder}`);
      continue;
    }
    const machine = machineFor(folder);
    for (const file of findJsonlFiles(folder)) {
      processSession(file, machine, since, stats);
      filesProcessed++;
    }
  }

  const modelRows = [...stats.byModel.entries()].sort((a, b) => b[1].edits - a[1].edits);
  const otherTally = newTally();
  const majorModels = [];
  for (const [model, tally] of modelRows) {
    if (tally.edits < 50) addTally(otherTally, tally);
    else majorModels.push({ label: `model: ${model}`, t: tally });
  }

  const rows = [{ label: 'Overall', t: stats.total }];
  for (const machine of ['minipc', 'wsl']) {
    rows.push({ label: `machine: ${machine}`, t: stats.byMachine[machine] });
  }
  for (const r of majorModels) rows.push(r);
  if (otherTally.edits > 0) rows.push({ label: 'model: other', t: otherTally });

  console.log(
    `Sessions: ${stats.sessions} (minipc ${stats.byMachine.minipc.sessions}, wsl ${stats.byMachine.wsl.sessions}); ` +
      `date range: ${stats.minTs.slice(0, 10) || 'n/a'} .. ${stats.maxTs.slice(0, 10) || 'n/a'}`,
  );
  console.log(
    `Excluded edits whose result did not start with "Successfully replaced" (already a diff): ${stats.excludedDiffEdits}`,
  );
  console.log(`Edit calls with error results skipped: ${stats.failedEdits}`);
  console.log('');
  console.log(formatTable(rows));
  if (stats.parseErrors > 0) {
    console.error(`\nNote: skipped ${stats.parseErrors} malformed JSONL lines.`);
  }
}

main();
