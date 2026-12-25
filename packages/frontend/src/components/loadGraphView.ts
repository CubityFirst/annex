/** The only place that imports GraphView, so its drawing library stays in a
 *  chunk of its own. A module by itself so tests can hold it back or fail it. */
export const loadGraphView = () => import("@/components/GraphView").then(m => m.GraphView);
