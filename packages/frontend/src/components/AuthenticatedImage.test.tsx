import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { AuthenticatedImage, seedUploadedImage } from "./AuthenticatedImage";
import { HELP_MISSING_IMAGES_URL } from "@/lib/helpLinks";
import { apiFetch } from "@/lib/apiFetch";

vi.mock("@/lib/apiFetch", () => ({ apiFetch: vi.fn() }));

const apiFetchMock = vi.mocked(apiFetch);

// jsdom's Blob has no arrayBuffer(); polyfill it via FileReader (which jsdom
// does implement) so the component's byte-handling paths run.
if (typeof Blob.prototype.arrayBuffer !== "function") {
  Blob.prototype.arrayBuffer = function (this: Blob): Promise<ArrayBuffer> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(this);
    });
  };
}

// A minimal Response stand-in for the two fields the component reads.
function blobResponse(blob: Blob): Response {
  return { ok: true, blob: () => Promise.resolve(blob) } as unknown as Response;
}

// jsdom has no createObjectURL; stub it and capture the blobs it was handed.
const createdBlobs: Blob[] = [];

beforeEach(() => {
  apiFetchMock.mockReset();
  createdBlobs.length = 0;
  URL.createObjectURL = vi.fn((b: Blob) => {
    createdBlobs.push(b);
    return `blob:mock-${createdBlobs.length}`;
  }) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;
});

// NOTE: the component dedups fetches in a module-level cache keyed by src, so
// every test uses a distinct file id to stay isolated.

describe("AuthenticatedImage", () => {
  it("serves SVG bytes through a data: URL, never a same-origin blob: URL", async () => {
    // The server deliberately ships SVG as octet-stream; a same-origin blob URL
    // re-typed to image/svg+xml would be navigable and execute scripted SVG in
    // the app origin. data: URLs carry no origin and can't be navigated to.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;
    apiFetchMock.mockResolvedValue(blobResponse(new Blob([svg], { type: "application/octet-stream" })));

    render(<AuthenticatedImage src="/api/files/svg-1/content" alt="pic.svg" mimeType="image/svg+xml" />);

    const img = await screen.findByRole("img");
    const src = img.getAttribute("src")!;
    expect(src.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(atob(src.slice("data:image/svg+xml;base64,".length))).toBe(svg);
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("re-types non-SVG bytes onto a blob: URL with the declared MIME", async () => {
    apiFetchMock.mockResolvedValue(blobResponse(new Blob(["png-bytes"], { type: "application/octet-stream" })));

    render(<AuthenticatedImage src="/api/files/png-1/content" alt="pic.png" mimeType="image/png" />);

    const img = await screen.findByRole("img");
    expect(img.getAttribute("src")).toMatch(/^blob:/);
    expect(createdBlobs).toHaveLength(1);
    expect(createdBlobs[0]!.type).toBe("image/png");
  });

  it("renders the unavailable badge with the configurable help link on fetch failure", async () => {
    apiFetchMock.mockResolvedValue({ ok: false } as Response);

    render(<AuthenticatedImage src="/api/files/missing-1/content" alt="gone.png" />);

    expect(await screen.findByText(/Image unavailable/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /image unavailable/i }))
      .toHaveAttribute("href", HELP_MISSING_IMAGES_URL);
  });

  it("public mode rewrites /api/files/ to /api/public/files/ with projectId, no authed fetch", async () => {
    render(<AuthenticatedImage src="/api/files/pub-1/content" alt="p.png" isPublic projectId="proj9" />);

    const img = await screen.findByRole("img");
    expect(img).toHaveAttribute("src", "/api/public/files/pub-1/content?projectId=proj9");
    expect(apiFetchMock).not.toHaveBeenCalled();
  });
});

describe("seedUploadedImage", () => {
  const MB = 1024 * 1024;
  const image = (type = "image/png", size = 8) => new File([new Uint8Array(size)], "pasted", { type });
  const srcOf = (id: string) => `/api/files/${id}/content`;

  // Fake timers so entries seeded by one test can be expired before the next:
  // the size cap is shared by the whole module.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    apiFetchMock.mockImplementation(async () => blobResponse(new Blob(["from-server"], { type: "image/png" })));
  });
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });

  /** Mounts the image, lets it resolve, unmounts; returns the URLs it requested. */
  async function requestsFor(id: string, projectId = "p1"): Promise<string[]> {
    apiFetchMock.mockClear();
    const view = render(<AuthenticatedImage src={srcOf(id)} projectId={projectId} alt={id} />);
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(view.getByRole("img").getAttribute("src")).toMatch(/^blob:/);
    view.unmount();
    return apiFetchMock.mock.calls.map(c => c[0]);
  }

  it.each(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"])("renders an uploaded %s without a request", async (type) => {
    const id = `seed-${type}`;
    await seedUploadedImage(srcOf(id), "p1", image(type), type);

    expect(await requestsFor(id)).toEqual([]);
    expect(createdBlobs[0]!.type).toBe(type);
    expect(createdBlobs[0]!.size).toBe(8);
    // A second mount gets its own object URL, and both are cleaned up.
    expect(await requestsFor(id)).toEqual([]);
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:mock-1"], ["blob:mock-2"]]);
  });

  it("is only used for the same file in the same project", async () => {
    await seedUploadedImage(srcOf("seed-scope"), "p1", image(), "image/png");

    expect(await requestsFor("seed-scope", "p2")).toEqual(["/api/files/seed-scope/content?projectId=p2"]);
    expect(await requestsFor("seed-other")).toEqual(["/api/files/seed-other/content?projectId=p1"]);
  });

  it.each([
    ["the server stored another type", image("image/png"), "application/octet-stream"],
    ["the file is an SVG", image("image/svg+xml"), "image/svg+xml"],
    ["the file has no type", image(""), ""],
    ["the file is over the size cap", image("image/png", 10 * MB + 1), "image/png"],
  ])("still fetches when %s", async (why, file, storedMime) => {
    const id = `seed-skip-${why.replace(/ /g, "-")}`;
    await seedUploadedImage(srcOf(id), "p1", file, storedMime);

    expect(await requestsFor(id)).toHaveLength(1);
  });

  it("still fetches when the file can no longer be read", async () => {
    const file = image();
    file.arrayBuffer = () => Promise.reject(new DOMException("changed on disk", "NotReadableError"));
    await seedUploadedImage(srcOf("seed-unreadable"), "p1", file, "image/png");

    expect(await requestsFor("seed-unreadable")).toHaveLength(1);
  });

  it("expires after five minutes", async () => {
    await seedUploadedImage(srcOf("seed-ttl"), "p1", image(), "image/png");

    vi.advanceTimersByTime(5 * 60_000 - 1);
    expect(await requestsFor("seed-ttl")).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(await requestsFor("seed-ttl")).toHaveLength(1);
  });

  it("drops the oldest images first once they total more than 10 MB", async () => {
    for (const id of ["seed-a", "seed-b", "seed-c"]) {
      await seedUploadedImage(srcOf(id), "p1", image("image/png", 4 * MB), "image/png");
    }

    expect(await requestsFor("seed-b")).toEqual([]);
    expect(await requestsFor("seed-c")).toEqual([]);
    expect(await requestsFor("seed-a")).toHaveLength(1);
  });
});
