import { useState, type ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";

/** MemoryRouter, but the kind of router main.tsx uses, which useBlocker needs. */
export function TestRouter({ initialEntries, children }: { initialEntries: string[]; children: ReactNode }) {
  const [router] = useState(() => createMemoryRouter([{ path: "*", element: children }], { initialEntries }));
  return <RouterProvider router={router} />;
}
