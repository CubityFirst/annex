// Counts writes (any non-GET request) still in flight, so the one automatic
// reload in lib/lazyRoute.tsx never cuts off a save that a normal in-app
// navigation would have let finish - e.g. the drawing canvas saves as it
// unmounts. Wraps window.fetch because many pages call it directly.
let inFlight = 0;

export function trackPendingWrites(): void {
  const originalFetch = window.fetch;
  window.fetch = async (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (/^(GET|HEAD)$/i.test(method)) return originalFetch.call(window, input, init);
    inFlight++;
    try {
      return await originalFetch.call(window, input, init);
    } finally {
      inFlight--;
    }
  };
}

// Resolves true once no write has been in flight for a few checks in a row
// (one save can queue another), or false if that takes longer than timeoutMs.
export async function writesSettled(timeoutMs = 10_000): Promise<boolean> {
  const stepMs = 50;
  let quietChecks = 0;
  for (let waited = 0; waited < timeoutMs; waited += stepMs) {
    quietChecks = inFlight === 0 ? quietChecks + 1 : 0;
    if (quietChecks === 4) return true;
    await new Promise(resolve => setTimeout(resolve, stepMs));
  }
  return false;
}
