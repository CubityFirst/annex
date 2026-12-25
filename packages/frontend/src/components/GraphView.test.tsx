import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";

// The canvas library needs a real 2D context; keep the props it is given so
// tests can fire its events.
const graph = vi.hoisted(() => ({ props: null as Record<string, any> | null, forces: {} as Record<string, any> }));
vi.mock("react-force-graph-2d", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    default: forwardRef((props: Record<string, any>, ref) => {
      graph.props = props;
      useImperativeHandle(ref, () => ({
        d3Force: (name: string, force?: unknown) => {
          if (force) graph.forces[name] = force;
          return graph.forces[name];
        },
        d3ReheatSimulation: vi.fn(),
      }));
      return <canvas data-testid="canvas" />;
    }),
  };
});

import { GraphView, type GraphData } from "./GraphView";

const data: GraphData = {
  nodes: [
    { id: "a", title: "Alpha", links: 2, tags: ["lore"] },
    { id: "b", title: "Beta", links: 1 },
    { id: "c", title: "Gamma", links: 1 },
    { id: "d", title: "Delta", links: 0 },
  ],
  edges: [
    { source: "a", target: "b" },
    { source: "c", target: "a" },
    { source: "a", target: "gone" },
  ],
  tagColors: [{ tag: "lore", color: "#ff0000" }],
};

let coarse = false;

function renderGraph(props: Partial<React.ComponentProps<typeof GraphView>> = {}) {
  const onNodeClick = vi.fn();
  const { unmount } = render(<GraphView data={data} onNodeClick={onNodeClick} {...props} />);
  return { onNodeClick, unmount, list: within(screen.getByRole("list", { name: "Documents in this graph" })) };
}
const node = (id: string) => graph.props!.graphData.nodes.find((n: { id: string }) => n.id === id);

beforeEach(() => {
  coarse = false;
  const force = () => ({ strength: vi.fn(), distance: vi.fn() });
  graph.forces = { charge: force(), link: force() };
  vi.stubGlobal("matchMedia", () => ({ matches: coarse, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("ResizeObserver", class {
    constructor(private cb: (entries: unknown[]) => void) {}
    observe() { this.cb([{ contentRect: { width: 400, height: 300 } }]); }
    disconnect() {}
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("GraphView", () => {
  it("lists every document with its tags and links for the keyboard", () => {
    const { list, onNodeClick } = renderGraph();
    expect(list.getAllByRole("button").map(b => b.textContent)).toEqual([
      "Alpha, tags: lore, links to: Beta, Gamma",
      "Beta, links to: Alpha",
      "Gamma, links to: Alpha",
      "Delta, no links",
    ]);

    const beta = list.getByRole("button", { name: /^Beta/ });
    act(() => beta.focus());
    expect(beta).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("status")).toHaveTextContent("Selected document: Beta");
    fireEvent.keyDown(beta, { key: "ArrowDown" });
    expect(list.getByRole("button", { name: /^Gamma/ })).toHaveFocus();
    fireEvent.click(list.getByRole("button", { name: /^Gamma/ }));
    expect(onNodeClick).toHaveBeenCalledWith("c");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("sets the layout forces for the panel and the full view", () => {
    const { unmount } = renderGraph();
    expect(graph.forces.charge.strength).toHaveBeenLastCalledWith(-90);
    expect(graph.forces.link.distance).toHaveBeenLastCalledWith(40);
    expect(graph.forces.link.strength).toHaveBeenLastCalledWith(0.92);
    const pulled = { x: 100, y: -100 } as Record<string, number>;
    graph.forces.gravity.initialize([pulled]);
    graph.forces.gravity(1);
    expect(pulled.vx).toBeCloseTo(-9.5);
    expect(pulled.vy).toBeCloseTo(9.5);

    unmount();
    renderGraph({ showControls: true });
    expect(graph.forces.charge.strength).toHaveBeenLastCalledWith(-260);
    expect(graph.forces.link.distance).toHaveBeenLastCalledWith(90);
  });

  it("opens a document on click with a mouse and announces the hovered one", () => {
    const { onNodeClick } = renderGraph();
    act(() => graph.props!.onNodeHover(node("a")));
    expect(screen.getByRole("status")).toHaveTextContent("Selected document: Alpha");
    act(() => graph.props!.onNodeHover(null));
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    act(() => graph.props!.onNodeClick(node("a")));
    expect(onNodeClick).toHaveBeenCalledWith("a");
  });

  it("previews on the first tap and opens on the second", () => {
    coarse = true;
    const { onNodeClick } = renderGraph();
    act(() => graph.props!.onNodeClick(node("b")));
    expect(onNodeClick).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Open" }).previousSibling).toHaveTextContent("Beta");

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();

    act(() => graph.props!.onNodeClick(node("b")));
    act(() => graph.props!.onBackgroundClick());
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();

    act(() => graph.props!.onNodeClick(node("b")));
    act(() => graph.props!.onNodeClick(node("b")));
    expect(onNodeClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();

    act(() => graph.props!.onNodeClick(node("c")));
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    expect(onNodeClick).toHaveBeenLastCalledWith("c");
  });
});
