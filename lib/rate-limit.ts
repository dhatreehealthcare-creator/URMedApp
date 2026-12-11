/**
 * A first line of defence against one source flooding the API. Counts are held
 * in memory by each Worker instance, so the limit is approximate; it is not a
 * replacement for a rate-limiting rule at Cloudflare.
 *
 * Limits are generous because many Indian mobile users share one IP address:
 * a signed-in user is therefore counted by their session, not their address.
 */
const WINDOW_MS = 60_000;
export const LIMITS = {
  /** Changes (orders, uploads, updates) by one signed-in session or one anonymous address. */
  write: 60,
  /** Searching and browsing by one signed-in session or one anonymous address. */
  read: 300,
  /** Everything from one address, however many sessions it claims to have. */
  address: 1500,
};
const MAX_KEYS = 20_000;

type Counter = { count: number; resetAt: number };

export function createRateLimiter() {
  const counters = new Map<string, Counter>();
  const hit = (key: string, limit: number, now: number) => {
    let counter = counters.get(key);
    if (!counter || counter.resetAt <= now) {
      if (counters.size >= MAX_KEYS) {
        for (const [old, value] of counters) if (value.resetAt <= now) counters.delete(old);
        if (counters.size >= MAX_KEYS) counters.clear();
      }
      counter = { count: 0, resetAt: now + WINDOW_MS };
      counters.set(key, counter);
    }
    counter.count += 1;
    return counter.count > limit ? Math.max(1, Math.ceil((counter.resetAt - now) / 1000)) : 0;
  };

  /** A 429 response when this request is over a limit, otherwise null. */
  return function limit(request: Request, now = Date.now()): Response | null {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith("/api/")) return null;
    // Payment notifications come from the provider, are signed, and must not be dropped.
    if (pathname.startsWith("/api/webhooks/")) return null;
    // Cloudflare sets this on every public request. Without it (local development) there is no one to limit.
    const address = request.headers.get("cf-connecting-ip") ?? "";
    if (!address || address === "127.0.0.1" || address === "::1") return null;

    const reading = request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS";
    const session = request.headers.get("authorization")?.slice(-40) ?? "";
    const who = session ? `session:${session}` : `address:${address}`;
    const wait = hit(`all:${address}`, LIMITS.address, now) || hit(`${reading ? "read" : "write"}:${who}`, reading ? LIMITS.read : LIMITS.write, now);
    if (!wait) return null;
    return Response.json(
      { error: "Too many requests. Please wait a minute and try again." },
      { status: 429, headers: { "Retry-After": String(wait), "Cache-Control": "no-store" } },
    );
  };
}
