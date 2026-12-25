import { it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AcceptInvitePage } from "./AcceptInvitePage";

afterEach(() => vi.unstubAllGlobals());

const reply = (status: number) => async () => new Response(JSON.stringify({ ok: false }), { status });

it.each([
  ["the server fails", reply(500), "Couldn’t load this invite"],
  ["the connection drops", async () => { throw new TypeError("Failed to fetch"); }, "Couldn’t load this invite"],
  ["the link doesn't exist", reply(404), "Invalid invite"],
])("when %s, says so", async (_name, fetch, title) => {
  vi.stubGlobal("fetch", vi.fn(fetch));
  render(
    <MemoryRouter initialEntries={["/invite/abc"]}>
      <Routes><Route path="/invite/:token" element={<AcceptInvitePage />} /></Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByRole("heading", { name: title })).toBeInTheDocument();
  expect(!!screen.queryByRole("button", { name: "Try again" })).toBe(title !== "Invalid invite");
});
