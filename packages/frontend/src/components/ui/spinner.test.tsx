import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PageLoading } from "@/components/PageLoading";
import { Spinner } from "./spinner";

describe("Spinner", () => {
  it("announces itself on its own", () => {
    render(<Spinner />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  });

  it("adds nothing to a labelled button when hidden", () => {
    render(<button><Spinner aria-hidden /> Upload</button>);
    expect(screen.getByRole("button", { name: "Upload" })).toBeTruthy();
    expect(screen.queryByRole("status", { hidden: true })).toBeNull();
  });

  it("leaves one announcement on a loading page", () => {
    render(<PageLoading />);
    expect(screen.getAllByRole("status", { hidden: true })).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toContain("Loading…");
  });
});
