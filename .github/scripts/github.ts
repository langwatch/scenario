// The GitHub REST client the CI scripts beside it share: the request headers
// and a GET that walks every page of a listing.
//
// Deliberately dependency-free and run with `node --experimental-strip-types`:
// there is no install step on the runner.
//
// Used by pr-token-usage.ts and review-bot-wake.ts; nextPageUrl is tested in
// pr-token-usage.test.ts.

export const githubHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "Content-Type": "application/json",
});

/** GitHub's `Link` header is the only reliable end-of-listing signal. A fixed
 * page cap stops looking while more may still be ahead: the comment upsert
 * would POST a second comment, the check wait would miss a red check. */
export const nextPageUrl = (linkHeader: string | null): string | null => {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match?.[1]) return match[1];
  }
  return null;
};

/** GETs url and each next page after it, yielding every page's parsed JSON
 * body. A non-OK answer throws "<what> failed with <status>". Breaking out of
 * the loop stops reading pages. */
export async function* githubPages(
  url: string,
  { token, what, timeoutMs }: { token: string; what: string; timeoutMs?: number },
): AsyncGenerator<unknown> {
  let next: string | null = url;
  while (next) {
    const response: Response = await fetch(next, {
      headers: githubHeaders(token),
      ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
    });
    if (!response.ok) throw new Error(`${what} failed with ${response.status}`);
    yield await response.json();
    next = nextPageUrl(response.headers.get("link"));
  }
}
