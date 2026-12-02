export const fiveMinutes = 5 * 60_000;
export const oneDay = 24 * 60 * 60_000;

export class SalesSyncError extends Error {}

export function utcMonth(now, offset = 0) {
  const date = new Date(now);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
}

export async function upstream(fetcher, url, init = {}) {
  return fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(12_000) });
}

export async function limitedBytes(response, limit) {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new SalesSyncError('too-large');
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

export async function upstreamJson(response) {
  return JSON.parse(new TextDecoder().decode(await limitedBytes(response, 3 * 1024 * 1024)));
}
