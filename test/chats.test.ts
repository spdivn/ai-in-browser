import { describe, expect, it } from "vitest";
import { MAX_CHATS, recordChat } from "../extension/src/chats";

describe("recordChat", () => {
  it("adds a new chat titled with the first prompt line, newest first", () => {
    const list = recordChat([{ id: "a", title: "A", updatedAt: 1 }], "b", "  Riassumi la pagina\naltro", 5);
    expect(list).toEqual([{ id: "b", title: "Riassumi la pagina", updatedAt: 5 }, { id: "a", title: "A", updatedAt: 1 }]);
  });

  it("keeps the original title and moves an existing chat to the top", () => {
    const list = recordChat([{ id: "a", title: "A", updatedAt: 1 }, { id: "b", title: "B", updatedAt: 2 }], "a", "altro", 9);
    expect(list).toEqual([{ id: "a", title: "A", updatedAt: 9 }, { id: "b", title: "B", updatedAt: 2 }]);
  });

  it("truncates long titles and caps the list", () => {
    const many = Array.from({ length: MAX_CHATS }, (_, i) => ({ id: `c${i}`, title: "x", updatedAt: i }));
    const list = recordChat(many, "new", "y".repeat(200), 999);
    expect(list).toHaveLength(MAX_CHATS);
    expect(list[0]!.title).toHaveLength(80);
    expect(list[0]!.title.endsWith("…")).toBe(true);
  });
});
