import type { Rollup } from "vite";

// Which file each module is built into, where the bundler's own choice is costly.
//
// A built file's name changes with its content and with the names of the files it
// imports, and returning visitors download every renamed file again after a
// deploy. Left alone, the bundler mixes libraries with our own code, so one edit
// renames almost everything, the drawing editor and diagrams included.

// Libraries the main file uses. Page files import them from here too, so anything
// added makes the first page load slower.
const ON_EVERY_PAGE = new RegExp(`/node_modules/(${[
  "react", "react-dom", "scheduler", "react-router", "react-router-dom", "@remix-run/router",
  "culori", "tailwind-merge", "class-variance-authority", "clsx", "sonner", "@floating-ui/[\\w-]+",
  "@radix-ui/primitive", "@radix-ui/react-(tooltip|popper|dismissable-layer|slot|presence|context|compose-refs|primitive|visually-hidden|arrow|portal|id|use-(callback-ref|controllable-state|escape-keydown|layout-effect|size))",
].join("|")})/`);
const BUNDLER_HELPERS = /^\0(vite\/preload-helper|commonjsHelpers)/;
const ICONS = /\/node_modules\/lucide-react\//;
const TEXT_EDITOR = /\/node_modules\/(@codemirror\/(?!merge)|@lezer\/|@marijn\/|style-mod\/|w3c-keyname\/|crelt\/)/;
const DRAWING_EDITOR = /\/node_modules\/@excalidraw\/excalidraw\/dist\/prod\/index\.js$/;

const isOurs = (id: string) => /\/src\/.*\.(tsx?|webp|png|svg)$/.test(id) && !id.includes("/node_modules/");

export function fileFor(id: string, { getModuleInfo }: Rollup.ManualChunkMeta): string | undefined {
  /** Whether `found` holds for the module or anything that `next` leads to from it. */
  function reaches(
    start: string,
    found: (info: Rollup.ModuleInfo) => boolean,
    next: (info: Rollup.ModuleInfo) => readonly string[],
  ): boolean {
    const seen = new Set<string>();
    const queue = [start];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const info = getModuleInfo(id);
      if (!info) continue;
      if (found(info)) return true;
      queue.push(...next(info));
    }
    return false;
  }
  const usedByMainFile = () => reaches(id, info => info.isEntry, info => info.importers);

  if (BUNDLER_HELPERS.test(id)) return "libraries";
  if (ICONS.test(id)) return "icons";
  if (TEXT_EDITOR.test(id)) return "text-editor";

  if (id.includes("/node_modules/")) {
    // The drawing editor brings its own, older copies of some of these.
    if (ON_EVERY_PAGE.test(id) && usedByMainFile()) return "libraries";
    // Empty files that only point back into the drawing editor. The bundler would
    // merge them with one of ours, and every document would load the editor.
    if (/\/excalidraw\/dist\/prod\/(data\/image|locales\/(en|percentages))-/.test(id)) return "drawing-editor";
    // The drawing editor and what only it uses. Its translations and font tools
    // aren't in here: they load when needed.
    const isDrawingEditor = reaches(id, info => DRAWING_EDITOR.test(info.id), info => info.importers)
      && !reaches(id, info => isOurs(info.id), info => DRAWING_EDITOR.test(info.id) ? [] : [...info.importers, ...info.dynamicImporters]);
    return isDrawingEditor ? "drawing-editor" : undefined;
  }

  // The main file lists the names of all page files, so it changes with each of
  // them. Our code that pages share with it goes elsewhere.
  const loadsPages = () => reaches(id, info => info.dynamicallyImportedIds.length > 0, info => info.importedIds);
  return isOurs(id) && usedByMainFile() && !loadsPages() ? "shared" : undefined;
}
