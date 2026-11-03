import { searchTokens } from "./search-language.ts";

type SchedulingRole = "unspecified" | "create" | "availability";

const participants = ["attendee", "participant", "guest", "invitee"];
const calendar = ["calendar", "event", "meeting", "appointment"];

/** A primary event-creation command with participants, not any mention of a scheduled event. */
export function attendeeSchedulingRequest(source: string): boolean {
  const primary = schedulingPrimary(source).replace(/^\s*(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?/u, "");

  return eventCreation(primary) && searchTokens(primary).some((term) => participants.includes(term));
}

/** Primary output declarations only; event lists, rosters, and availability history are not free-time computations. */
export function toolSchedulingRole(description: string): SchedulingRole {
  const primary = schedulingPrimary(description);

  if (eventCreation(primary)) return "create";

  if (!/^\s*(?:find|read|query|list|get|fetch|retrieve|inspect|show|check|compute|calculate)\b/u.test(primary)) return "unspecified";

  if (/\b(?:history|historical|audit|archived?|logs?|profiles?|rosters?|directory|reports?|documentation|docs|guides?|instructions|server|uptime)\b/u.test(primary)) return "unspecified";

  const tokens = searchTokens(primary);
  if (!tokens.some((term) => participants.includes(term))) return "unspecified";

  const head = primary.split(/\b(?:with|including|for|about|by|using|from)\b/u, 1)[0] ?? "";
  const output = searchTokens(head);
  const availability = output.some((term) => ["availability", "available", "free", "busy"].includes(term));
  const time = output.some((term) => [...calendar, "time", "slot", "date", ...participants].includes(term));

  return availability && time ? "availability" : "unspecified";
}

export function schedulingPreference(requested: boolean, role: SchedulingRole): number {
  if (!requested || role === "unspecified") return 0;

  return role === "create" ? 2 : 1;
}

function eventCreation(source: string): boolean {
  return /^\s*(?:schedule|create|add|arrange|organize|book|set\s+up)\s+(?:(?:a|an|the|new|calendar|team|group)\s+){0,5}(?:events?|meetings?|appointments?)\b/u.test(source);
}

function schedulingPrimary(source: string): string {
  return source.normalize("NFKC").toLowerCase().replace(/[-_]/gu, " ").split(/[.!?;\n]|\b(?:but|without|not|no|never|cannot|can't|do not|does not|rather than|instead of)\b/u, 1)[0] ?? "";
}
