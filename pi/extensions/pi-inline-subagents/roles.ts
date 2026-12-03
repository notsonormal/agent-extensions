// Named roles for sub-agents, read from Claude Code-style Markdown files:
//
//   ~/.pi/agent/agents/<name>.md   global roles
//   <project>/.pi/agents/<name>.md project roles, which replace a global role of the same name
//
// Frontmatter keys read: name, description, model ("provider/id"), tools (a comma
// list, a one-line flow array [a, "b"], or a block list of "- a" lines), thinking. Other keys, such as permission, are ignored. The body, when present, is
// appended to the child's system prompt.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";

export interface Role {
  name: string;
  description: string;
  model?: string;
  tools?: string[];
  thinking?: string;
  prompt?: string;
  file: string;
}

/** Top-level `key: value` pairs of a frontmatter block. Nested blocks are skipped. */
export function parseRole(text: string, file: string): Role {
  const fallback = path.basename(file).replace(/\.md$/i, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  const head = match ? match[1] : "";
  const body = (match ? match[2] : text).trim();

  const fields: Record<string, string> = {};
  const toolItems: string[] = [];
  let key = "";
  for (const line of head.split(/\r?\n/)) {
    const pair = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (pair) {
      key = pair[1];
      fields[key] = pair[2].trim().replace(/^["']|["']$/g, "");
      continue;
    }
    // Indented lines belong to a nested block; only the tools block list is read.
    const item = /^\s*-\s+(.+)$/.exec(line);
    if (key === "tools" && item) toolItems.push(item[1]);
  }

  const unquote = (tool: string) => tool.trim().replace(/^["']|["']$/g, "").trim();
  const toolText = fields.tools?.replace(/^\[|\]$/g, "");
  const tools = (toolText ? toolText.split(",") : toolItems).map(unquote).filter(Boolean);

  return {
    name: fields.name || fallback,
    description: fields.description || "",
    model: fields.model || undefined,
    tools: tools.length ? tools : undefined,
    thinking: fields.thinking || undefined,
    prompt: body || undefined,
    file,
  };
}

function readDir(dir: string): Role[] {
  if (!existsSync(dir)) return [];
  const roles: Role[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith(".md")) continue;
    const file = path.join(dir, name);
    try {
      roles.push(parseRole(readFileSync(file, "utf8"), file));
    } catch {
      // An unreadable role file is skipped, not fatal.
    }
  }
  return roles;
}

/**
 * The child's tools: the parent's active tools now, without `subagent`, narrowed by
 * the role's list when it has one. A child never gets a tool the parent lacks, so a
 * parent in plan mode starts read-only children.
 */
export function childTools(parentActive: string[], role?: Pick<Role, "tools">): string[] {
  const parent = parentActive.filter((name) => name !== "subagent");
  return role?.tools ? role.tools.filter((name) => parent.includes(name)) : parent;
}

/** Global roles first, then project roles, so a project role wins on a name clash. */
export function loadRoles(agentDir: string, cwd: string): Map<string, Role> {
  const roles = new Map<string, Role>();
  for (const role of [...readDir(path.join(agentDir, "agents")), ...readDir(path.join(cwd, ".pi", "agents"))]) {
    roles.set(role.name, role);
  }
  return roles;
}
