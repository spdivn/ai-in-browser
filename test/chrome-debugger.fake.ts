import { vi } from "vitest";

type Listener = (...args: any[]) => void;

export function fakeChrome(replies: Record<string, unknown> = {}) {
  const events: Listener[] = [];
  const detached: Listener[] = [];
  const removed: Listener[] = [];
  const attached = new Set<number>();
  const chrome = {
    debugger: {
      attach: vi.fn(async ({ tabId }: { tabId: number }) => {
        if (attached.has(tabId)) throw new Error("Another debugger is already attached");
        attached.add(tabId);
      }),
      detach: vi.fn(async ({ tabId }: { tabId: number }) => {
        attached.delete(tabId);
      }),
      sendCommand: vi.fn(async (_target: unknown, method: string, _params?: any): Promise<any> => replies[method] ?? {}),
      onEvent: { addListener: (l: Listener) => events.push(l) },
      onDetach: { addListener: (l: Listener) => detached.push(l) },
    },
    scripting: { executeScript: vi.fn(async (_opts?: any): Promise<any> => [{ result: { width: 1000, height: 800, extra: 0, dpr: 1 } }]) },
    tabs: {
      onRemoved: { addListener: (l: Listener) => removed.push(l) },
      get: vi.fn(async (id: number) => ({ id, active: true, windowId: 1, title: "T", url: "https://a.it" })),
      query: vi.fn(async () => []),
      captureVisibleTab: vi.fn(async () => "data:image/jpeg;base64,VISIBLE"),
    },
  };
  return {
    chrome,
    attached,
    emit: (tabId: number, method: string, params: unknown) => events.forEach((l) => l({ tabId }, method, params)),
    userDetach: (tabId: number) => {
      attached.delete(tabId);
      detached.forEach((l) => l({ tabId }, "canceled_by_user"));
    },
  };
}
