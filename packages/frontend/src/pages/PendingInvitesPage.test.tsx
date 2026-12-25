import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { PendingInvitesPage } from "./PendingInvitesPage";

const toastSpy = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));

const invites = [
  { id: "i1", type: "site", role: "editor", inviterName: "Alice", createdAt: "", projectId: "p1", projectName: "Handbook" },
  { id: "i2", type: "org", role: "admin", inviterName: "Bob", createdAt: "", organizationId: "o1", organizationName: "Acme" },
];
let status: number;
let calls: string[];

function renderPage() {
  render(
    <MemoryRouter initialEntries={["/invites"]}>
      <Routes>
        <Route path="/invites" element={<PendingInvitesPage />} />
        <Route path="/projects/p1" element={<div>SITE</div>} />
        <Route path="/orgs/o1" element={<div>ORG</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
const row = async (name: string) => within((await screen.findByText(name)).closest("li")!);

beforeEach(() => {
  toastSpy.mockReset();
  status = 200;
  calls = [];
  window.localStorage.setItem("token", "t");
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? "GET"} ${url} ${new Headers(init.headers).get("Authorization")}`);
    if (url === "/api/pending-invites") return new Response(JSON.stringify({ ok: true, data: invites }));
    return new Response(JSON.stringify({ ok: status === 200 }), { status });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("PendingInvitesPage", () => {
  it("lists site and organization invites with their roles", async () => {
    renderPage();
    expect((await row("Handbook")).getByText("Editor")).toBeInTheDocument();
    expect((await row("Acme")).getByText("Admin")).toBeInTheDocument();
  });

  it("opens the site after accepting its invite", async () => {
    renderPage();
    await userEvent.click((await row("Handbook")).getByRole("button", { name: "Accept" }));
    expect(await screen.findByText("SITE")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("POST /api/pending-invites/i1/accept Bearer t");
  });

  it("opens the organization after accepting its invite", async () => {
    renderPage();
    await userEvent.click((await row("Acme")).getByRole("button", { name: "Accept" }));
    expect(await screen.findByText("ORG")).toBeInTheDocument();
    expect(calls.at(-1)).toBe("POST /api/pending-invites/i2/accept?type=org Bearer t");
  });

  it("removes a declined invite and announces it", async () => {
    renderPage();
    await userEvent.click((await row("Acme")).getByRole("button", { name: "Decline" }));
    expect(await screen.findByText("Declined invite to Acme.")).toBeInTheDocument();
    expect(screen.queryByText("Acme")).not.toBeInTheDocument();
    expect(calls.at(-1)).toBe("DELETE /api/pending-invites/i2?type=org Bearer t");
  });

  it.each(["Accept", "Decline"])("keeps the invite when %s fails", async action => {
    status = 500;
    renderPage();
    await userEvent.click((await row("Handbook")).getByRole("button", { name: action }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith({
      title: `Could not ${action.toLowerCase()} the invite.`, description: "Please try again.", variant: "destructive",
    }));
    expect(screen.getByText("Handbook")).toBeInTheDocument();
  });
});
