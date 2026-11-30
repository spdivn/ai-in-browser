import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let join: typeof import("../extension/src/background/tab-group").joinGroup;
let tabs: Record<number, { id: number; windowId: number; groupId: number; pinned?: boolean }>;
let groups: { id: number; windowId: number; title?: string; color?: string }[];

beforeEach(async () => {
  vi.resetModules();
  tabs = {
    1: { id: 1, windowId: 1, groupId: -1 },
    2: { id: 2, windowId: 1, groupId: -1 },
    3: { id: 3, windowId: 2, groupId: -1 },
    4: { id: 4, windowId: 1, groupId: -1, pinned: true },
  };
  groups = [];
  vi.stubGlobal("chrome", {
    tabs: {
      get: async (id: number) => ({ ...tabs[id]! }),
      group: vi.fn(async ({ tabIds, groupId, createProperties }: any) => {
        const id = groupId ?? groups.push({ id: groups.length + 10, windowId: createProperties.windowId }) + 9;
        tabs[tabIds]!.groupId = id;
        return id;
      }),
    },
    tabGroups: {
      query: async ({ windowId }: { windowId: number }) => groups.filter((g) => g.windowId === windowId),
      update: async (id: number, change: object) =>
        Object.assign(
          groups.find((g) => g.id === id)!,
          change,
        ),
    },
  });
  join = (await import("../extension/src/background/tab-group")).joinGroup;
});
afterEach(() => vi.unstubAllGlobals());

describe("joinGroup", () => {
  it("gathers tabs in one AI Pilot group per window, even when they join together", async () => {
    await Promise.all([join(1), join(2), join(3)]);
    expect(groups.map((g) => [g.windowId, g.title, g.color])).toEqual([
      [1, "AI Pilot", "purple"],
      [2, "AI Pilot", "purple"],
    ]);
    expect(tabs[1]!.groupId).toBe(tabs[2]!.groupId);
    await join(1);
    expect(chrome.tabs.group).toHaveBeenCalledTimes(3);
  });

  it("leaves pinned tabs alone and never fails", async () => {
    await join(4);
    await join(undefined);
    expect(chrome.tabs.group).not.toHaveBeenCalled();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(join(99)).resolves.toBeUndefined();
  });
});
