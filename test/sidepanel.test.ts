// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../extension/src/sidepanel/markdown";
import { describeUpdate } from "../extension/src/sidepanel/updates";

const html = (src: string) => {
  const div = document.createElement("div");
  div.append(renderMarkdown(src));
  return div;
};

describe("renderMarkdown", () => {
  it("never turns input into markup", () => {
    const div = html('<img src=x onerror="a()"> **<b>x</b>** `<i>`');
    expect(div.querySelector("img, b, i")).toBeNull();
    expect(div.textContent).toBe('<img src=x onerror="a()"> <b>x</b> <i>');
  });

  it("renders fences, including an unclosed fence while streaming", () => {
    expect(html("a\n```js\nx<1\n```\nb").innerHTML).toBe("a<br><pre><code>x&lt;1</code></pre><br>b");
    expect(html("```\ncode").innerHTML).toBe("<pre><code>code</code></pre>");
  });

  it("renders inline code, bold and http links only", () => {
    expect(html("`x` **b** [l](https://a.it)").innerHTML).toBe(
      '<code>x</code> <strong>b</strong> <a href="https://a.it" target="_blank" rel="noopener noreferrer">l</a>',
    );
    for (const bad of ["[l](javascript:alert(1))", "[l](data:text/html,x)", "[l](JAVASCRIPT:x)"]) {
      const div = html(bad);
      expect(div.querySelector("a")).toBeNull();
      expect(div.textContent).toBe(bad);
    }
  });
});

describe("describeUpdate", () => {
  it("maps ACP session updates", () => {
    expect(describeUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } })).toEqual({ kind: "agent-text", text: "hi" });
    expect(describeUpdate({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Read file", status: "pending" })).toEqual({ kind: "tool", id: "t1", title: "Read file", status: "pending" });
    expect(describeUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" })).toEqual({ kind: "tool", id: "t1", title: undefined, status: "completed" });
    expect(describeUpdate({ sessionUpdate: "plan", entries: [{ content: "a", status: "pending", priority: "high" }] })).toEqual({ kind: "plan", entries: [{ content: "a", status: "pending" }] });
    expect(describeUpdate({ sessionUpdate: "notice", text: "n" })).toEqual({ kind: "notice", text: "n" });
    expect(describeUpdate({ sessionUpdate: "available_commands_update" })).toBeNull();
  });
});
