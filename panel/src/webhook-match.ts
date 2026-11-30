/** Pure event-pattern matcher used by webhook delivery (no DB/log side effects). */
export function eventMatches(action: string, events: string): boolean {
  return events
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((pattern) => {
      const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      return new RegExp(`^${escaped}$`, "i").test(action);
    });
}
