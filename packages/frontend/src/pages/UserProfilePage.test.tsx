import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route, Outlet, useLocation } from "react-router-dom";
import { UserProfilePage } from "./UserProfilePage";
import { UserProfileCard } from "@/components/UserProfileCard";

const profile = {
  userId: "u2", name: "Alice", createdAt: "2026-01-02T12:00:00Z",
  sharedProjects: [{ id: "p1", name: "Handbook", theirRole: "limited" }],
  favouriteSites: [
    { id: "f1", name: "With logo", vanitySlug: null, logoSquareUpdatedAt: "v1", note: null },
    { id: "f2", name: "No logo", vanitySlug: null, logoSquareUpdatedAt: null, note: "nice" },
  ],
};

beforeEach(() => {
  window.localStorage.setItem("token", "t");
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const id = url.split("/").at(-1);
    const data = url === "/api/me" ? { userId: "me" } : { ...profile, userId: id, name: id === "me" ? "Me" : "Alice" };
    return new Response(JSON.stringify({ ok: true, data }));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

function Location() {
  const l = useLocation();
  return <output>{l.pathname + l.hash}</output>;
}

function renderAt(userId: string, state?: unknown) {
  return render(
    <MemoryRouter initialEntries={[{ pathname: `/u/${userId}`, state }]}>
      <Routes>
        <Route element={<Outlet context={{ currentUser: { id: "me", name: "Me" } }} />}>
          <Route path="/u/:userId" element={<UserProfilePage />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe("UserProfilePage", () => {
  it("offers Report, not Edit, on someone else's full page", async () => {
    renderAt("u2");
    expect(await screen.findByRole("button", { name: "Report user" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit profile" })).not.toBeInTheDocument();
    expect(screen.getByText("Limited")).toBeInTheDocument();
    expect(screen.getByText(`Member since ${new Date(profile.createdAt).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })}`)).toBeInTheDocument();
  });

  it("offers Edit, not Report, on your own full page", async () => {
    renderAt("me");
    expect(await screen.findByRole("button", { name: "Edit profile" })).toBeInTheDocument();
    expect(await screen.findByText("Your sites")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Report user" })).not.toBeInTheDocument();
  });

  it("opens as a card over the previous page when coming from inside the app", async () => {
    renderAt("u2", { backgroundLocation: { pathname: "/" } });
    expect(await screen.findByRole("dialog", { name: "Alice's profile" })).toBeInTheDocument();
    expect(await screen.findByText(/^Member since/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Report user" })).toBeInTheDocument());
  });
});

describe("UserProfileCard", () => {
  it.each([
    ["View your public profile", "/u/me"],
    ["Account settings", "/settings"],
    ["Security & sessions", "/settings#security"],
  ])("closes and opens %s from your own card", async (label, target) => {
    render(
      <MemoryRouter>
        <UserProfileCard userId="me" name="Me"><button>open card</button></UserProfileCard>
        <Location />
      </MemoryRouter>,
    );
    await userEvent.click(screen.getByRole("button", { name: "open card" }));
    await userEvent.click(await screen.findByRole("button", { name: label }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText(target)).toBeInTheDocument();
  });
});
