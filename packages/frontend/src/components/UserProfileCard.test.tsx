import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/ErrorBoundary";

const DrawnMap = ({ lon, lat }: { lon: number; lat: number }) => <div data-testid="map">{lon},{lat}</div>;

/** Stands in for the network: pending until arrive() or fail(). */
const network = vi.hoisted(() => ({ load: vi.fn<() => Promise<unknown>>() }));
vi.mock("@/components/loadTimezoneMap", () => ({ loadTimezoneMap: network.load }));

let chunk: { arrive: () => void; fail: () => void };

beforeEach(() => {
  // The card remembers the loaded chunk, so every test starts afresh.
  vi.resetModules();
  const response = new Promise<unknown>((resolve, reject) => {
    chunk = { arrive: () => resolve(DrawnMap), fail: () => reject(new Error("missing chunk")) };
  });
  network.load.mockReset().mockReturnValue(response);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A page with a draft on it and a card for someone else, opened. */
async function openCard(profile: { timezone?: string; personalPlan?: "free" | "ink" }) {
  let answerProfile = () => {};
  const profileRequest = new Promise<void>(resolve => { answerProfile = resolve; });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/me") return { json: async () => ({ ok: true, data: { userId: "me" } }) };
    await profileRequest;
    return {
      json: async () => ({
        ok: true,
        data: {
          userId: "u1", name: "Robin", createdAt: "2026-01-01", bio: "Hello there", badges: 1,
          sharedProjects: [], favouriteSites: [], ...profile,
        },
      }),
    };
  }));
  const { UserProfileCard } = await import("./UserProfileCard");
  render(
    <ErrorBoundary>
      <MemoryRouter>
        <textarea aria-label="draft" defaultValue="" />
        <UserProfileCard userId="u1" name="Robin"><button>open card</button></UserProfileCard>
      </MemoryRouter>
    </ErrorBoundary>,
  );
  await userEvent.type(screen.getByLabelText("draft"), "unsaved");
  await userEvent.click(screen.getByText("open card"));
  return answerProfile;
}

async function expectUsableCard() {
  const card = within(await screen.findByRole("dialog"));
  expect(await card.findByText("Hello there")).toBeInTheDocument();
  expect(card.getByRole("heading", { name: "Robin", level: 2 })).toBeInTheDocument();
  expect(card.getByLabelText("Annex Developer")).toBeInTheDocument();
  expect(await card.findByRole("button", { name: "Report user" })).toBeEnabled();
}

describe("the map on a profile card", () => {
  it.each(["free", "ink"] as const)("holds nothing else back while it loads (%s)", async personalPlan => {
    (await openCard({ timezone: "Europe/London", personalPlan }))();
    await expectUsableCard();

    // The svg it stands in for is 100% by 100% of the same parent.
    const empty = screen.getByTestId("timezone-map-empty");
    expect(empty).toHaveClass("h-full", "w-full");
    expect(empty).toBeEmptyDOMElement();
    const box = empty.parentElement;
    expect(box).toHaveClass("absolute", "inset-0");

    chunk.arrive();
    expect(await screen.findByTestId("map")).toHaveTextContent("-0.1,51.5");
    expect(screen.getByTestId("map").parentElement).toBe(box);
    expect(screen.queryByTestId("timezone-map-empty")).toBeNull();
  });

  it("is asked for as soon as the profile names a timezone, not before", async () => {
    const answerProfile = await openCard({ timezone: "Europe/London" });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/users/u1", expect.anything()));
    expect(network.load).not.toHaveBeenCalled();
    answerProfile();
    await waitFor(() => expect(network.load).toHaveBeenCalled());
  });

  it.each([undefined, "Asia/Pyongyang"])("is never downloaded when there's no place to show (%s)", async timezone => {
    (await openCard({ timezone }))();
    await expectUsableCard();
    expect(network.load).not.toHaveBeenCalled();
    expect(screen.queryByTestId("timezone-map-empty")).toBeNull();
  });

  it("leaves an empty box when it can't load, and the card and page alone", async () => {
    (await openCard({ timezone: "Europe/London" }))();
    chunk.fail();
    await expectUsableCard();
    expect(screen.getByTestId("timezone-map-empty")).toHaveClass("h-full", "w-full");
    expect(screen.queryByRole("alert")).toBeNull();

    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("draft")).toHaveValue("unsaved");
  });

  it("is there at once when the card is opened again", async () => {
    (await openCard({ timezone: "Europe/London" }))();
    chunk.arrive();
    await screen.findByTestId("map");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const seen: boolean[] = [];
    const watch = new MutationObserver(() => seen.push(!!screen.queryByTestId("timezone-map-empty")));
    watch.observe(document.body, { childList: true, subtree: true });
    await userEvent.click(screen.getByText("open card"));
    expect(screen.getByTestId("map")).toBeInTheDocument();
    watch.disconnect();
    expect(seen).not.toContain(true);
  });
});
