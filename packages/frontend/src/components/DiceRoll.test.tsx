import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("@/components/wysiwyg/context/RendererContext", () => ({ useRendererCtx: () => ({}) }));

import { DiceRoll } from "./DiceRoll";

afterEach(() => vi.restoreAllMocks());

/** Rolls `notation` with fixed random values and returns the breakdown card. */
async function breakdown(notation: string, randoms: number[]) {
  let i = 0;
  vi.spyOn(Math, "random").mockImplementation(() => randoms[i++ % randoms.length]);
  render(<DiceRoll notation={notation} />);
  await userEvent.click(screen.getByRole("button"));
  const chip = screen.getByRole("button");
  await userEvent.hover(chip);
  const content = await waitFor(() => {
    const card = document.querySelector<HTMLElement>("[data-slot=hover-card-content]");
    expect(card).not.toBeNull();
    return card!;
  });
  const coloured = (cls: string) => within(content).queryAllByText(/./, { selector: `.${cls}` }).map(el => el.textContent);
  return { chip: chip.textContent, text: content.textContent, green: coloured("text-emerald-700"), red: coloured("text-red-700") };
}

describe("DiceRoll breakdown", () => {
  it.each([
    ["2d6+1", [0.1, 0.9]],
    ["1d[red,blue]", [0.9]],
    ["4d6>4f<2", [0.1, 0.5, 0.7, 0.9]],
    ["{4d6+2d8}>4f<2", [0.1, 0.5, 0.7, 0.9]],
    ["{4d6+2d8}kh2", [0.1, 0.5, 0.7, 0.9]],
    ["{2d6,1d8}>6f<3", [0.1, 0.05, 0.9]],
    ["{2d6,1d8}kh1", [0.1, 0.05, 0.9]],
  ])("explains %s", async (notation, randoms) => {
    expect(await breakdown(notation, randoms)).toMatchSnapshot();
  });
});
