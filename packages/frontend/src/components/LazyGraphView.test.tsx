import type { ComponentType } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import type { GraphViewProps } from "@/components/GraphView";

vi.mock("@/components/wysiwyg/WysiwygEditor", () => ({
  WysiwygEditor: ({ value }: { value: string }) => <div data-testid="doc">{value}</div>,
}));

const graph = {
  nodes: [{ id: "a", title: "Alpha", links: 1 }, { id: "b", title: "Beta", links: 1 }],
  edges: [{ source: "a", target: "b" }],
};
const DrawnGraph = ({ data }: GraphViewProps) => <div data-testid="graph">{data.nodes.length} nodes</div>;

/** Stands in for the network: pending until arrive() or fail(). */
const network = vi.hoisted(() => ({ load: vi.fn<() => Promise<unknown>>() }));
vi.mock("@/components/loadGraphView", () => ({ loadGraphView: network.load }));

let chunk: { arrive: () => void; fail: () => void };
function newChunk() {
  const response = new Promise<unknown>((resolve, reject) => {
    chunk = { arrive: () => resolve(DrawnGraph), fail: () => reject(new Error("missing chunk")) };
  });
  network.load.mockReset().mockReturnValue(response);
}

const arrive = async () => { chunk.arrive(); return screen.findByTestId("graph"); };
const fail = async () => { chunk.fail(); return screen.findByText("Failed to load graph."); };

beforeEach(() => {
  // LazyGraphView remembers the loaded chunk, so every test starts afresh.
  vi.resetModules();
  newChunk();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("LazyGraphView", () => {
  let LazyGraphView: ComponentType<GraphViewProps>;
  const view = (data = graph) => (
    <ErrorBoundary>
      <p>the page</p>
      <LazyGraphView data={data} onNodeClick={() => {}} />
    </ErrorBoundary>
  );
  beforeEach(async () => { ({ LazyGraphView } = await import("./LazyGraphView")); });

  it("fills the graph's box with a loading message, then draws the graph", async () => {
    render(view());
    expect(screen.getByText("Loading graph…").parentElement).toHaveClass("h-full", "w-full");
    expect(await arrive()).toHaveTextContent("2 nodes");
    expect(screen.queryByText("Loading graph…")).toBeNull();
  });

  it("draws at once, with no loading message, when the chunk is already there", async () => {
    const first = render(view());
    await arrive();
    first.unmount();
    render(view());
    expect(screen.getByTestId("graph")).toBeInTheDocument();
  });

  it("keeps the same graph mounted when its data changes", async () => {
    const { rerender } = render(view());
    const drawn = await arrive();
    rerender(view({ nodes: graph.nodes.slice(0, 1), edges: [] }));
    expect(screen.getByTestId("graph")).toBe(drawn);
    expect(drawn).toHaveTextContent("1 nodes");
  });

  it("contains a failed chunk, and tries again for other data", async () => {
    const { rerender } = render(view());
    expect((await fail()).parentElement).toHaveClass("h-full", "w-full");
    expect(screen.getByText("the page")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();

    newChunk();
    rerender(view({ ...graph }));
    expect(await arrive()).toBeInTheDocument();
  });
});

describe("the linked-docs panel on a published page", () => {
  const project = {
    id: "site", name: "Site", vanity_slug: null, home_doc_id: null, graph_enabled: 1,
    published_graph_enabled: 1, logo_square_updated_at: null, logo_wide_updated_at: null,
  };
  const doc = {
    id: "a", slug: null, title: "Alpha", display_title: null, hide_title: null, content: "alpha body",
    showHeading: false, showLastUpdated: false, updatedAt: "2026-01-01",
  };

  async function openDoc({ wide }: { wide: boolean }) {
    vi.stubGlobal("matchMedia", () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
      status: 200,
      ok: true,
      json: async () => ({
        ok: true,
        data: url.endsWith("/graph") ? graph : { doc, sitePublished: true, project, docs: [], folders: [], files: [] },
      }),
    })));
    const { PublicDocPage } = await import("@/pages/PublicDocPage");
    render(
      <ErrorBoundary>
        <MemoryRouter initialEntries={["/s/site/a"]}>
          <Routes><Route path="/s/:projectId/:docId" element={<PublicDocPage />} /></Routes>
        </MemoryRouter>
      </ErrorBoundary>,
    );
    expect(await screen.findByTestId("doc")).toHaveTextContent("alpha body");
  }

  it("shows the document while the chunk is still loading, then the graph", async () => {
    await openDoc({ wide: true });
    expect(await screen.findByText("Loading graph…")).toBeInTheDocument();
    expect(await arrive()).toHaveTextContent("2 nodes");
  });

  it("keeps the document when the chunk is missing", async () => {
    await openDoc({ wide: true });
    expect(await fail()).toBeInTheDocument();
    expect(screen.getByTestId("doc")).toHaveTextContent("alpha body");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("never asks for the chunk on a screen too narrow for the panel", async () => {
    await openDoc({ wide: false });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/graph$/)));
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 100)));
    expect(network.load).not.toHaveBeenCalled();
  });
});
