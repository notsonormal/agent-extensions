// The tree of sub-agents, as pure functions so plain `node --test` can load them.
//
// The main session is level 0. Its sub-agents are level 1, theirs level 2. One
// manager (index.ts) owns every node. Control goes down: a parent starts, messages
// and stops only its own children. Answers go up.

/** The deepest level that runs. Level MAX_DEPTH gets no sub-agent tools. */
export const MAX_DEPTH = 2;

/** The tools that start, message and stop sub-agents. */
export const SUBAGENT_TOOLS: readonly string[] = ["subagent", "subagent_send", "subagent_stop"];

export interface TreeNode {
  readonly id: string;
  readonly parent?: TreeNode;
  readonly kids: readonly TreeNode[];
}

export interface DescribedNode extends TreeNode {
  readonly description: string;
  readonly status: string;
}

/**
 * The tools of a child at `depth`: the parent's active tools now, narrowed by the
 * role's list when it has one. A child never gets a tool the parent lacks, so a
 * parent in plan mode starts read-only children. The sub-agent tools go to a child
 * below the last level (depth < MAX_DEPTH) whose parent has `subagent`, and whose
 * role, if it lists tools, names `subagent`.
 */
export function toolsForDepth(parentActive: readonly string[], role: { tools?: string[] } | undefined, depth: number): string[] {
  const plain = parentActive.filter((name) => !SUBAGENT_TOOLS.includes(name));
  const tools = role?.tools ? role.tools.filter((name) => plain.includes(name)) : plain;
  const delegates = depth < MAX_DEPTH && parentActive.includes("subagent") && (!role?.tools || role.tools.includes("subagent"));
  return delegates ? [...tools, ...SUBAGENT_TOOLS] : tools;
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
    );
  } else {
    lines.push("You cannot start sub-agents. Do the work yourself. If it is too big for one agent, finish and say so.");
  }
  return lines.join("\n");
}
