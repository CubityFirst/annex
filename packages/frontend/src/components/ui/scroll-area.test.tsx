import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { ScrollArea } from "./scroll-area";

describe("ScrollArea", () => {
  it("shows new children without rewriting Radix's style tag", () => {
    const { container, rerender } = render(<ScrollArea>one<ScrollArea>inner one</ScrollArea></ScrollArea>);
    const rules = [...container.querySelectorAll("style")].map(s => s.firstChild);
    expect(rules).toHaveLength(2);
    rerender(<ScrollArea>two<ScrollArea>inner two</ScrollArea></ScrollArea>);
    expect(screen.getByText("two")).toBeInTheDocument();
    expect(screen.getByText("inner two")).toBeInTheDocument();
    // A rewrite makes the browser restyle the whole page.
    expect([...container.querySelectorAll("style")].map(s => s.firstChild)).toEqual(rules);
    [...container.querySelectorAll("style")].forEach((s, i) => expect(s.firstChild).toBe(rules[i]));
  });
});
