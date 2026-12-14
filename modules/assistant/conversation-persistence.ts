/** Chat-only autosaves must not resend stale business facts or advance their local version. */
export function conversationAutosavePatch<T extends Record<string, unknown>>(business: T, chatHistory: unknown,
  savedBusinessSignature: string | null, expectedCalendarRevision: number): Record<string, unknown> {
  return savedBusinessSignature === JSON.stringify(business)
    ? { chatHistory, expectedCalendarRevision }
    : { ...business, chatHistory, expectedCalendarRevision };
}
