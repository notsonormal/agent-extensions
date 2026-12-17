// Tells pi-inline-subagents that a child's run stopped at the rate limit and will be
// resumed. Without it, the child would count as finished when its run settles and
// hand the rate-limit error to its parent as the answer. Pure, so `node --test` can
// load it.
//
// The contract: `globalThis[Symbol.for("pi.rateLimitResumes")]` is a Map from session
// id to a promise. rate-limit-wait adds the id before the run settles, and the promise
// resolves when the wait has ended: the resume run is active by then, or no resume
// comes. Each copy of either extension reads the same slot.

const SLOT = Symbol.for("pi.rateLimitResumes");

function resumes(): Map<string, Promise<void>> {
	const g = globalThis as unknown as Record<symbol, Map<string, Promise<void>> | undefined>;
	return (g[SLOT] ??= new Map<string, Promise<void>>());
}

/** Marks a resume as pending for the session. Call the returned function once the wait has ended; later calls do nothing. */
export function markResumePending(sessionId: string): () => void {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => (resolve = r));
	resumes().set(sessionId, promise);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		if (resumes().get(sessionId) === promise) resumes().delete(sessionId);
		resolve();
	};
}

/** The pending resume of the session, if any. */
export function pendingResume(sessionId: string): Promise<void> | undefined {
	return resumes().get(sessionId);
}
