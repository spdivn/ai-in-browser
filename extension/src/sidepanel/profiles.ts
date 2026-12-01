/** A project's way of working: what changes together when switching project. */
export interface Profile {
  name: string;
  /** The folder Copilot may read (see `/folder`), empty for none. */
  folder: string;
  agent: string;
  contextTier: string;
  browserOnly: boolean;
  allowlist: string[];
}

/** Adds or replaces a profile by name, keeping the list sorted. */
export function saveProfile(list: Profile[], profile: Profile): Profile[] {
  return [...list.filter((p) => p.name !== profile.name), profile].sort((a, b) => a.name.localeCompare(b.name));
}

/** The storage keys a profile writes. Excluded sites stay as they are: no profile can lift an exclusion. */
export function profileValues<P extends { allowlist: string[]; blocklist?: string[] }>(profile: Profile, perm: P) {
  const blocked = perm.blocklist ?? [];
  return {
    folder: profile.folder,
    agent: profile.agent,
    contextTier: profile.contextTier,
    browserOnly: profile.browserOnly,
    perm: { ...perm, allowlist: profile.allowlist.filter((h) => !blocked.includes(h)) },
    /** Read by the panel, which restarts Copilot with the new settings. */
    profile: profile.name,
  };
}
