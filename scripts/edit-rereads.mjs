#!/usr/bin/env node
// Measures how often a coding agent re-reads a file just after editing it in pi session logs.
// An edit result is classed as a bare success ("Successfully replaced..."), a shown diff
// (edit-diff's "Edited <path> (<n> replacement). Changed lines (- old, + new):" format), or
// excluded (neither format, counted separately).
// For each successful edit of path P, a re-read is a read tool call on P, or a bash segment whose
// first word is cat, head, tail, nl, grep, rg, or sed with -n and that names P by absolute path,
// cwd-relative path, a path suffix of at least the parent folder plus basename, or a whole-word
// basename argument, within the next 3 tool calls of the same session (same agent).
// Usage: node scripts/edit-rereads.mjs [--since YYYY-MM-DD] [session-folder ...]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOME = os.homedir();
const AGENT_DIR = path.join(HOME, '.pi/agent');
const DEFAULT_FOLDERS = [
  path.join(AGENT_DIR, 'sessions'),
  path.join(AGENT_DIR, 'sessions-remote/wsl'),
];

export const BARE_SUCCESS_RESULT = 'bare success';
export const DIFF_SHOWN_RESULT = 'diff shown';
export const EDIT_RESULT_KINDS = [BARE_SUCCESS_RESULT, DIFF_SHOWN_RESULT];
const EDIT_DIFF_FORMAT = /^Edited .+ \(\d+ replacements?\)\. Changed lines \(- old, \+ new\):\n/;

const SIMPLE_READ_COMMANDS = new Set(['cat', 'head', 'tail', 'nl', 'grep', 'rg']);

function usage() {
  console.error(
    'Usage: node scripts/edit-rereads.mjs [--since YYYY-MM-DD] [session-folder ...]\n' +
      'Defaults: ~/.pi/agent/sessions and ~/.pi/agent/sessions-remote/wsl\n' +
      '--since includes only sessions whose header timestamp is on or after that UTC date.',
  );
}

function parseSinceDate(value) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    console.error('Invalid --since value; expected YYYY-MM-DD');
    process.exit(2);
  }
  return value;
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
      since = parseSinceDate(argv[++i]);
    } else if (a.startsWith('--since=')) {
      since = parseSinceDate(a.slice('--since='.length));
    } else if (a.startsWith('-')) {
      console.error(`Unknown option: ${a}`);
      usage();
      process.exit(2);
    } else {
      folders.push(a);
    }
  }
  const expanded = (folders.length ? folders : DEFAULT_FOLDERS).map((folder) =>
    folder.startsWith('~') ? path.join(HOME, folder.slice(1)) : folder,
  );
  return { since, folders: expanded };
}

export function sessionFolderLabel(folder) {
  const relative = path.relative(AGENT_DIR, folder);
  if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) {
    return relative.split(path.sep).join('/');
  }
  return folder;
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
  let candidate = rawPath;
  if (candidate === '~' || candidate.startsWith('~/')) {
    const homeMatch = /^\/home\/[^/]+/.exec(cwd || '');
    const home = homeMatch ? homeMatch[0] : HOME;
    candidate = candidate === '~' ? home : path.posix.join(home, candidate.slice(2));
  }
  return path.posix.resolve(cwd || '/', candidate);
}

export function isReadToolPathMatch(rawPath, editPath, cwd) {
  return normalizePath(cwd, rawPath) === editPath;
}

export function classifyEditResult(text) {
  if (typeof text !== 'string') return null;
  if (text.trimStart().startsWith('Successfully replaced')) return BARE_SUCCESS_RESULT;
  if (EDIT_DIFF_FORMAT.test(text)) return DIFF_SHOWN_RESULT;
  return null;
}

export function splitBashSegments(command) {
  return command
    .split(/&&|\|\||[;|\n]/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function tokenizeShellSegment(segment) {
  const tokens = [];
  for (const match of segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
}

function isReadCommandTokens(tokens) {
  const [command, ...args] = tokens;
  if (SIMPLE_READ_COMMANDS.has(command)) return true;
  if (command !== 'sed') return false;
  return args.some((argument) => /^-[A-Za-z]*n[A-Za-z]*$/.test(argument));
}

function argumentNamesPath(argument, editPath, cwd) {
  if (!argument) return false;
  const basename = path.posix.basename(editPath);
  if (argument === basename) return true;
  if (normalizePath(cwd, argument) === editPath) return true;
  if (argument.startsWith('/') || argument.startsWith('~')) return false;
  const relativePath = argument.replace(/^\.\//, '');
  if (!relativePath.includes('/')) return false;
  return editPath.endsWith(`/${relativePath}`);
}

export function isBashSegmentReread(segment, editPath, cwd) {
  const tokens = tokenizeShellSegment(segment);
  if (!tokens.length || !isReadCommandTokens(tokens)) return false;
  return tokens.slice(1).some((argument) => argumentNamesPath(argument, editPath, cwd));
}

export function isBashCommandReread(command, editPath, cwd) {
  if (typeof command !== 'string') return false;
  return splitBashSegments(command).some((segment) =>
    isBashSegmentReread(segment, editPath, cwd),
  );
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
      .filter((content) => content && typeof content === 'object' && typeof content.text === 'string')
      .map((content) => content.text)
      .join('');
  }
  return typeof message.content === 'string' ? message.content : '';
}

function newTally() {
  return {
    edits: 0,
    readWithin1: 0,
    readOrBashWithin1: 0,
    readWithin3: 0,
    readOrBashWithin3: 0,
    bashWithin3: 0,
  };
}

function newResultTallies() {
  return Object.fromEntries(EDIT_RESULT_KINDS.map((resultKind) => [resultKind, newTally()]));
}

function addTally(target, source) {
  target.edits += source.edits;
  target.readWithin1 += source.readWithin1;
  target.readOrBashWithin1 += source.readOrBashWithin1;
  target.readWithin3 += source.readWithin3;
  target.readOrBashWithin3 += source.readOrBashWithin3;
  target.bashWithin3 += source.bashWithin3;
}

function addEditOutcome(tally, outcome) {
  tally.edits++;
  if (outcome.readWithin1) tally.readWithin1++;
  if (outcome.readOrBashWithin1) tally.readOrBashWithin1++;
  if (outcome.readWithin3) tally.readWithin3++;
  if (outcome.readOrBashWithin3) tally.readOrBashWithin3++;
  if (outcome.bashWithin3) tally.bashWithin3++;
}

function parseSessionFile(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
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
  return { entries, parseErrors };
}

function buildBranchPaths(entries) {
  const entryIndexById = new Map();
  entries.forEach((entry, index) => {
    if (entry && entry.id != null) entryIndexById.set(entry.id, index);
  });
  const parentOf = new Map();
  const children = new Map();
  entries.forEach((entry, index) => {
    const parentId = entry ? entry.parentId : null;
    if (parentId != null && entryIndexById.has(parentId) && entryIndexById.get(parentId) !== index) {
      const parent = entryIndexById.get(parentId);
      parentOf.set(index, parent);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(index);
    }
  });
  const leaves = [];
  entries.forEach((_, index) => {
    if (!children.has(index)) leaves.push(index);
  });
  const branchPaths = [];
  for (const leaf of leaves) {
    const pathIndices = [];
    let current = leaf;
    while (current != null) {
      pathIndices.push(current);
      current = parentOf.has(current) ? parentOf.get(current) : null;
    }
    pathIndices.reverse();
    if (pathIndices.length === 1 && entries[pathIndices[0]]?.type === 'session') continue;
    branchPaths.push(pathIndices);
  }
  return branchPaths;
}

function collectToolCalls(entries, branchPath) {
  const toolCalls = [];
  for (let position = 0; position < branchPath.length; position++) {
    const entryIndex = branchPath[position];
    const entry = entries[entryIndex];
    if (!entry || entry.type !== 'message') continue;
    const message = entry.message;
    if (!message || message.role !== 'assistant' || !Array.isArray(message.content)) continue;
    let toolCallIndex = 0;
    for (const content of message.content) {
      if (!content || content.type !== 'toolCall') continue;
      toolCalls.push({
        position,
        entryIndex,
        toolCallIndex,
        name: content.name,
        args: parseArgsObject(content.arguments),
        id: content.id,
        model: message.model || 'unknown',
      });
      toolCallIndex++;
    }
  }
  return toolCalls;
}

function collectToolResults(entries, branchPath) {
  const resultsById = new Map();
  for (let position = 0; position < branchPath.length; position++) {
    const entryIndex = branchPath[position];
    const entry = entries[entryIndex];
    if (!entry || entry.type !== 'message') continue;
    const message = entry.message;
    if (!message || message.role !== 'toolResult' || !message.toolCallId) continue;
    const candidateResults = resultsById.get(message.toolCallId) || [];
    candidateResults.push({
      position,
      entryIndex,
      isError: !!message.isError,
      text: resultText(message),
    });
    resultsById.set(message.toolCallId, candidateResults);
  }
  return resultsById;
}

function pairToolCallsWithResults(toolCalls, resultsById) {
  const usedResultEntries = new Set();
  for (const toolCall of toolCalls) {
    if (!toolCall.id) continue;
    const candidateResults = resultsById.get(toolCall.id);
    if (!candidateResults) continue;
    for (const result of candidateResults) {
      if (result.position > toolCall.position && !usedResultEntries.has(result.entryIndex)) {
        usedResultEntries.add(result.entryIndex);
        toolCall.result = result;
        break;
      }
    }
  }
}

function classifyBranchEdits(toolCalls, cwd) {
  const editOutcomes = new Map();
  const failedKeys = new Set();
  const excludedKeys = new Set();
  for (let toolCallIndex = 0; toolCallIndex < toolCalls.length; toolCallIndex++) {
    const toolCall = toolCalls[toolCallIndex];
    if (toolCall.name !== 'edit') continue;
    const result = toolCall.result;
    if (!result) continue;
    const editKey = `${toolCall.entryIndex}:${toolCall.toolCallIndex}`;
    if (result.isError) {
      failedKeys.add(editKey);
      continue;
    }
    const rawPath = toolCall.args.path ?? toolCall.args.file_path;
    const editPath = normalizePath(cwd, rawPath);
    if (!editPath) continue;
    const resultKind = classifyEditResult(result.text);
    if (!resultKind) {
      excludedKeys.add(editKey);
      continue;
    }

    let firstNextToolCallIndex = -1;
    for (let nextToolCallIndex = toolCallIndex + 1; nextToolCallIndex < toolCalls.length; nextToolCallIndex++) {
      if (toolCalls[nextToolCallIndex].position > result.position) {
        firstNextToolCallIndex = nextToolCallIndex;
        break;
      }
    }
    const nextThree =
      firstNextToolCallIndex === -1 ? [] : toolCalls.slice(firstNextToolCallIndex, firstNextToolCallIndex + 3);

    const isReadMatch = (candidate) =>
      candidate.name === 'read' &&
      isReadToolPathMatch(candidate.args.path ?? candidate.args.file_path, editPath, cwd);
    const isBashMatch = (candidate) =>
      candidate.name === 'bash' && isBashCommandReread(candidate.args.command, editPath, cwd);

    const readFirst = nextThree.length > 0 && isReadMatch(nextThree[0]);
    const bashFirst = nextThree.length > 0 && isBashMatch(nextThree[0]);
    const readWithin3 = nextThree.some(isReadMatch);
    const bashWithin3 = nextThree.some(isBashMatch);
    editOutcomes.set(editKey, {
      resultKind,
      model: toolCall.model,
      readWithin1: readFirst,
      readOrBashWithin1: readFirst || bashFirst,
      readWithin3,
      readOrBashWithin3: readWithin3 || bashWithin3,
      bashWithin3,
    });
  }
  return { editOutcomes, failedKeys, excludedKeys };
}

function mergeEditOutcomes(target, source) {
  for (const [editKey, outcome] of source) {
    const existing = target.get(editKey);
    if (!existing) {
      target.set(editKey, { ...outcome });
      continue;
    }
    existing.readWithin1 ||= outcome.readWithin1;
    existing.readOrBashWithin1 ||= outcome.readOrBashWithin1;
    existing.readWithin3 ||= outcome.readWithin3;
    existing.readOrBashWithin3 ||= outcome.readOrBashWithin3;
    existing.bashWithin3 ||= outcome.bashWithin3;
  }
}

function addOutcomesToTallies(editOutcomes, stats, folderStats) {
  for (const outcome of editOutcomes.values()) {
    addEditOutcome(stats.byResult[outcome.resultKind], outcome);
    addEditOutcome(folderStats.byResult[outcome.resultKind], outcome);
    let modelResultTallies = stats.byModel.get(outcome.model);
    if (!modelResultTallies) {
      modelResultTallies = newResultTallies();
      stats.byModel.set(outcome.model, modelResultTallies);
    }
    addEditOutcome(modelResultTallies[outcome.resultKind], outcome);
  }
}

function processSession(file, folderLabel, since, stats) {
  const parsed = parseSessionFile(file);
  if (!parsed) return;
  const { entries, parseErrors } = parsed;
  stats.parseErrors += parseErrors;
  if (!entries.length) return;

  const header = entries.find((entry) => entry && entry.type === 'session') || entries[0];
  const sessionTs = header.timestamp || entries.find((entry) => entry && entry.timestamp)?.timestamp || '';
  if (since && sessionTs.slice(0, 10) < since) return;
  const cwd = header.cwd || '/';

  stats.sessions++;
  const folderStats = stats.byFolder.get(folderLabel);
  folderStats.sessions++;
  if (sessionTs) {
    if (!stats.minTs || sessionTs < stats.minTs) stats.minTs = sessionTs;
    if (!stats.maxTs || sessionTs > stats.maxTs) stats.maxTs = sessionTs;
  }

  const branchPaths = buildBranchPaths(entries);
  const editOutcomes = new Map();
  const failedKeys = new Set();
  const excludedKeys = new Set();
  for (const branchPath of branchPaths) {
    const toolCalls = collectToolCalls(entries, branchPath);
    const resultsById = collectToolResults(entries, branchPath);
    pairToolCallsWithResults(toolCalls, resultsById);
    const branchEdits = classifyBranchEdits(toolCalls, cwd);
    for (const editKey of branchEdits.failedKeys) failedKeys.add(editKey);
    for (const editKey of branchEdits.excludedKeys) excludedKeys.add(editKey);
    mergeEditOutcomes(editOutcomes, branchEdits.editOutcomes);
  }
  stats.failedEdits += failedKeys.size;
  stats.excludedEdits += excludedKeys.size;
  addOutcomesToTallies(editOutcomes, stats, folderStats);
}

function pct(numerator, denominator) {
  return denominator === 0 ? '0.0%' : `${((numerator / denominator) * 100).toFixed(1)}%`;
}

function formatTable(rows) {
  const headers = [
    'Group',
    'Result',
    'Edits',
    'read≤3',
    'read≤3 %',
    'read/bash≤3',
    'read/bash≤3 %',
    'bash≤3',
    'read≤1',
    'read≤1 %',
    'read/bash≤1',
    'read/bash≤1 %',
  ];
  const cellRows = rows.map((row) => {
    const tally = row.tally;
    return [
      row.label,
      row.resultKind,
      String(tally.edits),
      String(tally.readWithin3),
      pct(tally.readWithin3, tally.edits),
      String(tally.readOrBashWithin3),
      pct(tally.readOrBashWithin3, tally.edits),
      String(tally.bashWithin3),
      String(tally.readWithin1),
      pct(tally.readWithin1, tally.edits),
      String(tally.readOrBashWithin1),
      pct(tally.readOrBashWithin1, tally.edits),
    ];
  });
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...cellRows.map((row) => row[index].length)),
  );
  const fmt = (row, rightAlign) =>
    row
      .map((cell, index) => (rightAlign && index > 1 ? cell.padStart(widths[index]) : cell.padEnd(widths[index])))
      .join('  ')
      .trimEnd();
  const lines = [fmt(headers, false)];
  lines.push(widths.map((width) => '-'.repeat(width)).join('  '));
  for (const row of cellRows) lines.push(fmt(row, true));
  return lines.join('\n');
}

function totalEdits(resultTallies) {
  return EDIT_RESULT_KINDS.reduce((sum, resultKind) => sum + resultTallies[resultKind].edits, 0);
}

function main() {
  const { since, folders } = parseArgs(process.argv.slice(2));
  const stats = {
    sessions: 0,
    minTs: '',
    maxTs: '',
    parseErrors: 0,
    excludedEdits: 0,
    failedEdits: 0,
    byResult: newResultTallies(),
    byFolder: new Map(),
    byModel: new Map(),
  };

  for (const folder of folders) {
    if (!fs.existsSync(folder)) {
      console.error(`Session folder not found: ${folder}`);
      continue;
    }
    const folderLabel = sessionFolderLabel(folder);
    if (!stats.byFolder.has(folderLabel)) {
      stats.byFolder.set(folderLabel, { sessions: 0, byResult: newResultTallies() });
    }
    for (const file of findJsonlFiles(folder)) {
      processSession(file, folderLabel, since, stats);
    }
  }

  const rows = [];
  const addGroupRows = (label, resultTallies, includeEmpty) => {
    for (const resultKind of EDIT_RESULT_KINDS) {
      const tally = resultTallies[resultKind];
      if (includeEmpty || tally.edits > 0) rows.push({ label, resultKind, tally });
    }
  };
  addGroupRows('Overall', stats.byResult, true);
  for (const [folderLabel, folderStats] of stats.byFolder) {
    addGroupRows(`folder: ${folderLabel}`, folderStats.byResult, true);
  }

  const modelEntries = [...stats.byModel.entries()].sort(
    (left, right) => totalEdits(right[1]) - totalEdits(left[1]),
  );
  const otherResultTallies = newResultTallies();
  for (const [model, resultTallies] of modelEntries) {
    if (totalEdits(resultTallies) < 50) {
      for (const resultKind of EDIT_RESULT_KINDS) {
        addTally(otherResultTallies[resultKind], resultTallies[resultKind]);
      }
    } else {
      addGroupRows(`model: ${model}`, resultTallies, false);
    }
  }
  if (totalEdits(otherResultTallies) > 0) {
    addGroupRows('model: other', otherResultTallies, false);
  }

  const folderSummary = [...stats.byFolder.entries()]
    .map(([folderLabel, folderStats]) => `${folderLabel} ${folderStats.sessions}`)
    .join(', ');
  console.log(
    `Sessions: ${stats.sessions} (${folderSummary}); ` +
      `date range: ${stats.minTs.slice(0, 10) || 'n/a'} .. ${stats.maxTs.slice(0, 10) || 'n/a'}`,
  );
  console.log(
    `Excluded edits whose result was neither a bare success nor a diff shown: ${stats.excludedEdits}`,
  );
  console.log(`Edit calls with error results skipped: ${stats.failedEdits}`);
  console.log('');
  console.log(formatTable(rows));
  if (stats.parseErrors > 0) {
    console.error(`\nNote: skipped ${stats.parseErrors} malformed JSONL lines.`);
  }
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();
