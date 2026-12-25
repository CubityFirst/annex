import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const registerSW = vi.hoisted(() => vi.fn(() => async () => {}));
const toast = vi.hoisted(() => vi.fn<(title: string, options: unknown) => void>());
vi.mock("sonner", () => ({ toast }));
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

  it.each([[true, 1, 0], [false, 0, 1]])("switches to the new version on Reload (tab run by the worker: %s)", (controlled, switches, reloads) => {
    const updateSW = vi.fn(async () => {});
    registerSW.mockReturnValueOnce(updateSW);
    const reload = vi.fn();
    vi.stubGlobal("navigator", { serviceWorker: { controller: controlled ? {} : null } });
    vi.stubGlobal("window", { location: { reload } });
    pwa.keepOfflineCopy();
    const { onNeedRefresh } = (registerSW.mock.lastCall as unknown as [{ onNeedRefresh: () => void }])[0];
    onNeedRefresh();
    const { action } = toast.mock.lastCall![1] as { action: { onClick: () => void } };
    action.onClick();
    expect([updateSW.mock.calls.length, reload.mock.calls.length]).toEqual([switches, reloads]);
  });

  it.each([
    ["has no service workers", {}],
    ["refuses access to them", { serviceWorker: { getRegistration: () => Promise.reject(new Error("blocked")) } }],
    ["refuses to even name them", { get serviceWorker() { throw new Error("blocked"); } }],
  ])("is skipped without an error when the browser %s", async (_name, navigator) => {
    vi.stubGlobal("navigator", navigator);
    await expect(pwa.updateOfflineCopy()).resolves.toBeUndefined();
    expect(registerSW).not.toHaveBeenCalled();
  });
});
