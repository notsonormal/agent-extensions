// Puts a child's task back in front of the model after a compaction. Pure, so
// `node --test` can load it.
//
// A child's task is its first user message. The compactor replaces old messages with
// a summary that keeps only the start of each user message, so the steps at the end
// of a long task are lost. The `context` event (child.ts) lets this module add the
// full task after the summary for one model call, without writing it to the session.

/** What the pinned message says before the task. */
export const PIN_PREFIX =
  "Your original task, repeated in full because the conversation was compacted. The summary above may hold only its start.\n\n";

/** A message as the `context` event gives it. Only `role` and `content` are read. */
interface Message {
  role?: string;
  content?: unknown;
}

/** The text of a message whose content is a string or a list of blocks. */
function messageText(message: Message): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("");
}

/**
 * The messages with the task inserted as one user message right after the last
 * compaction summary, or undefined when nothing must change: no summary, an empty
 * task, or a user message that already holds the whole task. The position is fixed
 * relative to the summary, so the prompt-cache prefix stays the same from turn to turn.
 * @param now timestamp of the inserted message
 */
export function pinTask<M extends Message>(messages: M[], task: string, now: number = Date.now()): M[] | undefined {
  if (task.length === 0) return undefined;
  let last = -1;
  messages.forEach((message, index) => {
    if (message?.role === "compactionSummary") last = index;
  });
  if (last < 0) return undefined;
  if (messages.some((message) => message?.role === "user" && messageText(message).includes(task))) return undefined;
  const pinned = { role: "user", content: [{ type: "text", text: PIN_PREFIX + task }], timestamp: now } as unknown as M;
  return [...messages.slice(0, last + 1), pinned, ...messages.slice(last + 1)];
}
