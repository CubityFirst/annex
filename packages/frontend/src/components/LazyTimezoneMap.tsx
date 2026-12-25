import type { TimezoneMapProps } from "@/components/TimezoneMap";
import { loadTimezoneMap } from "@/components/loadTimezoneMap";
import { lazyInPlace } from "@/lib/lazyInPlace";

// The map is decoration, so while it loads, or if it can't, its box is just empty.
const emptyBox = <div data-testid="timezone-map-empty" className="h-full w-full" />;

/** TimezoneMap carries a world map (over 100 KB), so it loads only for a card
 *  that shows it. Import this instead of TimezoneMap. */
export const LazyTimezoneMap = lazyInPlace<TimezoneMapProps>(loadTimezoneMap, {
  loading: emptyBox,
  failed: emptyBox,
});
