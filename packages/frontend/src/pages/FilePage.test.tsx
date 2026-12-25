import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { FilePage } from "./FilePage";
import { TooltipProvider } from "@/components/ui/tooltip";

const LIMIT = 512 * 1024;
let bytes: Uint8Array;
let honoursRange: boolean;
let ranges: (string | null)[];

beforeEach(() => {
  honoursRange = true;
  ranges = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.endsWith("/content")) {
      return Response.json({ ok: true, data: { id: "f1", name: "notes.log", mime_type: "text/plain", size: bytes.length, project_id: "p1", folder_id: null, uploaded_by: "u1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" } });
    }
    const range = new Headers(init?.headers).get("Range");
    ranges.push(range);
    const end = range && honoursRange ? Number(range.split("-")[1]) + 1 : null;
    return new Response(bytes.slice(0, end ?? undefined) as BodyInit, { status: end ? 206 : 200 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

function open() {
  return render(
    <TooltipProvider>
      <MemoryRouter initialEntries={["/projects/p1/files/f1"]}>
        <Routes>
          <Route element={<Outlet context={{ setBreadcrumbs: vi.fn(), projectName: "Site", myRole: "owner", theme: "dark", customColor: null, headerActionSlot: null }} />}>
            <Route path="/projects/:projectId/files/:fileId" element={<FilePage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </TooltipProvider>,
  );
}
const preview = async () => (await waitFor(() => {
  const code = document.querySelector("pre code");
  if (!code) throw new Error("no preview yet");
  return code;
})).textContent!;

describe("FilePage text preview", () => {
  it("downloads a small file whole", async () => {
    bytes = new TextEncoder().encode("héllo\nworld");
    open();
    expect(await preview()).toBe("héllo\nworld");
    expect(ranges).toEqual([null]);
    expect(screen.queryByText(/Preview truncated/)).not.toBeInTheDocument();
  });

  it("opens a file that failed to load by itself once it can", async () => {
    bytes = new TextEncoder().encode("hello");
    const working = fetch;
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    open();
    expect(await screen.findByText("Couldn't load this file")).toBeInTheDocument();
    vi.stubGlobal("fetch", working);
    act(() => { window.dispatchEvent(new Event("online")); });
    expect(await preview()).toBe("hello");
  });

  it("shows an empty file as an empty preview", async () => {
    bytes = new Uint8Array();
    open();
    expect(await preview()).toBe("");
  });

  // "é" is two bytes, so after one "a" the limit falls in the middle of one.
  it.each([["asks only for the part it shows", true], ["cuts the file itself when the server sends all of it", false]])("%s", async (_name, honoured) => {
    honoursRange = honoured;
    bytes = new TextEncoder().encode(`a${"é".repeat(LIMIT)}`);
    open();
    const text = await preview();
    expect(ranges).toEqual([`bytes=0-${LIMIT - 1}`]);
    expect(text.length).toBe(LIMIT / 2);
    expect(text.endsWith("é")).toBe(true);
    expect(screen.getByText(/Preview truncated at 512/)).toBeInTheDocument();
  });
});
