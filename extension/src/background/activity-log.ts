export interface ActivityEntry {
  at: number;
  name: string;
  status: "done" | "denied" | "error";
  host?: string;
  detail?: string;
}

export const MAX_ACTIVITY = 200;

export function appendActivity(list: readonly ActivityEntry[], entry: ActivityEntry): ActivityEntry[] {
  return [...list, entry].slice(-MAX_ACTIVITY);
}
