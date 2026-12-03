// A stand-in for sessions.js, for popup.test.js. A test sets globalThis.fakeSessions.
export const locate = (...a) => globalThis.fakeSessions.locate(...a);
export const recentReplies = (...a) => globalThis.fakeSessions.recentReplies(...a);
