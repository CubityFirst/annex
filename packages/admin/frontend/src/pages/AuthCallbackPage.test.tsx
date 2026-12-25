import { describe, it, expect, vi, beforeEach } from "vitest";
import { StrictMode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { AuthCallbackPage } from "./AuthCallbackPage";
import { getToken } from "@/lib/auth";

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
});

// /api/auth/callback hands the outcome over in the URL fragment of the real
// window location. Uses the REAL api module (fetch stubbed), so the
// per-attempt exchange promise cache is part of what's under test.
function renderComplete(fragment: string, onAuthenticated = vi.fn()) {
  window.history.replaceState(null, "", `/auth/complete#${fragment}`);
  render(
    <StrictMode>
      <MemoryRouter initialEntries={["/auth/complete"]}>
        <Routes>
          <Route path="/auth/complete" element={<AuthCallbackPage onAuthenticated={onAuthenticated} />} />
          <Route path="/" element={<div>HOME</div>} />
          <Route path="/audit" element={<div>AUDIT</div>} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
  return onAuthenticated;
}

describe("AuthCallbackPage (/auth/complete)", () => {
  it("exchanges the code ONCE despite StrictMode's dev double-mount, stores the token, navigates", async () => {
    fetchMock.mockImplementation(async () => Response.json({ ok: true, data: { token: "minted-token" } }));
    const onAuthenticated = renderComplete("status=ok&attempt=a1");

    await waitFor(() => expect(screen.getByText("HOME")).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // No code in the request or the URL: the HttpOnly handoff cookie carries it.
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/exchange?attempt=a1", { method: "POST" });
    expect(getToken()).toBe("minted-token");
    expect(onAuthenticated).toHaveBeenCalled();
    expect(screen.queryByText(/didn't complete/)).not.toBeInTheDocument();
  });

  it("goes to the return path carried in the fragment, but never off-site", async () => {
    fetchMock.mockImplementation(async () => Response.json({ ok: true, data: { token: "t" } }));
    renderComplete("status=ok&attempt=a2&return_to=%2Faudit");
    await waitFor(() => expect(screen.getByText("AUDIT")).toBeInTheDocument());
    cleanup();
    renderComplete("status=ok&attempt=a5&return_to=https%3A%2F%2Fevil.test");
    await waitFor(() => expect(screen.getByText("HOME")).toBeInTheDocument());
  });

  it("cleans the fragment from the address bar", async () => {
    fetchMock.mockImplementation(async () => Response.json({ ok: true, data: { token: "t" } }));
    renderComplete("status=ok&attempt=a3&return_to=%2Fsecret");
    await waitFor(() => expect(window.location.hash).toBe(""));
  });

  it("explains a missing admin role and offers a fresh sign-in", async () => {
    renderComplete("error=not_admin");
    expect(await screen.findByText(/does not have admin access/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /try again/i })).toHaveAttribute("href", "/api/auth/login?prompt=login");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("explains a consumed/expired code", async () => {
    fetchMock.mockImplementation(async () => Response.json({ ok: false, error: "invalid_code" }, { status: 400 }));
    renderComplete("status=ok&attempt=a4");
    expect(await screen.findByText(/took too long or was already used/)).toBeInTheDocument();
    expect(getToken()).toBeNull();
  });
});
