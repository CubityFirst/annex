import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import * as pages from "./lazyPages";
import { App, preloadRoute } from "./App";

// Stand-ins for the real pages: only the routing around them is under test.
vi.mock("./lazyPages", async importOriginal => {
  const names = Object.keys(await importOriginal<object>());
  const { Outlet } = await import("react-router-dom");
  const stub = (name: string) => Object.assign(
    ({ onLoadError }: { onLoadError?: () => void }) => (
      <div>
        <button onClick={onLoadError}>{name}</button>
        {name === "DocsLayout" && <Outlet />}
      </div>
    ),
    { preload: vi.fn(async () => {}) },
  );
  return Object.fromEntries(names.map(name => [name, stub(name)]));
});

// Needs matchMedia, which jsdom lacks.
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));

const preloaded = () =>
  Object.entries(pages).filter(([, page]) => vi.mocked(page.preload).mock.calls.length > 0).map(([name]) => name).sort();

beforeEach(() => vi.clearAllMocks());

it.each([
  ["/", ["LandingPage"]],
  ["/s/my-site/doc-1", ["PublicDocPage"]],
  ["/dashboard", ["DashboardPage", "DocsLayout"]],
  ["/projects/p1/docs/new", ["DocPage", "DocsLayout"]],
  ["/@someone", ["DocsLayout", "HandleProfilePage"]],
  ["/login", []],
])("preloads only what %s needs", async (path, expected) => {
  await preloadRoute(path);
  expect(preloaded()).toEqual(expected);
});

it("goes back to the page underneath when a profile modal's code can't load", () => {
  const underneath = { pathname: "/projects/p1/docs/d1", search: "", hash: "", state: null, key: "a" };
  render(
    <MemoryRouter initialEntries={["/projects/p1/docs/d1", { pathname: "/u/u1", state: { backgroundLocation: underneath } }]}>
      <App />
    </MemoryRouter>,
  );
  const editor = screen.getByText("DocPage");
  act(() => screen.getByText("UserProfilePage").click());
  expect(screen.queryByText("UserProfilePage")).toBeNull();
  // Same DOM node: the page underneath was never remounted.
  expect(screen.getByText("DocPage")).toBe(editor);
});
