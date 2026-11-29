import { parseRef, refsOf } from "./frames";
import { targetsOf, unmarkTargets } from "./targets-page";

export interface Targets {
  /** The call's arguments with each ref preceded by the element's visible name, for people to read. */
  args: Record<string, unknown>;
  /** The first element's name. */
  name?: string;
  clear: () => Promise<void>;
}

/** Cleanup for when nothing was outlined. */
const nothing = async () => {};

/** Looks up (and with `mark`, outlines) the elements a call points at. Never throws. */
export async function lookUpTargets(tabId: number | undefined, args: Record<string, unknown>, mark: boolean): Promise<Targets> {
  const refs = refsOf(args);
  if (tabId === undefined || refs.length === 0) return { args, clear: nothing };
  // One call stays within one frame (resolveTarget checks it).
  const { frameId } = parseRef(refs[0]);
  const target = frameId ? { tabId, frameIds: [frameId] } : { tabId };
  let names: string[];
  try {
    const [res] = await chrome.scripting.executeScript({ target, func: targetsOf, args: [refs.map((r) => parseRef(r).local), mark] });
    names = (res?.result as string[] | undefined) ?? [];
  } catch {
    return { args, clear: nothing };
  }
  const byRef = new Map(refs.map((ref, i) => [ref, names[i]]));
  /** Replaces a ref with the element's name, for the confirmation card. */
  const label = (ref: unknown) => {
    const name = byRef.get(String(ref));
    return name ? `«${name}» (${String(ref)})` : ref;
  };
  const readable = {
    ...args,
    ...(args.ref === undefined ? {} : { ref: label(args.ref) }),
    ...(args.toRef === undefined ? {} : { toRef: label(args.toRef) }),
    ...(Array.isArray(args.fields) ? { fields: (args.fields as Record<string, unknown>[]).map((f) => ({ ...f, ref: label(f?.ref) })) } : {}),
  };
  const clear = mark ? async () => void (await chrome.scripting.executeScript({ target, func: unmarkTargets }).catch(() => {})) : nothing;
  return { args: readable, ...(names[0] ? { name: names[0] } : {}), clear };
}
