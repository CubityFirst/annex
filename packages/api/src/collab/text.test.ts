import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import { changedSpan, mergeSavedText, replaceText } from "./text";

describe("replaceText", () => {
  it.each([
    ["abc", "abc"], ["", "new"], ["old", ""], ["aaa", "aa"], ["one two three", "one 2 three"],
    // These emoji share their first or last UTF-16 unit.
    ["x\u{1F600}y", "x\u{1F601}y"], ["\u{1F600}", "\u{1FA00}"], ["\u{1F600}\u{1F600}", "\u{1F600}"],
  ])("turns %j into %j", (before, after) => {
    const text = new Y.Doc().getText("content");
    text.insert(0, before);
    replaceText(text, after);
    expect(text.toString()).toBe(after);
  });

  it("only touches the part that differs", () => {
    expect(changedSpan("one two three", "one 2 three")).toEqual({ from: 4, to: 7, insert: "2" });
  });
});

describe("mergeSavedText", () => {
  it("keeps both when the save and the live edits are in different places", () => {
    expect(mergeSavedText("a b c", "A b c", "a b c!")).toBe("A b c!");
    expect(mergeSavedText("a b c", "a b C", "new a b c")).toBe("new a b C");
  });
  it("lets the save win where they overlap", () => {
    expect(mergeSavedText("a b c", "a X c", "a Y c")).toBe("a X c");
  });
  it("leaves live edits alone when the save changed nothing", () => {
    expect(mergeSavedText("a", "a", "a b")).toBe("a b");
  });
});
