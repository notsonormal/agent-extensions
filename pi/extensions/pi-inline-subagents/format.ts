// Text helpers with no pi imports, so plain `node --test` can load them.

/** The message of a thrown value. */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Token count as pi's footer writes it (pi does not export its formatTokens). */
export function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  return `${Math.round(count / 1_000_000)}M`;
}

/** Who messaged or stopped a sub-agent: the user (view, x, Esc, end of the pi session) or its parent agent. */
export type Source = "user" | "parent";

/** A message sent to a running sub-agent, and who sent it. */
export interface Steer {
  readonly from: Source;
  readonly text: string;
}

/** "provider/id", as the run limit, the rows and the model option name a model. */
export function modelId(model: { readonly provider: string; readonly id: string }): string {
  return `${model.provider}/${model.id}`;
}

export interface Labelled {
  readonly id: string;
  readonly role: string;
  readonly description: string;
}

/** "a3 scout · find the parser". */
export function childLabel(child: Labelled): string {
  return `${child.id} ${child.role} · ${child.description}`;
}

export interface EndedRun extends Labelled {
  readonly status: string;
  readonly error?: string;
  readonly stoppedBy?: Source;
}

/** The text a parent gets when a run of its sub-agent failed or was stopped. */
export function endText(run: EndedRun, background: boolean): string {
  const what = `${background ? "Background sub-agent" : "Sub-agent"} ${childLabel(run)}`;
  if (run.status !== "aborted") return `${what} ${run.status}: ${run.error}`;
  return `${what} was stopped${run.stoppedBy === "parent" ? "" : " by the user"} before it finished. It gave no answer.`;
}

/** The note a parent gets when its sub-agent's run ended but the parent could not claim its own place back. */
export function noPlaceText(err: unknown): string {
  return `The sub-agent's run ended, but you ${errorText(err)}. You now run outside the run limit until you end.`;
}

/** The line a parent gets when its sub-agent's role names tools the parent has not registered; empty when there are none. */
export function unregisteredToolsText(role: string, names: readonly string[]): string {
  if (!names.length) return "";
  return `(Role "${role}" names tools this session has not registered, so the sub-agent does not have them: ${names.join(", ")}.)`;
}

/**
 * The answer plus the messages sent to the sub-agent while it ran, so the parent
 * knows where an instruction came from: the user in the view, or the parent itself
 * with subagent_send.
 */
export function withSteers(text: string, steers: readonly Steer[]): string {
  const list = (from: Source) =>
    steers
      .filter((s) => s.from === from)
      .map((s) => `- ${s.text}`)
      .join("\n");
  const user = list("user");
  const parent = list("parent");
  let out = text;
  if (user) out += `\n\n(The user steered this sub-agent directly while it ran:\n${user})`;
  if (parent) out += `\n\n(It got these messages you sent with subagent_send while it ran:\n${parent})`;
  return out;
}

/** "12s" or "3m05s". */
export function formatElapsed(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/**
 * A tool result that also carries answers of the same sub-agent that had not
 * reached the parent yet, before the result itself.
 */
export function withEarlierAnswers(earlier: readonly string[], text: string): string {
  if (!earlier.length) return text;
  return [...earlier, `The result of this call:\n\n${text}`].join("\n\n---\n\n");
}

/**
 * The message that brings background answers into a parent's conversation. A
 * sub-agent also learns whether more are to come, and that its parent receives
 * only its last message, so it does not answer late news with a short note.
 */
export function answersText(answers: readonly string[], stillRunning: readonly string[], toSubAgent: boolean): string {
  let footer: string;
  if (stillRunning.length) {
    const rule = toSubAgent ? " Your run stays open until they answer, and your parent receives only your last message." : "";
    footer = `Still running: ${stillRunning.join(", ")}.${rule}`;
  } else {
    footer = toSubAgent
      ? "All your background sub-agents have answered. Your parent receives only your last message, so make your next final answer complete."
      : "";
  }
  return [...answers, ...(footer ? [footer] : [])].join("\n\n---\n\n");
}

/**
 * The result of subagent_wait: the answers that came, then the asked sub-agents
 * that still run and those it had nothing to wait for.
 */
export function waitText(
  asked: readonly string[],
  answers: readonly { readonly id: string; readonly text: string }[],
  stillRunning: readonly string[],
  seconds: number,
): string {
  if (!asked.length && !answers.length) return "You have no background sub-agent that runs or has an answer waiting.";
  const answered = new Set(answers.map((a) => a.id));
  const running = asked.filter((id) => stillRunning.includes(id));
  const none = asked.filter((id) => !answered.has(id) && !stillRunning.includes(id));
  const parts = answers.map((a) => a.text);
  if (running.length) parts.push(`Still running after ${seconds} s: ${running.join(", ")}. The wait does not stop them.`);
  if (none.length) {
    parts.push(`No answer to wait for from ${none.join(", ")}: not running in the background, stopped, or the answer already reached you.`);
  }
  return parts.join("\n\n---\n\n");
}
