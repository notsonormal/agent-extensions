// The tree of sub-agents, as pure functions so plain `node --test` can load them.
//
// The main session is level 0. Its sub-agents are level 1, theirs level 2. One
// manager (index.ts) owns every node. Control goes down: a parent starts, messages
// and stops only its own children. Answers go up.

/** The deepest level that runs. Level MAX_DEPTH gets no sub-agent tools. */
export const MAX_DEPTH = 2;

/** The tools that start, message and stop sub-agents. */
export const SUBAGENT_TOOLS: readonly string[] = ["subagent", "subagent_send", "subagent_wait", "subagent_stop"];

export interface TreeNode {
  readonly id: string;
  readonly parent?: TreeNode;
  readonly kids: readonly TreeNode[];
}

export interface DescribedNode extends TreeNode {
  readonly description: string;
  readonly status: string;
}

/** The parent's tools at the moment of the call. */
export interface ParentTools {
  /** The tools declared to the parent's model now. */
  readonly active: readonly string[];
  /** Every tool registered in the parent, active or not: what a loader such as `web_enable` can switch on. */
  readonly registered: readonly string[];
}

/** A tool registered in a session, with the path of the extension that registered it (pi's `sourceInfo.path`). */
export interface RegisteredTool {
  readonly name: string;
  readonly extensionPath: string;
}

/**
 * The caller's tools as a child can have them. A child does not load some
 * extensions (`skipInChild` in `skip.ts`), so their tools leave both sets: a role
 * that names one then gets the note for unregistered tools, and a child without a
 * role list does not start with it. `skipped` is the rule the child loads its
 * extensions by. The sub-agent tools stay: this extension is skipped too, but the
 * child gets them as `customTools` (toolsForChild decides).
 */
export function loadableTools(
  active: readonly string[],
  registered: readonly RegisteredTool[],
  skipped: (extensionPath: string) => boolean,
): ParentTools {
  const lost = new Set(
    registered.filter((tool) => !SUBAGENT_TOOLS.includes(tool.name) && skipped(tool.extensionPath)).map((tool) => tool.name),
  );
  return {
    active: active.filter((name) => !lost.has(name)),
    registered: registered.map((tool) => tool.name).filter((name) => !lost.has(name)),
  };
}

/** The tools of a new child. */
export interface ChildTools {
  /** The tools the child may register (pi's `tools` allowlist). A loader in the child can switch on only these. */
  readonly allowed: string[];
  /** The tools declared to the child's model at its start: a subset of `allowed`. */
  readonly active: string[];
  /** Tools the role names that the parent has not registered, so the child cannot get them. */
  readonly unregistered: string[];
}

/**
 * The tools of a child at `depth`.
 *
 * - A role that lists tools gets each one the parent has registered, active in the
 *   parent or not, and they are all active at its start.
 * - A child without a role list may register every tool the parent has registered,
 *   and starts with the parent's active tools.
 * - The sub-agent tools go to a child below the last level (depth < MAX_DEPTH) whose
 *   parent has `subagent` active, and whose role, if it lists tools, names
 *   `subagent`. They are allowed and active, or neither.
 */
export function toolsForChild(parent: ParentTools, role: { tools?: string[] } | undefined, depth: number): ChildTools {
  const plain = (names: readonly string[]) => names.filter((name) => !SUBAGENT_TOOLS.includes(name));
  const registered = new Set(plain([...parent.registered, ...parent.active]));
  const delegates = depth < MAX_DEPTH && parent.active.includes("subagent") && (!role?.tools || role.tools.includes("subagent"));
  const withSubagent = (names: Iterable<string>) => [...new Set([...names, ...(delegates ? SUBAGENT_TOOLS : [])])];
  if (role?.tools) {
    const named = plain(role.tools);
    const allowed = withSubagent(named.filter((name) => registered.has(name)));
    const unregistered = [...new Set(named.filter((name) => !registered.has(name)))];
    return { allowed, active: [...allowed], unregistered };
  }
  return { allowed: withSubagent(registered), active: withSubagent(plain(parent.active)), unregistered: [] };
}

/** The child of `owner` (undefined: the main session) with this id; undefined for anyone else's. */
export function ownChild<T extends TreeNode>(records: ReadonlyMap<string, T>, owner: TreeNode | undefined, id: string): T | undefined {
  const child = records.get(id);
  return child && child.parent === owner ? child : undefined;
}

/** The error for an id that is not the caller's own child. It lists the caller's children. */
export function notOwnChildText<T extends DescribedNode>(records: ReadonlyMap<string, T>, owner: TreeNode | undefined, id: string): string {
  const mine = [...records.values()].filter((c) => c.parent === owner);
  const list = mine.length ? mine.map((c) => `- ${c.id}: ${c.description} (${c.status})`).join("\n") : "(none)";
  return `"${id}" is not a sub-agent you started. You can only message or stop your own sub-agents:\n${list}`;
}

/** The node and every node under it, the deepest first, so a parent stops after its children. */
export function subtreeDeepestFirst<T extends TreeNode>(node: T): T[] {
  const out: T[] = [];
  const visit = (n: T) => {
    for (const kid of n.kids) visit(kid as T);
    out.push(n);
  };
  visit(node);
  return out;
}

/** The list in tree order: each node, then its kids in the list. A node whose parent is not in the list leads its own branch. */
export function treeOrder<T extends TreeNode>(list: readonly T[]): T[] {
  const listed = new Set<TreeNode>(list);
  const out: T[] = [];
  const visit = (n: T) => {
    out.push(n);
    for (const kid of n.kids) if (listed.has(kid)) visit(kid as T);
  };
  for (const n of list) if (!n.parent || !listed.has(n.parent)) visit(n);
  return out;
}

/**
 * The rules every sub-agent gets in its system prompt. `delegates` says whether it
 * got the subagent tool, which its level alone does not decide: its role or its
 * parent's tools can leave it out.
 */
export function subagentPrompt(depth: number, delegates: boolean): string {
  const lines = [
    "You are a sub-agent. Your final answer goes to the agent that started you (your parent), not to a person.",
    "If you need an answer from your parent, finish with the question as your answer. Your parent can continue you with the reply.",
    "Never start pi or another agent from bash, and never change permission settings to do so.",
  ];
  if (delegates) {
    lines.push(
      `You are at level ${depth} below the main session. Start sub-agents only with the subagent tool. They are at level ${depth + 1}` +
        (depth + 1 >= MAX_DEPTH ? " and cannot start sub-agents themselves." : "."),
      "Your run stays open until your background sub-agents have answered, also after you end a turn. Your parent receives only your last message, so put your full report in it.",
    );
  } else {
    lines.push("You cannot start sub-agents. Do the work yourself. If it is too big for one agent, finish and say so.");
  }
  return lines.join("\n");
}
