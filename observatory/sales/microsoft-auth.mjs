import { SalesSyncError, upstream, upstreamJson } from './sync-provider.mjs';

export const callbackPath = '/observatory/sales/api/microsoft-callback';
const callbackUrl = 'https://imponix.com' + callbackPath;
const scope = 'https://api.partner.microsoft.com/.default offline_access';
const cookieName = '__Host-imponix-earnings-oauth';
const guid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();
const urlEncode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = () => urlEncode(crypto.getRandomValues(new Uint8Array(32)));

export function microsoftConfig(env) {
  const { MS_EARNINGS_TENANT_ID: tenant, MS_EARNINGS_CLIENT_ID: client, MS_EARNINGS_CLIENT_SECRET: secret } = env;
  return guid.test(tenant) && guid.test(client) && secret ? { tenant, client, secret } : null;
}

const identityUrl = (config, action) => 'https://login.microsoftonline.com/' + config.tenant + '/oauth2/v2.0/' + action;
const cookie = (value, age) => cookieName + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + age;
export const clearOauthCookie = () => cookie('', 0);

export async function startMicrosoft(config) {
  const state = random(), verifier = random();
  const url = new URL(identityUrl(config, 'authorize'));
  const challenge = urlEncode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
  url.search = new URLSearchParams({
    client_id: config.client, response_type: 'code', response_mode: 'query', redirect_uri: callbackUrl,
    scope, state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
  });
  return { url: url.href, cookie: cookie(state + '.' + verifier, 600) };
}

export function microsoftCallbackGrant(request, url = new URL(request.url)) {
  const params = url.searchParams;
  const saved = request.headers.get('Cookie')?.split(';').map(item => item.trim()).find(item => item.startsWith(cookieName + '='));
  const [state, verifier] = saved?.slice(cookieName.length + 1).split('.') ?? [];
  const code = params.get('code');
  if (!code || code.length > 4096 || !state || !verifier || params.get('state') !== state) return null;
  return { code, code_verifier: verifier };
}

export async function receiveMicrosoft(request, config, fetcher = fetch) {
  const grant = microsoftCallbackGrant(request);
  if (!grant) throw new SalesSyncError('authorization');
  return requestToken(config, {
    grant_type: 'authorization_code', ...grant, redirect_uri: callbackUrl,
  }, fetcher);
}

export async function requestToken(config, grant, fetcher) {
  const response = await upstream(fetcher, identityUrl(config, 'token'), {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.client, client_secret: config.secret, scope, ...grant }),
  });
  if ([400, 401, 403].includes(response.status)) throw new SalesSyncError('authorization');
  if (!response.ok) throw new SalesSyncError('provider');
  const body = await upstreamJson(response);
  if (typeof body.access_token !== 'string' || !body.access_token
    || typeof body.refresh_token !== 'string' || !body.refresh_token || body.refresh_token.length > 16_000) {
    throw new SalesSyncError('authorization');
  }
  return body;
}

async function vaultKey(config) {
  const context = 'Imponix sales Microsoft refresh token ' + config.tenant + ' ' + config.client;
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(context + '\n' + config.secret));
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function sealToken(config, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await vaultKey(config), encoder.encode(token));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(bytes)));
}

export async function openToken(config, value) {
  try {
    const bytes = Uint8Array.from(atob(value), character => character.charCodeAt(0));
    const token = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await vaultKey(config), bytes.slice(12));
    return new TextDecoder().decode(token);
  } catch {
    throw new SalesSyncError('authorization');
  }
}
