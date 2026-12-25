import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Outlet, Route, Routes } from "react-router-dom";

// The real editor needs layout. This stand-in uploads through the same prop as
// a paste, then renders the returned URL with the real image component.
vi.mock("@/components/wysiwyg/WysiwygEditor", async () => {
  const { useState } = await import("react");
  const { AuthenticatedImage } = await import("@/components/AuthenticatedImage");
  return {
    WysiwygEditor: ({ onPasteImage, rendererCtx }: {
      onPasteImage?: (file: File) => Promise<{ url: string; alt: string }>;
      rendererCtx: { projectId?: string };
    }) => {
      const [image, setImage] = useState<{ url: string; alt: string } | null>(null);
      return (
        <>
          <button onClick={() => onPasteImage?.(pasted).then(setImage, () => {})}>paste</button>
          {image && <AuthenticatedImage src={image.url} alt={image.alt} projectId={rendererCtx.projectId} />}
        </>
      );
    },
  };
});

import { AuthenticatedImage } from "@/components/AuthenticatedImage";
import { TestRouter } from "@/test/TestRouter";
import { DocPage } from "./DocPage";

// jsdom's Blob has no arrayBuffer().
if (typeof Blob.prototype.arrayBuffer !== "function") {
  Blob.prototype.arrayBuffer = function (this: Blob): Promise<ArrayBuffer> {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(this);
    });
  };
}

const PNG_BYTES = 2 * 1024 * 1024;
let pasted: File;
let uploadOk: boolean;
let nextFile = 0;
let doc: { id: string; title: string; content: string; folder_id: null; updated_at: string; published_at: null; myRole: string };
/** Requests for image content, and the bytes they downloaded. */
let downloads: { url: string; bytes: number }[];

beforeEach(() => {
  pasted = new File([new Uint8Array(PNG_BYTES)], "image.png", { type: "image/png" });
  uploadOk = true;
  nextFile++;
  downloads = [];
  doc = { id: "d1", title: "Doc", content: "body", folder_id: null, updated_at: "2026-01-01T00:00:00Z", published_at: null, myRole: "editor" };
  let blobs = 0;
  URL.createObjectURL = vi.fn(() => `blob:mock-${++blobs}`) as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as typeof URL.revokeObjectURL;

  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const json = (data: unknown, ok = true) => new Response(JSON.stringify(ok ? { ok, data } : { ok, error: "Upload rejected." }), { status: ok ? 200 : 400 });
    if (url === "/api/files" && init?.method === "POST") {
      return json({ id: `file-${nextFile}`, mime_type: "image/png" }, uploadOk);
    }
    if (/^\/api\/files\/[^/]+\/content/.test(url)) {
      downloads.push({ url, bytes: pasted.size });
      return { ok: true, status: 200, blob: async () => pasted } as unknown as Response;
    }
    if (url === "/api/docs/d1") {
      if (init?.method === "PUT") doc = { ...doc, ...JSON.parse(init.body as string) };
      return json(doc);
    }
    return json([]);
  }));
});

function renderPage(path: string) {
  const context = {
    updateDocTitle: () => {}, addDoc: () => {}, setBreadcrumbs: () => {}, headerActionSlot: null,
    projectName: "Site", projectPublishedAt: null, changelogMode: "off", docs: [],
    folders: [{ id: "assets", name: "doc_assets", parent_id: null }],
    aiEnabled: false, aiSummarizationType: "off", projectFeatures: 0, currentUser: null,
  };
  return render(
    <TestRouter initialEntries={[path]}>
      <Routes>
        <Route element={<Outlet context={context} />}>
          <Route path="/projects/:projectId/docs/new" element={<DocPage />} />
          <Route path="/projects/:projectId/docs/:docId" element={<DocPage />} />
        </Route>
      </Routes>
    </TestRouter>,
  );
}

const blobImage = () => waitFor(() => {
  const img = document.querySelector("img[src^='blob:']");
  expect(img).not.toBeNull();
  return img!;
});

describe("DocPage image upload", () => {
  it("shows a pasted image without downloading it back", async () => {
    renderPage("/projects/p1/docs/new");
    fireEvent.click(await screen.findByText("paste"));

    expect(await blobImage()).toHaveAttribute("data-original-src", `/api/files/file-${nextFile}/content`);
    expect(downloads).toEqual([]);
  });

  it("shows a new header image without downloading it back", async () => {
    const { container } = renderPage("/projects/p1/docs/d1");
    const input = await waitFor(() => {
      const el = container.querySelector<HTMLInputElement>("input[type=file]");
      expect(el).not.toBeNull();
      return el!;
    });
    fireEvent.change(input, { target: { files: [pasted] } });

    expect(await blobImage()).toHaveAttribute("data-original-src", `/api/files/file-${nextFile}/content`);
    expect(downloads).toEqual([]);
  });

  it("keeps nothing from a failed upload", async () => {
    uploadOk = false;
    renderPage("/projects/p1/docs/new");
    await act(async () => { fireEvent.click(await screen.findByText("paste")); });
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/files", expect.anything()));

    render(<AuthenticatedImage src={`/api/files/file-${nextFile}/content`} projectId="p1" alt="" />);
    await blobImage();
    expect(downloads).toEqual([{ url: `/api/files/file-${nextFile}/content?projectId=p1`, bytes: PNG_BYTES }]);
  });
});
