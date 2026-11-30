export interface ActivityEntry {
  at: number;
  name: string;
  status: "done" | "denied" | "error";
  host?: string;
  detail?: string;
}

export const MAX_ACTIVITY = 200;

/** Adds an entry to the activity log, keeping only the most recent ones. */
export function appendActivity(list: readonly ActivityEntry[], entry: ActivityEntry): ActivityEntry[] {
  return [...list, entry].slice(-MAX_ACTIVITY);
}
