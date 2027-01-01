import { useState } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Outlet, Route, RouterProvider, Routes, useLocation, type Location } from "react-router-dom";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/components/UserAvatar", () => ({ UserAvatar: () => null }));
vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ mode, value, onChange, onCollabSaveState }: { mode: string; value: string; onChange?: (v: string) => void; onCollabSaveState?: (s: string) => void }) => {
    if (mode === "reading") return <div data-testid="reading">{value}</div>;
    setSaveState = s => onCollabSaveState?.(s);
    return <textarea aria-label="Body" value={value} onChange={e => onChange?.(e.target.value)} />;
  },
}));
// What the live session says about the typing (see CollabSaveState).
let setSaveState: (s: string) => void;
let live: boolean;

import { navigateSpa } from "@/components/wysiwyg/widgets/WikilinkWidget";
import { createAppRouter } from "@/lib/appRouter";
import { DocPage } from "./DocPage";

const docRow = (id: string) => ({ id, title: `Page ${id}`, content: `Text of ${id}`, folder_id: null, updated_at: "2026-01-01T00:00:00Z", published_at: null, show_heading: 1, show_last_updated: 1, myRole: "owner" });
const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
let finishSave: () => void;

const STABLE = { docs: [], folders: [], setBreadcrumbs: () => {}, updateDocTitle: () => {}, addDoc: () => {} };
function Layout() {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setSlot} />
      <Outlet context={{ ...STABLE, headerActionSlot: slot, projectName: "Site", projectPublishedAt: null, changelogMode: "off", aiEnabled: false, aiSummarizationType: "manual", projectFeatures: live ? 4 : 0, currentUser: live ? { id: "u1", name: "U" } : null }} />
    </>
  );
}

// Like App: the page under a profile card stays mounted.
function Pages() {
  const location = useLocation();
  const under = (location.state as { backgroundLocation?: Location } | null)?.backgroundLocation;
  return (
    <>
      <Routes location={under ?? location}>
        <Route element={<Layout />}>
          <Route path="/projects/:projectId/docs/new" element={<DocPage />} />
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
        </Route>
        <Route path="*" element={<p>Dashboard</p>} />
      </Routes>
      {under && <p>Profile card</p>}
    </>
  );
}

// The browser's real history (as jsdom has it), so Back works as it does live.
// One router for all tests, as the app has one per page load.
const router = createAppRouter(<Pages />);
const go = (to: string | number, state?: unknown) => act(async () => { await (typeof to === "number" ? router.navigate(to) : router.navigate(to, { state })); });
const question = () => screen.queryByRole("alertdialog");
const body = () => screen.getByLabelText("Body");

async function open(path: string) {
  await go("/dashboard");
  render(<RouterProvider router={router} />);
  await go(path);
}
async function editDoc() {
  await open("/projects/p1/docs/d1");
  await userEvent.click(await screen.findByRole("button", { name: /^edit/i }));
}
const type = (text: string) => fireEvent.change(body(), { target: { value: text } });

beforeEach(() => {
  live = false;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (init?.method === "PUT" || init?.method === "POST") {
      const sent = JSON.parse(init.body as string);
      return new Promise<Response>(resolve => { finishSave = () => resolve(json({ ...docRow("d1"), ...sent, id: init.method === "POST" ? "d9" : "d1" })); });
    }
    return Promise.resolve(json(docRow(String(input).split("?")[0].split("/")[3])));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("leaving a document with unsaved edits", () => {
  it.each([
    ["a link in the app", () => go("/projects/p1/docs/d2")],
    ["Back", () => go(-1)],
    ["a link inside the document", async () => act(async () => navigateSpa("/projects/p1/docs/d2"))],
  ])("asks first on %s, and keeps the text", async (_name, leave) => {
    await editDoc();
    type("My new text");
    await leave();
    await waitFor(() => expect(question()).toHaveTextContent("Leave without saving?"));
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(question()).toBeNull());
    expect(body()).toHaveValue("My new text");
    expect(window.location.pathname).toBe("/projects/p1/docs/d1");

    // It asks again the next time, and lets go when told to.
    await leave();
    await userEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(window.location.pathname).not.toBe("/projects/p1/docs/d1"));
    expect(question()).toBeNull();
    expect(screen.queryByLabelText("Body")).toBeNull();
  });

  it("asks for a new document too, but not after it is created", async () => {
    await open("/projects/p1/docs/new");
    type("First words");
    await go("/dashboard");
    await userEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => finishSave());
    await waitFor(() => expect(window.location.pathname).toBe("/projects/p1/docs/d9"));
    expect(question()).toBeNull();
  });

  it("goes where the user was going when a new document is created while it is asking", async () => {
    await open("/projects/p1/docs/new");
    type("First words");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await go("/dashboard");
    await waitFor(() => expect(question()).not.toBeNull());
    await act(async () => finishSave());
    expect(await screen.findByText("Dashboard")).toBeTruthy();
    expect(window.location.pathname).toBe("/dashboard");
    expect(question()).toBeNull();
  });

  // What browsers do for a #heading link or an address edited by hand, and
  // Firefox for a second click on the same link.
  const byBrowser = (how: "pushState" | "replaceState") => act(async () => {
    window.history[how](null, "", "#x");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

  it("puts the address back when Back is refused after a second click on a #heading link", async () => {
    await open("/projects/p1/docs/d1");
    await byBrowser("pushState");
    await byBrowser("replaceState");
    await go("/projects/p1/docs/d1", {});
    await byBrowser("pushState");
    await byBrowser("replaceState");
    await go("/projects/p1/docs/d2");
    await userEvent.click(await screen.findByRole("button", { name: /^edit/i }));
    type("My new text");
    await go(-1);
    await userEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(window.location.pathname).toBe("/projects/p1/docs/d2"));
    await go(-1);
    await userEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(window.location.pathname + window.location.hash).toBe("/projects/p1/docs/d1#x"));
  });

  it("numbers a replaced entry as itself and a new one as the next", async () => {
    await open("/projects/p1/docs/d1");
    const { idx } = window.history.state;
    await byBrowser("pushState");
    expect(window.history.state.idx).toBe(idx + 1);
    await byBrowser("replaceState");
    expect(window.history.state.idx).toBe(idx + 1);
  });

  it("asks on Back to an address the router didn't make itself", async () => {
    await open("/projects/p1/docs/d2");
    await byBrowser("pushState");
    await go("/projects/p1/docs/d1");
    await userEvent.click(await screen.findByRole("button", { name: /^edit/i }));
    type("My new text");
    await go(-1);
    await userEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(window.location.pathname).toBe("/projects/p1/docs/d1");
    expect(body()).toHaveValue("My new text");
  });

  it("asks only once when a new document is cancelled", async () => {
    await open("/projects/p1/docs/new");
    type("First words");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await userEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    expect(await screen.findByText("Dashboard")).toBeTruthy();
    expect(question()).toBeNull();
  });

  it("stays where the user went when a new document finishes saving after they left", async () => {
    await open("/projects/p1/docs/new");
    type("First words");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await go("/dashboard");
    await userEvent.click(await screen.findByRole("button", { name: "Leave without saving" }));
    await act(async () => finishSave());
    expect(window.location.pathname).toBe("/dashboard");
  });

  it("goes on by itself when the save finishes while it is asking", async () => {
    await editDoc();
    type("My new text");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await go("/dashboard");
    await waitFor(() => expect(question()).not.toBeNull());
    await act(async () => finishSave());
    expect(await screen.findByText("Dashboard")).toBeTruthy();
    expect(question()).toBeNull();
  });
});

describe("leaving a live session", () => {
  beforeEach(() => { live = true; });
  const report = (s: string) => act(async () => setSaveState(s));
  const closingTabAsks = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };

  it("asks only when closing the tab while typing is still on its way", async () => {
    await editDoc();
    type("My new text");
    expect(closingTabAsks()).toBe(false);
    await report("saving");
    expect(closingTabAsks()).toBe(true);
    await report("saved");
    expect(closingTabAsks()).toBe(false);
    await report("saving");
    await go("/dashboard");
    expect(await screen.findByText("Dashboard")).toBeTruthy();
    expect(question()).toBeNull();
  });

  it("asks everywhere while the connection is down, and goes on by itself once it is back", async () => {
    await editDoc();
    type("My new text");
    await report("unsaved");
    expect(closingTabAsks()).toBe(true);
    await go("/dashboard");
    await waitFor(() => expect(question()).toHaveTextContent("The connection dropped"));
    expect(window.location.pathname).toBe("/projects/p1/docs/d1");
    await report("saving");
    expect(await screen.findByText("Dashboard")).toBeTruthy();
    expect(question()).toBeNull();
  });

  it("shows the server's text, not the lost edits, after discarding them", async () => {
    await editDoc();
    type("My new text");
    await report("unsaved");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(question()).toHaveTextContent("The connection dropped"));
    await userEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent("Text of d1"));
    expect(question()).toBeNull();
  });

  it("closes the editor with the edits kept if the connection returns while Cancel is asking", async () => {
    await editDoc();
    type("My new text");
    await report("unsaved");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(question()).not.toBeNull());
    await report("saving");
    await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent("My new text"));
    expect(question()).toBeNull();
  });
});

describe("no question", () => {
  it("without edits", async () => {
    await editDoc();
    await go("/projects/p1/docs/d2");
    expect(question()).toBeNull();
    await waitFor(() => expect(screen.getByTestId("reading")).toHaveTextContent("Text of d2"));
  });

  it("when a profile card opens over the page and closes again", async () => {
    await editDoc();
    type("My new text");
    await go("/u/u1", { backgroundLocation: router.state.location });
    expect(screen.getByText("Profile card")).toBeTruthy();
    await go(-1);
    await waitFor(() => expect(screen.queryByText("Profile card")).toBeNull());
    expect(question()).toBeNull();
    expect(body()).toHaveValue("My new text");
  });
});
