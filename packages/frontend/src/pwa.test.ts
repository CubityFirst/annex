import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const registerSW = vi.hoisted(() => vi.fn(() => async () => {}));
vi.mock("virtual:pwa-register", () => ({ registerSW }));

let pwa: typeof import("./pwa");
const browserWith = (registration: unknown) =>
  vi.stubGlobal("navigator", { serviceWorker: { getRegistration: async () => registration } });

beforeEach(async () => {
  vi.stubEnv("DEV", false);
  vi.resetModules();
  registerSW.mockClear();
  pwa = await import("./pwa");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the offline copy", () => {
  it("isn't downloaded by just loading a page", async () => {
    browserWith(undefined);
    await pwa.updateOfflineCopy();
    expect(registerSW).not.toHaveBeenCalled();
  });

  it("is kept up to date on every page once the browser has it", async () => {
    browserWith({});
    await pwa.updateOfflineCopy();
    expect(registerSW).toHaveBeenCalledTimes(1);
  });

  it("is registered once when the app opens, however often it is asked for", async () => {
    browserWith({});
    pwa.keepOfflineCopy();
    pwa.keepOfflineCopy();
    await pwa.updateOfflineCopy();
    expect(registerSW).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["has no service workers", {}],
    ["refuses access to them", { serviceWorker: { getRegistration: () => Promise.reject(new Error("blocked")) } }],
  ])("is skipped without an error when the browser %s", async (_name, navigator) => {
    vi.stubGlobal("navigator", navigator);
    await expect(pwa.updateOfflineCopy()).resolves.toBeUndefined();
    expect(registerSW).not.toHaveBeenCalled();
  });
});
