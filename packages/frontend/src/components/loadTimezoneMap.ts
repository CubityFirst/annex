/** The only place that imports TimezoneMap, so its world map data stays in a
 *  chunk of its own. A module by itself so tests can hold it back or fail it. */
export const loadTimezoneMap = () => import("@/components/TimezoneMap").then(m => m.TimezoneMap);
