import { describe, it, expect } from "vitest";
import { build, type Rollup } from "vite";
import { fileFor } from "./buildFiles";

// A small stand-in for the site, built for real. Each export is a string, so
// changing one stands in for an edit.
const LIB = "/app/node_modules";
const EXCALIDRAW = `${LIB}/@excalidraw/excalidraw/dist/prod`;
const SITE: Record<string, string> = {
  "/app/src/main.ts": `import react from "${LIB}/react/index.js"; import { button } from "/app/src/button.ts";
    window.start = () => [react, button, import("/app/src/DocPage.ts"), import("/app/src/FilePage.ts")];`,
  "/app/src/button.ts": `import react from "${LIB}/react/index.js"; import icon from "${LIB}/lucide-react/dist/esm/icons/x.js";
    export const button = ["button", react, icon];`,
  "/app/src/DocPage.ts": `import { button } from "/app/src/button.ts"; import editor from "${LIB}/@codemirror/view/dist/index.js";
    export default ["doc page", button, editor, () => import("/app/src/Drawing.ts")];`,
  "/app/src/FilePage.ts": `import { button } from "/app/src/button.ts"; export default ["file page", button];`,
  "/app/src/Drawing.ts": `import { button } from "/app/src/button.ts"; import drawing from "${EXCALIDRAW}/index.js";
    export default ["drawing", button, drawing];`,
  [`${LIB}/react/index.js`]: `export default "react library";`,
  [`${LIB}/lucide-react/dist/esm/icons/x.js`]: `export default "icon";`,
  [`${LIB}/@codemirror/view/dist/index.js`]: `export default "text editor library";`,
  [`${EXCALIDRAW}/index.js`]: `import react from "${LIB}/react/index.js"; import dependency from "${LIB}/jotai/index.js";
    export default ["drawing library", react, dependency, () => import("${EXCALIDRAW}/locales/fr-FR.js")];`,
  [`${EXCALIDRAW}/locales/fr-FR.js`]: `export default "translation";`,
  [`${LIB}/jotai/index.js`]: `export default "drawing dependency";`,
};

/** The file each piece of text ends up in. */
async function filesFor(edit: Record<string, string> = {}) {
  const site = { ...SITE, ...edit };
  const result = await build({
    configFile: false,
    logLevel: "silent",
    root: "/app",
    plugins: [{ name: "site", enforce: "pre", resolveId: id => (id in site ? id : null), load: id => site[id] ?? null }],
    build: {
      write: false,
      modulePreload: { polyfill: false },
      rollupOptions: { input: "/app/src/main.ts", output: { manualChunks: fileFor, onlyExplicitManualChunks: true } },
    },
  }) as Rollup.RollupOutput;
  const files = result.output.filter(file => file.type === "chunk");
  return (text: string) => files.find(file => file.code.includes(`"${text}"`))!.fileName;
}

const LIBRARIES = ["react library", "text editor library", "drawing library", "drawing dependency", "translation", "icon"];

describe("fileFor", () => {
  it("keeps every library file's name when our own code changes", async () => {
    const before = await filesFor();
    const page = await filesFor({ "/app/src/DocPage.ts": SITE["/app/src/DocPage.ts"].replace("doc page", "doc page, edited") });
    expect(page("doc page, edited")).not.toBe(before("doc page"));
    for (const text of [...LIBRARIES, "button", "file page", "drawing"]) expect(page(text), text).toBe(before(text));

    const shared = await filesFor({ "/app/src/button.ts": SITE["/app/src/button.ts"].replace(`"button"`, `"button, edited"`) });
    expect(shared("button, edited")).not.toBe(before("button"));
    for (const text of LIBRARIES) expect(shared(text), text).toBe(before(text));
  });

  it("keeps what loads on demand out of the files that are always loaded", async () => {
    const file = await filesFor();
    const always = [file("react library"), file("icon"), file("button")];
    for (const text of ["text editor library", "drawing library", "translation", "doc page"]) expect(always).not.toContain(file(text));
    expect(file("drawing dependency")).toBe(file("drawing library"));
    expect(file("translation")).not.toBe(file("drawing library"));
  });
});
