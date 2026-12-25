import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet, Route, Routes, useNavigate } from "react-router-dom";

// Runs the real apiFetchJson: only the browser's fetch is faked.
const toastSpy = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: toastSpy }) }));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ mode, value, onChange }: { mode: string; value: string; onChange?: (v: string) => void }) =>
    mode === "reading"
      ? <div data-testid="reading">{value}</div>
      : <textarea aria-label="Body" value={value} onChange={e => onChange?.(e.target.value)} />,
}));

import { TestRouter } from "@/test/TestRouter";
import { DocPage } from "./DocPage";

const OFFLINE = "Could not connect to the server.";
const drop = () => Promise.reject(new TypeError("Failed to fetch"));
const json = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify({ ok: status < 400, data }), { status }));
const failures: [string, () => Promise<Response>][] = [["a dropped connection", drop], ["a 500", () => json(null, 500)]];

const docRow = (id: string) => ({ id, title: `Page ${id}`, content: `Text of ${id}`, folder_id: null, updated_at: "2026-01-01T00:00:00Z", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "owner" });
const REVISION = { id: "r1", editor_id: "u1", editor_name: "Ann", created_at: "2026-01-01T00:00:00Z", changelog: null, contributors: null, title: "Page d1" };

// Replies for one test, checked before the working defaults.
let override: (url: string, method: string, signal?: AbortSignal | null) => Promise<Response> | undefined;
let go: (path: string) => void;

const STABLE = { docs: [], folders: [], setBreadcrumbs: () => {}, updateDocTitle: () => {}, addDoc: () => {} };
function Layout() {
  const navigate = useNavigate();
  go = path => navigate(path);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setSlot} />
      <Outlet context={{ ...STABLE, headerActionSlot: slot, projectName: "Site", projectPublishedAt: null, changelogMode: "off", aiEnabled: false, aiSummarizationType: "manual", projectFeatures: 0, currentUser: null }} />
    </>
  );
}

function renderDoc(path = "/projects/p1/docs/d1") {
  render(
    <TestRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/projects/:projectId/docs/new" element={<DocPage />} />
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
        </Route>
      </Routes>
    </TestRouter>,
  );
}
async function openDoc() {
  renderDoc();
  await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent("Text of d1"));
}

beforeEach(() => {
  toastSpy.mockReset();
  override = () => undefined;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = String(input).split("?")[0];
    const custom = override(url, init?.method ?? "GET", init?.signal);
    if (custom) return custom;
    if (url.endsWith("/revisions")) return json([REVISION]);
    if (url.endsWith("/revisions/r1")) return json({ ...REVISION, content: "Old text" });
    return json(docRow(url.split("/")[3]));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DocPage history when a request fails", () => {
  it.each(failures)("stops the placeholders and says so on %s, and opens on the next try", async (_name, reply) => {
    await openDoc();
    override = url => (url.endsWith("/revisions") ? reply() : undefined);
    await userEvent.click(screen.getByTitle("View history"));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't load the history.", variant: "destructive" })));
    await waitFor(() => expect(screen.queryByTestId("history-loading")).toBeNull());

    override = () => undefined;
    await userEvent.click(screen.getByTitle("View history"));
    expect(await screen.findByRole("button", { name: /Ann/ })).toBeEnabled();
  });

  it.each(failures)("re-enables the rows and says so when a version fails on %s", async (_name, reply) => {
    await openDoc();
    await userEvent.click(screen.getByTitle("View history"));
    const row = await screen.findByRole("button", { name: /Ann/ });
    override = url => (url.endsWith("/revisions/r1") ? reply() : undefined);
    await userEvent.click(row);
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't open that version." })));
    expect(row).toBeEnabled();
  });

  it("ignores a late history failure for a document the user has left", async () => {
    await openDoc();
    let fail!: (e: Error) => void;
    override = url => (url === "/api/docs/d1/revisions" ? new Promise((_, reject) => { fail = reject; }) : undefined);
    await userEvent.click(screen.getByTitle("View history"));
    act(() => go("/projects/p1/docs/d2"));
    await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent("Text of d2"));
    await act(async () => { fail(new TypeError("Failed to fetch")); });
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("ignores a late version reply for a document the user has left", async () => {
    await openDoc();
    let reply!: (r: Response) => void;
    override = url => (url.endsWith("/revisions/r1") ? new Promise(resolve => { reply = resolve; }) : undefined);
    await userEvent.click(screen.getByTitle("View history"));
    await userEvent.click(await screen.findByRole("button", { name: /Ann/ }));
    act(() => go("/projects/p1/docs/d2"));
    await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent("Text of d2"));
    const late = await json({ ...REVISION, content: "Old text" });
    await act(async () => { reply(late); });
    expect(screen.getByTestId("reading")).toHaveTextContent("Text of d2");
    // The rows of the document now open aren't left disabled either.
    await userEvent.click(screen.getByTitle("View history"));
    expect(await screen.findByRole("button", { name: /Ann/ })).toBeEnabled();
  });
});

describe("DocPage writes when a request fails", () => {
  it.each(failures)("the publish toggle says so on %s", async (_name, reply) => {
    await openDoc();
    await userEvent.click(screen.getByTitle("More actions"));
    await userEvent.click(await screen.findByTitle("Document settings"));
    override = (_url, method) => (method === "PUT" ? reply() : undefined);
    await userEvent.click(await screen.findByRole("button", { name: "Publish" }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not update publish state.", variant: "destructive" })));
    expect(screen.getByRole("button", { name: "Publish" })).toBeEnabled();
  });

  it("a dropped save keeps the draft and the editor open", async () => {
    await openDoc();
    await userEvent.click(screen.getByTitle("Edit document"));
    const body = screen.getByLabelText("Body");
    await userEvent.type(body, " plus my edit");
    override = (_url, method) => (method === "PUT" ? drop() : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(OFFLINE);
    expect(screen.getByLabelText("Body")).toHaveValue("Text of d1 plus my edit");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });

  it("a save that never gets an answer is given up on, keeps the draft, and works on the next try", async () => {
    await openDoc();
    await userEvent.click(screen.getByTitle("Edit document"));
    await userEvent.type(screen.getByLabelText("Body"), " plus my edit");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    override = (_url, method, signal) => (method === "PUT"
      ? new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason)))
      : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    vi.useRealTimers();
    expect(await screen.findByRole("alert")).toHaveTextContent(OFFLINE);
    expect(screen.getByLabelText("Body")).toHaveValue("Text of d1 plus my edit");

    // The first try did arrive, so the server sees no change and leaves out the text.
    const { content: _same, ...unchanged } = docRow("d1");
    override = (_url, method) => (method === "PUT" ? json(unchanged) : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByTestId("reading")).toHaveTextContent("Text of d1 plus my edit");
  });

  it.each([
    ["an existing document", "/projects/p1/docs/d1"],
    ["a new document", "/projects/p1/docs/new"],
  ])("holds the typing, which would be lost, while %s is saving", async (_name, path) => {
    renderDoc(path);
    if (!path.endsWith("new")) await userEvent.click(await screen.findByTitle("Edit document"));
    await userEvent.type(await screen.findByLabelText("Body"), " more");
    let fail!: () => void;
    override = (_url, method) => (method === "GET" ? undefined : new Promise((_, reject) => { fail = () => reject(new TypeError("Failed to fetch")); }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByLabelText("Body").closest("[inert]")).not.toBeNull();
    expect(screen.getByLabelText("Document title")).toHaveAttribute("readonly");
    await act(async () => fail());
    expect(screen.getByLabelText("Body").closest("[inert]")).toBeNull();
    expect(screen.getByLabelText("Document title")).not.toHaveAttribute("readonly");
  });

  it("a save the server rejects asks to try again, not the server's own words", async () => {
    await openDoc();
    await userEvent.click(screen.getByTitle("Edit document"));
    await userEvent.type(screen.getByLabelText("Body"), "!");
    override = (_url, method) => (method === "PUT"
      ? Promise.resolve(new Response(JSON.stringify({ ok: false, error: "Internal server error" }), { status: 500 }))
      : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to save. Please try again.");
  });

  it("a dropped first save of a new document keeps the draft", async () => {
    renderDoc("/projects/p1/docs/new");
    await userEvent.type(await screen.findByLabelText("Body"), "Fresh text");
    override = (_url, method) => (method === "POST" ? drop() : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(OFFLINE);
    expect(screen.getByLabelText("Body")).toHaveValue("Fresh text");
  });

  it.each(failures)("doesn't call the document missing on %s", async (_name, reply) => {
    override = reply;
    renderDoc();
    expect(await screen.findByText("Couldn't load this document")).toBeInTheDocument();
    expect(screen.queryByText("This document isn't available")).toBeNull();
  });
});

it.each(failures)("a document that failed to load on %s opens by itself once it can", async (_name, reply) => {
  override = url => (url === "/api/docs/d1" ? reply() : undefined);
  renderDoc();
  expect(await screen.findByText("Couldn't load this document")).toBeTruthy();
  override = () => undefined;
  act(() => { window.dispatchEvent(new Event("online")); });
  expect(await screen.findByTestId("reading")).toHaveTextContent("Text of d1");
});

it("asks once at a time, so a late answer can't replace a document that is open", async () => {
  const waiting: ((r: Response) => void)[] = [];
  override = url => (url === "/api/docs/d1" ? drop() : undefined);
  renderDoc();
  await screen.findByText("Couldn't load this document");
  override = url => (url === "/api/docs/d1" ? new Promise(resolve => { waiting.push(resolve); }) : undefined);
  for (const event of ["online", "focus", "online"]) act(() => { window.dispatchEvent(new Event(event)); });
  expect(waiting).toHaveLength(1);
  const reply = await json(docRow("d1"));
  await act(async () => waiting[0](reply));
  expect(await screen.findByTestId("reading")).toHaveTextContent("Text of d1");
  act(() => { window.dispatchEvent(new Event("focus")); });
  expect(waiting).toHaveLength(1);
});
