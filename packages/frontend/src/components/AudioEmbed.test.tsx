import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AudioEmbed } from "./AudioEmbed";
import { apiFetch, apiFetchJson } from "@/lib/apiFetch";

vi.mock("@/lib/apiFetch", () => ({ apiFetch: vi.fn(), apiFetchJson: vi.fn() }));
// jsdom has no canvas or Web Audio.
vi.mock("@/components/AudioVisualizer", () => ({ AudioVisualizer: () => null }));

const apiFetchMock = vi.mocked(apiFetch);
const detailsMock = vi.mocked(apiFetchJson);
const play = vi.fn(() => Promise.resolve());

const details = (token: string, projectId = "site-1") =>
  ({ ok: true, status: 200, data: { content_token: token, project_id: projectId } });
const refused = { ok: false, status: 403 };
const wholeFile = () => ({ ok: true, blob: () => Promise.resolve(new Blob(["x"])) }) as unknown as Response;
const missing = () => ({ ok: false }) as unknown as Response;

const player = () => screen.findByLabelText("song.mp3") as Promise<HTMLAudioElement>;
const embed = (id: string, props = {}) => (
  <AudioEmbed src={`/api/files/${id}/content`} alt="song.mp3" projectId="site-1" {...props} />
);

// Put the element in the state a browser leaves it in when playback breaks.
function breakPlayer(audio: HTMLAudioElement, code: number, state: { paused?: boolean; currentTime?: number } = {}) {
  Object.defineProperty(audio, "error", { configurable: true, value: { code } });
  Object.defineProperty(audio, "paused", { configurable: true, value: state.paused ?? true });
  Object.defineProperty(audio, "ended", { configurable: true, writable: true, value: false });
  // As in a browser, the position goes back to 0 when the src changes.
  const src = audio.getAttribute("src");
  let position = state.currentTime ?? 0;
  let loaded = src;
  Object.defineProperty(audio, "currentTime", {
    configurable: true,
    get: () => (audio.getAttribute("src") === loaded ? position : 0),
    set: (value: number) => { position = value; loaded = audio.getAttribute("src"); },
  });
  fireEvent.error(audio);
}

beforeEach(() => {
  apiFetchMock.mockReset();
  detailsMock.mockReset();
  play.mockClear();
  vi.stubGlobal("MediaError", { MEDIA_ERR_NETWORK: 2, MEDIA_ERR_DECODE: 3 });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => "blob:whole") as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
});

afterEach(() => {
  cleanup(); // unmounting pauses, so before the stubs go
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// NOTE: stream URLs are shared in a module-level cache keyed by file, so every
// test uses its own file id.

describe("AudioEmbed", () => {
  it("streams by token and never downloads the whole file", async () => {
    detailsMock.mockResolvedValue(details("t/1"));
    render(embed("stream"));

    expect((await player()).getAttribute("src")).toBe("/api/files/stream/content?projectId=site-1&token=t%2F1");
    expect(detailsMock).toHaveBeenCalledWith("/api/files/stream");
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it("takes the token back out of the page once loading has started", async () => {
    // Otherwise Firefox puts it on the clipboard with copied text.
    detailsMock.mockResolvedValue(details("t1"));
    render(<>{embed("hidden")}{embed("hidden", { size: "small" })}</>);

    await waitFor(() => expect(screen.getAllByLabelText("song.mp3")).toHaveLength(2));
    for (const audio of screen.getAllByLabelText("song.mp3")) {
      fireEvent.loadStart(audio);
      expect(audio.hasAttribute("src")).toBe(false);
    }
  });

  it("asks for one token when a doc embeds the same file several times", async () => {
    detailsMock.mockResolvedValue(details("t1"));
    render(<>{embed("twice")}{embed("twice")}{embed("twice", { size: "small" })}</>);

    await waitFor(() => expect(screen.getAllByLabelText("song.mp3")).toHaveLength(3));
    expect(detailsMock).toHaveBeenCalledTimes(1);
  });

  it("downloads the whole file when the details are refused (limited members)", async () => {
    detailsMock.mockResolvedValue(refused);
    apiFetchMock.mockResolvedValue(wholeFile());
    render(embed("limited"));

    expect((await player()).getAttribute("src")).toBe("blob:whole");
    expect(apiFetchMock).toHaveBeenCalledWith("/api/files/limited/content?projectId=site-1");
  });

  it("still plays when the details request fails", async () => {
    detailsMock.mockRejectedValue(new TypeError("Failed to fetch"));
    apiFetchMock.mockResolvedValue(wholeFile());
    render(embed("details-down"));

    expect((await player()).getAttribute("src")).toBe("blob:whole");
  });

  it("keeps a file from another site locked, even for someone who can read that site", async () => {
    detailsMock.mockResolvedValue(details("t1", "site-2"));
    apiFetchMock.mockResolvedValue(missing());
    render(embed("elsewhere"));

    expect(await screen.findByText(/Audio unavailable/)).toBeTruthy();
    expect(screen.queryByLabelText("song.mp3")).toBeNull();
  });

  it("uses the public URL on published pages, without a token", async () => {
    render(embed("public", { isPublic: true }));

    expect((await player()).getAttribute("src")).toBe("/api/public/files/public/content?projectId=site-1");
    expect(detailsMock).not.toHaveBeenCalled();
  });

  it("gets a new token when the old one stops working, and plays on from the same place", async () => {
    detailsMock.mockResolvedValueOnce(details("old")).mockResolvedValueOnce(details("new"));
    render(embed("expired"));
    const audio = await player();

    audio.playbackRate = 1.5;
    breakPlayer(audio, 2, { paused: false, currentTime: 42 });
    fireEvent.pause(audio); // Chrome pauses a broken player itself

    await waitFor(() => expect(audio.getAttribute("src")).toContain("token=new"));
    expect(await player()).toBe(audio);
    expect(audio.currentTime).toBe(42);
    expect(audio.playbackRate).toBe(1.5);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("stays paused after a new token if it was paused", async () => {
    detailsMock.mockResolvedValueOnce(details("old")).mockResolvedValueOnce(details("new"));
    render(embed("expired-paused"));
    const audio = await player();

    breakPlayer(audio, 2, { paused: true, currentTime: 42 });

    await waitFor(() => expect(audio.getAttribute("src")).toContain("token=new"));
    expect(audio.currentTime).toBe(42);
    expect(play).not.toHaveBeenCalled();
  });

  it("waits for the connection to come back", async () => {
    detailsMock.mockResolvedValueOnce(details("old"));
    render(embed("offline"));
    const audio = await player();

    detailsMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(details("new"));
    breakPlayer(audio, 2, { paused: false, currentTime: 7 });
    await waitFor(() => expect(detailsMock).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByText(/Audio unavailable/)).toBeNull();

    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(audio.getAttribute("src")).toContain("token=new"));
    expect(audio.currentTime).toBe(7);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("comes back to where the sound stopped, not to the end Firefox jumps to", async () => {
    detailsMock.mockResolvedValueOnce(details("old"));
    render(embed("buffer-ran-out"));
    const audio = await player();

    let answer!: (value: ReturnType<typeof details>) => void;
    detailsMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    breakPlayer(audio, 2, { paused: false, currentTime: 50 });
    // It plays on through what it had loaded...
    audio.currentTime = 58;
    fireEvent.timeUpdate(audio);
    // ...then jumps to the end of the file.
    Object.assign(audio, { currentTime: 118, ended: true });
    fireEvent.timeUpdate(audio);
    fireEvent.pause(audio);
    answer(details("new"));

    await waitFor(() => expect(audio.getAttribute("src")).toContain("token=new"));
    expect(audio.currentTime).toBe(58);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it("doesn't start playing again if the reader paused while it was recovering", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    detailsMock.mockResolvedValueOnce(details("old"));
    render(embed("paused-meanwhile"));
    const audio = await player();

    let answer!: (value: ReturnType<typeof details>) => void;
    detailsMock.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    breakPlayer(audio, 2, { paused: false, currentTime: 7 });
    // Chrome's own pause, straight after the error, doesn't count...
    fireEvent.pause(audio);
    await act(() => vi.advanceTimersByTimeAsync(200));
    // ...the reader's does.
    fireEvent.play(audio);
    fireEvent.pause(audio);
    answer(details("new"));

    await waitFor(() => expect(audio.getAttribute("src")).toContain("token=new"));
    expect(play).not.toHaveBeenCalled();
  });

  it("shows the badge when the file was deleted while the page was open", async () => {
    detailsMock.mockResolvedValueOnce(details("old")).mockResolvedValueOnce({ ok: false, status: 404 });
    apiFetchMock.mockResolvedValue(missing());
    render(embed("deleted"));

    breakPlayer(await player(), 2);

    expect(await screen.findByText(/Audio unavailable/)).toBeTruthy();
  });

  it("shows the badge for a file that can't be played, after one retry", async () => {
    detailsMock.mockResolvedValue(details("same"));
    render(embed("corrupt"));
    const audio = await player();

    breakPlayer(audio, 4);
    // The replacement token is identical, so React has no change to make.
    audio.removeAttribute("src");
    await waitFor(() => expect(audio.getAttribute("src")).toContain("token=same"));
    breakPlayer(audio, 4);

    expect(await screen.findByText(/Audio unavailable/)).toBeTruthy();
    expect(detailsMock).toHaveBeenCalledTimes(2);
  });
});
