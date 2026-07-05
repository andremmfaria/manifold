import { ProviderRateLimitError, SyncError } from "../exceptions.js";

/**
 * Node port of `manifold.providers.truelayer.client.TrueLayerClient`. 429 retry: exactly 3
 * attempts, backoff starting at 1s and doubling (1 -> 2 -> 4), matching Python's `delay = 1; ...;
 * delay *= 2` loop precisely -- after the 3rd 429 the loop falls through and raises
 * `ProviderRateLimitError`, it does NOT sleep after the 3rd attempt (Python's `for _ in range(3)`
 * body sleeps then `continue`s back to the top; the loop simply ends after the 3rd iteration).
 */
export class TrueLayerClient {
  private readonly baseUrl: string;
  private readonly accessToken: string;

  constructor(accessToken: string, sandbox: boolean) {
    this.baseUrl = sandbox ? "https://api.truelayer-sandbox.com" : "https://api.truelayer.com";
    this.accessToken = accessToken;
  }

  async get(path: string): Promise<Record<string, unknown>> {
    let delay = 1;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch(`${this.baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 429) {
        await sleep(delay * 1000);
        delay *= 2;
        continue;
      }
      if (response.status >= 400) {
        throw new SyncError("TrueLayer request failed", {
          detail: { status_code: response.status, path },
        });
      }
      return (await response.json()) as Record<string, unknown>;
    }
    throw new ProviderRateLimitError({ detail: { path } });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
