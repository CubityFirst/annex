// Calls a route handler the way the worker does: a JSON request, the signed-in
// user and the parsed URL.
export function routeCaller<E, U>(handler: (request: Request, env: E, user: U, url: URL) => Promise<Response>, user: U) {
  return (env: E, method: string, path: string, body?: unknown) => {
    const url = new URL(`http://localhost${path}`);
    const request = new Request(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    return handler(request, env, user, url);
  };
}
