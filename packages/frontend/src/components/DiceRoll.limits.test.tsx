import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/wysiwyg/context/RendererContext", () => ({ useRendererCtx: () => ({}) }));

import { DiceRoll } from "./DiceRoll";

async function rolled(notation: string) {
  const { container } = render(<DiceRoll notation={notation} />);
  await userEvent.click(screen.getByRole("button"));
  return container;
}

async function breakdown() {
  await userEvent.hover(screen.getByRole("button"));
  return waitFor(() => {
    const card = document.querySelector<HTMLElement>("[data-slot=hover-card-content]");
    expect(card).not.toBeNull();
    return card!.textContent!;
  });
}

describe("DiceRoll limits", () => {
  it("says why a huge roll was refused", async () => {
    expect((await rolled("9999999d6")).textContent).toBe("dice: 9999999d6 (too big to roll: the limit is 10,000 dice)");
  });

  it("still marks a formula it can't read, without the limit", async () => {
    expect((await rolled("2d6+")).textContent).toBe("dice: 2d6+");
  });

  it("lists every die of a 500-dice roll", async () => {
    await rolled("500d1");
    expect((await breakdown()).match(/1(?=[,\]])/g)).toHaveLength(500);
  });

  it("lists the first 500 dice of a bigger roll", async () => {
    await rolled("2000d1");
    const text = await breakdown();
    expect(text).toContain("1, … 1,500 more] = 2000");
    expect(text.match(/1(?=,)/g)).toHaveLength(501); // 500 dice and the comma in "1,500"
  });

  it("cuts a long list of table results on the chip", async () => {
    expect((await rolled("600d[red]")).textContent).toMatch(/red, red, … 100 more$/);
  });
});
