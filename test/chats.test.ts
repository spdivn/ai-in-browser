import { describe, expect, it } from "vitest";
import { MAX_CHATS, recordChat, renameChat } from "../extension/src/chats";

describe("recordChat", () => {
  it("adds a new chat titled with the first prompt line, newest first", () => {
    const list = recordChat([{ id: "a", title: "A", updatedAt: 1 }], "b", "  Riassumi la pagina\naltro", 5);
    expect(list).toEqual([
      { id: "b", title: "Riassumi la pagina", updatedAt: 5 },
      { id: "a", title: "A", updatedAt: 1 },
    ]);
  });

  it("keeps the original title and moves an existing chat to the top", () => {
    const list = recordChat(
      [
        { id: "a", title: "A", updatedAt: 1 },
        { id: "b", title: "B", updatedAt: 2 },
      ],
      "a",
      "altro",
      9,
    );
    expect(list).toEqual([
      { id: "a", title: "A", updatedAt: 9 },
      { id: "b", title: "B", updatedAt: 2 },
    ]);
  });

  it("truncates long titles and caps the list", () => {
    const many = Array.from({ length: MAX_CHATS }, (_, i) => ({ id: `c${i}`, title: "x", updatedAt: i }));
    const list = recordChat(many, "new", "y".repeat(200), 999);
    expect(list).toHaveLength(MAX_CHATS);
    expect(list[0]!.title).toHaveLength(80);
    expect(list[0]!.title.endsWith("…")).toBe(true);
  });
});

describe("renameChat", () => {
  it("stores the generated title, which later prompts keep", () => {
    const list = renameChat(
      [
        { id: "a", title: "ciao, mi serve…", updatedAt: 1 },
        { id: "b", title: "B", updatedAt: 2 },
      ],
      "a",
      "  Storia del Colosseo  ",
    );
    expect(list[0]).toEqual({ id: "a", title: "Storia del Colosseo", updatedAt: 1, named: true });
    expect(recordChat(list, "a", "altro", 5)[0]).toEqual({ id: "a", title: "Storia del Colosseo", updatedAt: 5, named: true });
    expect(renameChat(list, "zzz", "X")).toBe(list);
    expect(renameChat(list, "b", "   ")).toBe(list);
  });
});
