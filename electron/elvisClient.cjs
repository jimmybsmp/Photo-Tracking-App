'use strict';

/**
 * WoodWing Elvis / Assets REST client — protocol only.
 *
 * Nothing in here touches Electron or the network directly: every request
 * goes through an injected `transport`, so this file can be exercised against
 * a mock server from plain Node (see scripts/test-elvis.mjs) as well as run
 * for real over Electron's `net` module (see elvisTransport.cjs).
 *
 * How Elvis authenticates, which is the part the first version got wrong:
 * there is no static API key. A client POSTs `username` + `password` to
 * `<base>/login` and gets back JSON with `loginSuccess`. Elvis 6 and WoodWing
 * Assets return an `authToken`, sent afterwards as `Authorization: Bearer`.
 * Elvis 5 returns a `csrfToken` instead and keeps the session in a cookie;
 * every later call then needs that cookie plus an `X-CSRF-TOKEN` header.
 * Both shapes are handled — the transport keeps cookies, this keeps tokens.
 *
 * A login consumes one of the server's API licences, so the session is
 * cached and reused rather than logging in per request.
 *
 * What PhotoTrack does in Elvis, and nothing more: it reads the assets a
 * retoucher has linked shots to (by id), downloads their previews, and keeps
 * one shared tracking file per shoot. Files go up as multipart: `create`
 * takes `Filedata` plus the `assetPath` to put it at; `update` with
 * `Filedata` checks the file in as a new version of the same asset, so the
 * shared file keeps one id however often it changes. It never writes to a
 * photo.
 */

const DEFAULT_TIMEOUT_NOTE = 'no response within 20 seconds';
const PAGE_SIZE = 200;
/** Ids per search when refreshing linked assets — keeps each query short. */
const ID_BATCH = 50;
/** Candidates shown when looking an asset up by name. */
const LOOKUP_LIMIT = 20;
const ASSET_ID = /^[A-Za-z0-9_-]{2,}$/;
/** Upper bound on one pull — far beyond one shoot, short of runaway. */
const MAX_ASSETS = 10000;

/**
 * Normalise what someone typed into a base URL that ends at `/services`.
 * People reasonably paste the address they use in a browser
 * (`https://dam.company.com`), and every API path lives under `/services`.
 */
function resolveBase(endpoint) {
  const trimmed = String(endpoint || '').trim().replace(/\/+$/, '');
  if (!trimmed) return { ok: false, error: 'No server address entered.' };
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, error: `"${trimmed}" is not a valid web address.` };
  }
  if (url.pathname === '' || url.pathname === '/') url.pathname = '/services';
  return { ok: true, base: url.toString().replace(/\/+$/, '') };
}

const formBody = (params) =>
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');

/** A multipart/form-data body — how Elvis takes a file (`Filedata`) with its parameters. */
function multipartBody(fields, file) {
  const boundary = `----PhotoTrack${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value)}\r\n`, 'utf8'));
  }
  const safeName = String(file.fileName).replace(/["\r\n]/g, '_');
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="Filedata"; filename="${safeName}"\r\n` +
        `Content-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`,
      'utf8',
    ),
    Buffer.from(file.bytes),
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  );
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Quote a value for an Elvis (Lucene) query: only `"` and `\` need escaping inside quotes. */
const quoteQuery = (value) => `"${String(value).replace(/(["\\])/g, '\\$1')}"`;
/** Escape a bare (unquoted) term, so a prefix search can end in `*`. */
const escapeTerm = (value) => String(value).replace(/([+\-!(){}[\]^"~*?:\\/&|])/g, '\\$1');

/**
 * What someone pasted to point a shot at an Elvis asset: the asset id, a
 * link copied from Elvis (which carries the id), or a file name.
 */
function parseAssetRef(text) {
  const t = String(text || '').trim();
  if (!t) return { kind: 'empty' };
  if (/^[a-z]+:\/\//i.test(t) || t.startsWith('/') || t.includes('#/')) {
    const m =
      /[?&#](?:assetId|assetid|id)=([A-Za-z0-9_-]{2,})/.exec(t) ||
      /\/(?:file|preview|thumbnail|asset|assets)\/([A-Za-z0-9_-]{2,})(?:[/?#]|$)/.exec(t);
    return m ? { kind: 'id', id: m[1], fromLink: true } : { kind: 'bad-link' };
  }
  if (ASSET_ID.test(t)) return { kind: 'id-or-name', id: t, name: t };
  return { kind: 'name', name: t };
}

function parseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Turn a low-level failure into something a person can act on. */
function explainNetworkError(message, url) {
  const m = String(message);
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  if (/NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN/i.test(m)) {
    return (
      `This Mac can't find a server called "${host}". Check the spelling. If this machine is ` +
      `air-gapped, the Elvis server has to be on that same isolated network — a WoodWing-hosted ` +
      `(cloud) server can't be reached from it at all.`
    );
  }
  if (/CONNECTION_REFUSED|ECONNREFUSED/i.test(m)) {
    return `"${host}" exists but refused the connection. The port may be wrong, or Elvis isn't running there.`;
  }
  if (/TIMED_OUT|ETIMEDOUT|ADDRESS_UNREACHABLE|NETWORK_UNREACHABLE|INTERNET_DISCONNECTED|timed out/i.test(m)) {
    return (
      `Nothing answered from "${host}" (${DEFAULT_TIMEOUT_NOTE}). This machine probably has no network ` +
      `route to it — a firewall, a VPN that isn't connected, or the air gap itself.`
    );
  }
  if (/CERT|certificate|SSL|self.signed|unable to verify/i.test(m)) {
    return (
      `The server's HTTPS certificate isn't trusted by this Mac. If your company issues its own ` +
      `certificates, install its root certificate in Keychain Access (System keychain, set to Always ` +
      `Trust) — the same fix Safari would need.`
    );
  }
  if (/PROXY|TUNNEL_CONNECTION_FAILED/i.test(m)) {
    return (
      `This Mac sends web traffic through a proxy, and the proxy couldn't reach "${host}". Either the ` +
      `name is wrong, or the server is internal and the proxy shouldn't be used for it — ask IT to add it ` +
      `to the proxy bypass list (System Preferences → Network → Advanced → Proxies).`
    );
  }
  return null;
}

function explainHttpStatus(status, stage) {
  if (status === 404) {
    return (
      'The server answered but has no Elvis API at that address. The address should normally end in ' +
      '"/services" — e.g. https://dam.company.com/services — and the search/update paths should be ' +
      '"/search" and "/update".'
    );
  }
  if (status === 401 || status === 403) {
    return stage === 'login'
      ? 'The server rejected the login. Check the username and password.'
      : 'The server rejected the request as not logged in, or this account lacks permission for it.';
  }
  if (status >= 500) return 'The Elvis server reported an internal error. Its administrator can see the cause in the server log.';
  return null;
}

/** An Elvis error envelope can arrive with HTTP 200, so the body is checked too. */
function bodyError(json) {
  if (json && typeof json === 'object' && json.errorcode) {
    return { status: Number(json.errorcode) || 0, message: json.message || `Elvis error ${json.errorcode}` };
  }
  return null;
}

function createElvisClient(transport) {
  /** Cached sessions, keyed by server + user, so each sync isn't a fresh login. */
  const sessions = new Map();

  const sessionKey = (base, config) => `${base}|${config.authMode}|${config.username || ''}`;

  function staticAuthHeaders(config) {
    if (config.authMode === 'apikey' && config.apiKey) return { Authorization: `Bearer ${config.apiKey}` };
    if (config.authMode === 'basic' && config.username) {
      const token = Buffer.from(`${config.username}:${config.password || ''}`).toString('base64');
      return { Authorization: `Basic ${token}` };
    }
    return {};
  }

  /** One HTTP exchange, with every failure turned into a uniform result. */
  async function exchange(stage, url, { method = 'POST', headers = {}, params, multipart } = {}) {
    let target = url;
    let body;
    const sendHeaders = { Accept: 'application/json', ...headers };
    if (multipart) {
      const built = multipartBody(multipart.fields, multipart.file);
      body = built.body;
      sendHeaders['Content-Type'] = built.contentType;
    } else if (params) {
      if (method === 'GET') {
        target = `${url}${url.includes('?') ? '&' : '?'}${formBody(params)}`;
      } else {
        body = formBody(params);
        sendHeaders['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
      }
    }

    let response;
    try {
      response = await transport({ url: target, method, headers: sendHeaders, body });
    } catch (error) {
      const message = String(error && error.message ? error.message : error);
      return { ok: false, stage, url, error: message, hint: explainNetworkError(message, url) };
    }
    const bodyText = Buffer.isBuffer(response.body) ? response.body.toString('utf8') : String(response.body ?? '');

    const json = parseJson(bodyText);
    const inBody = bodyError(json);
    const status = inBody ? inBody.status : response.status;
    const ok = !inBody && response.status >= 200 && response.status < 300;
    if (!ok) {
      const snippet = inBody ? inBody.message : bodyText.slice(0, 300);
      return {
        ok: false,
        stage,
        url,
        status,
        error: `HTTP ${status}${snippet ? ` — ${snippet}` : ''}`,
        hint: explainHttpStatus(status, stage),
      };
    }
    if (json === undefined) {
      return {
        ok: false,
        stage,
        url,
        status,
        error: 'The server answered, but not with JSON — this address is probably a web page, not the Elvis API.',
        hint: explainHttpStatus(404, stage),
      };
    }
    return { ok: true, stage, url, status, body: json };
  }

  async function login(base, config) {
    if (!config.username) {
      return { ok: false, stage: 'login', error: 'Enter the Elvis username and password to log in.' };
    }
    const result = await exchange('login', `${base}/login`, {
      params: { username: config.username, password: config.password || '' },
    });
    if (!result.ok) return result;

    const body = result.body || {};
    if (body.loginSuccess === false) {
      return {
        ok: false,
        stage: 'login',
        url: result.url,
        error: body.loginFaultMessage || 'Login refused.',
        hint:
          'Elvis refused this login. Besides a wrong username or password, this happens when the server ' +
          'has no free API licences — an Elvis administrator can check that.',
      };
    }

    const headers = {};
    if (body.authToken) headers.Authorization = `Bearer ${body.authToken}`;
    if (body.csrfToken) headers['X-CSRF-TOKEN'] = body.csrfToken;
    return {
      ok: true,
      stage: 'login',
      url: result.url,
      headers,
      scheme: body.authToken ? 'auth token (Elvis 6 / Assets)' : body.csrfToken ? 'session cookie + CSRF token (Elvis 5)' : 'session cookie',
    };
  }

  async function authHeadersFor(base, config, { fresh = false } = {}) {
    if (config.authMode !== 'login') return { ok: true, headers: staticAuthHeaders(config) };
    const key = sessionKey(base, config);
    if (!fresh && sessions.has(key)) return { ok: true, headers: sessions.get(key), cached: true };
    const result = await login(base, config);
    if (!result.ok) return result;
    sessions.set(key, result.headers);
    return { ok: true, headers: result.headers, scheme: result.scheme };
  }

  /** Make an authenticated call, logging in again once if the session expired. */
  async function authed(stage, base, config, path, options) {
    const auth = await authHeadersFor(base, config);
    if (!auth.ok) return auth;
    let result = await exchange(stage, `${base}${path}`, { ...options, headers: auth.headers });
    if (!result.ok && result.status === 401 && config.authMode === 'login' && auth.cached) {
      const again = await authHeadersFor(base, config, { fresh: true });
      if (!again.ok) return again;
      result = await exchange(stage, `${base}${path}`, { ...options, headers: again.headers });
    }
    return result;
  }

  function normalizeHits(body) {
    const rawHits = Array.isArray(body) ? body : Array.isArray(body && body.hits) ? body.hits : [];
    return rawHits.map((hit) => {
      const metadata = hit.metadata || hit;
      return {
        id: String(hit.id ?? metadata.id ?? ''),
        name: metadata.filename ?? metadata.name ?? hit.name,
        thumbnailUrl: hit.thumbnailUrl ?? metadata.thumbnailUrl,
        previewUrl: hit.previewUrl ?? metadata.previewUrl,
        originalUrl: hit.originalUrl ?? metadata.originalUrl,
        metadata,
      };
    });
  }

  async function searchPage(config, { num, start, q }) {
    const resolved = resolveBase(config.endpoint);
    if (!resolved.ok) return { ok: false, stage: 'address', error: resolved.error };
    const method = config.searchMethod === 'GET' ? 'GET' : 'POST';
    const result = await authed('search', resolved.base, config, config.searchPath || '/search', {
      method,
      params: { q: q || '*', start, num, metadataToReturn: 'all' },
    });
    if (!result.ok) return result;
    const hits = normalizeHits(result.body);
    const totalHits = result.body && typeof result.body.totalHits === 'number' ? result.body.totalHits : hits.length;
    return { ok: true, url: result.url, status: result.status, hits, totalHits };
  }

  /**
   * Every asset the query matches, a page at a time. Elvis caps how many
   * hits one request returns, so a shoot bigger than one page would silently
   * lose its tail without this.
   */
  async function search(config, { num, limit = MAX_ASSETS, q } = {}) {
    if (num) return searchPage(config, { num, start: 0, q });
    const hits = [];
    let totalHits = 0;
    let url;
    for (let start = 0; start < limit; start += PAGE_SIZE) {
      const page = await searchPage(config, { num: PAGE_SIZE, start, q });
      if (!page.ok) return page;
      url = page.url;
      totalHits = page.totalHits;
      hits.push(...page.hits);
      if (page.hits.length < PAGE_SIZE || hits.length >= totalHits) break;
    }
    return { ok: true, url, hits, totalHits, truncated: totalHits > hits.length };
  }

  /**
   * Download a file from the configured Elvis server only: the request
   * carries the login, and a URL supplied in a search result must never be
   * able to send that login to some other host.
   */
  async function download(config, fileUrl, { accept = '*/*', imageOnly = false } = {}) {
    const resolved = resolveBase(config.endpoint);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    let target;
    try {
      target = new URL(fileUrl, resolved.base + '/');
    } catch {
      return { ok: false, error: 'Invalid file address' };
    }
    if (target.origin !== new URL(resolved.base).origin) {
      return { ok: false, error: `Refusing to send the Elvis login to ${target.origin}` };
    }
    const auth = await authHeadersFor(resolved.base, config);
    if (!auth.ok) return auth;
    let response;
    try {
      // no-cache: a shared file changes under the same address between syncs.
      response = await transport({ url: target.toString(), method: 'GET', headers: { ...auth.headers, Accept: accept, 'Cache-Control': 'no-cache' } });
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    }
    if (response.status < 200 || response.status >= 300) return { ok: false, status: response.status, error: `HTTP ${response.status}` };
    const contentType = String(response.contentType || '').split(';')[0].trim();
    if (imageOnly && contentType && !contentType.startsWith('image/')) return { ok: false, error: `Not an image (${contentType})` };
    return { ok: true, bytes: new Uint8Array(response.body), mime: contentType || (imageOnly ? 'image/jpeg' : 'application/octet-stream') };
  }

  /** A preview or thumbnail. */
  const fetchImage = (config, imageUrl) => download(config, imageUrl, { accept: 'image/*', imageOnly: true });

  /**
   * Every asset at exactly `assetPath`. Searched by folder and matched here,
   * not by an assetPath query: folder search is what every Elvis version
   * indexes the same way, and an exact match decided on this side can't be
   * loosened by how a server tokenises paths. Normally zero or one hit; more
   * than one happens only if two sites created the file at the same moment.
   */
  async function findFile(config, assetPath) {
    const path = String(assetPath || '').trim();
    const slash = path.lastIndexOf('/');
    if (slash < 0 || slash === path.length - 1) return { ok: false, stage: 'file', error: `"${path}" is not a full path like /PhotoTrack/Gala.ptdelta` };
    const folder = path.slice(0, slash) || '/';
    const found = await search(config, { q: `folderPath:${quoteQuery(folder)}`, limit: 2000 });
    if (!found.ok) return found;
    const want = path.toLowerCase();
    const pathOf = (hit) => {
      const m = hit.metadata || {};
      const direct = typeof m.assetPath === 'string' ? m.assetPath : '';
      if (direct) return direct;
      const folderPath = typeof m.folderPath === 'string' ? m.folderPath : '';
      const name = typeof m.filename === 'string' ? m.filename : typeof m.name === 'string' ? m.name : '';
      return folderPath && name ? `${folderPath.replace(/\/+$/, '')}/${name}` : '';
    };
    const hits = found.hits
      .filter((hit) => pathOf(hit).toLowerCase() === want)
      .sort((a, b) => a.id.localeCompare(b.id));
    return { ok: true, url: found.url, hits };
  }

  /**
   * Every temporary relay delta file for `assetPath` inside `<folder>/_relay/`.
   * Used when a remote account can upload new files (`/create`) but is blocked
   * by Elvis permissions or a firewall from replacing the main `.ptdelta` file
   * in-place (`/update`).
   */
  async function findRelayFiles(config, assetPath) {
    const path = String(assetPath || '').trim();
    const slash = path.lastIndexOf('/');
    if (slash < 0 || slash === path.length - 1) {
      return { ok: false, stage: 'file', error: `"${path}" is not a full path like /PhotoTrack/Gala.ptdelta` };
    }
    const folder = path.slice(0, slash) || '/';
    const fileName = path.slice(slash + 1);
    const stem = fileName.replace(/\.ptdelta$/i, '').toLowerCase();
    const relayFolder = `${folder === '/' ? '' : folder}/_relay`;
    const prefix = `${stem}--`;
    const found = await search(config, { q: `folderPath:${quoteQuery(relayFolder)}`, limit: 2000 });
    if (!found.ok) return found;
    const nameOf = (hit) => {
      const m = hit.metadata || {};
      return String(m.filename || m.name || hit.name || '');
    };
    const hits = found.hits
      .filter((hit) => {
        const n = nameOf(hit).toLowerCase();
        return n.startsWith(prefix) && n.endsWith('.ptdelta');
      })
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.id.localeCompare(b.id));
    return { ok: true, url: found.url, hits };
  }

  /**
   * Delete absorbed temporary relay `.ptdelta` files from Elvis (`POST /services/remove`).
   * Never called on photo assets.
   */
  async function removeFiles(config, ids) {
    const unique = [...new Set((ids || []).filter((id) => typeof id === 'string' && id.trim()))];
    if (unique.length === 0) return { ok: true, removed: 0 };
    const resolved = resolveBase(config.endpoint);
    if (!resolved.ok) return { ok: false, stage: 'address', error: resolved.error };
    const result = await authed('remove', resolved.base, config, '/remove', {
      method: 'POST',
      params: { ids: unique.join(',') },
    });
    if (!result.ok) return result;
    const processed =
      result.body && typeof result.body.processedCount === 'number'
        ? result.body.processedCount
        : unique.length;
    return { ok: true, url: result.url, status: result.status, removed: processed };
  }

  /**
   * Put a file into Elvis: a new asset at `assetPath`, or — given `id` — a
   * new version of that asset. Returns the asset id either way.
   */
  async function upload(config, { id, assetPath, fileName, bytes, contentType }) {
    const resolved = resolveBase(config.endpoint);
    if (!resolved.ok) return { ok: false, stage: 'address', error: resolved.error };
    const name = fileName || String(assetPath || '').split('/').pop() || 'file';
    const file = { fileName: name, bytes, contentType };
    const result = id
      ? await authed('upload', resolved.base, config, '/update', { method: 'POST', multipart: { fields: { id }, file } })
      : await authed('upload', resolved.base, config, '/create', { method: 'POST', multipart: { fields: { assetPath }, file } });
    if (!result.ok) return result;
    const body = result.body || {};
    return { ok: true, url: result.url, status: result.status, id: String(body.id ?? id ?? '') };
  }

  /**
   * Find the asset a shot should link to, from whatever was pasted: an id or
   * an Elvis link resolves to that one asset; a file name (or the start of
   * one — the shot number) lists the candidates, newest first, each with its
   * folder so the right one is obvious.
   */
  async function lookup(config, text) {
    const ref = parseAssetRef(text);
    if (ref.kind === 'empty') return { ok: false, stage: 'lookup', error: 'Paste the Elvis asset id or link, or type the file name.' };
    if (ref.kind === 'bad-link') {
      return { ok: false, stage: 'lookup', error: 'That link has no asset id in it. Copy the link from the asset itself in Elvis, or paste its id.' };
    }
    if (ref.id) {
      const byId = await search(config, { q: `id:${quoteQuery(ref.id)}`, num: 1 });
      if (!byId.ok) return byId;
      if (byId.hits.length) return { ok: true, hits: byId.hits, by: 'id' };
      if (ref.kind === 'id') return { ok: false, stage: 'lookup', error: `No asset with the id ${ref.id} — or this account can't see it.` };
    }
    const name = ref.name.trim();
    const clauses = [`name:${quoteQuery(name)}`, `filename:${quoteQuery(name)}`];
    if (!/\s/.test(name)) clauses.push(`name:${escapeTerm(name)}*`);
    const found = await search(config, { q: clauses.join(' OR '), num: LOOKUP_LIMIT });
    if (!found.ok) return found;
    const exact = name.toLowerCase();
    const modified = (hit) => Number(new Date(hit.metadata?.assetModified ?? hit.metadata?.fileModified ?? 0)) || 0;
    const hits = found.hits
      .filter((hit) => !/\.(ptdelta|phototrack)$/i.test(String(hit.name || '')))
      .sort((a, b) => Number(String(b.name).toLowerCase() === exact) - Number(String(a.name).toLowerCase() === exact) || modified(b) - modified(a));
    return { ok: true, hits, by: 'name', more: found.totalHits > found.hits.length };
  }

  /**
   * The linked assets, by id — what a sync checks for new versions. Ids no
   * longer found (deleted, moved out of reach) come back in `missing`.
   */
  async function assetsById(config, ids) {
    const unique = [...new Set((ids || []).filter((id) => typeof id === 'string' && id))];
    const hits = [];
    for (let i = 0; i < unique.length; i += ID_BATCH) {
      const batch = unique.slice(i, i + ID_BATCH);
      const found = await search(config, { q: batch.map((id) => `id:${quoteQuery(id)}`).join(' OR '), num: batch.length });
      if (!found.ok) return found;
      hits.push(...found.hits);
    }
    const seen = new Set(hits.map((h) => h.id));
    return { ok: true, hits, missing: unique.filter((id) => !seen.has(id)) };
  }

  /** The shared tracking files in a folder, for joining a project someone else started. */
  async function listFiles(config, folder) {
    const f = String(folder || '').trim().replace(/\/+$/, '');
    if (!f.startsWith('/')) return { ok: false, stage: 'file', error: 'Enter a folder path, like /PhotoTrack' };
    const found = await search(config, { q: `folderPath:${quoteQuery(f)}`, limit: 2000 });
    if (!found.ok) return found;
    const hits = found.hits
      .filter(
        (hit) =>
          /\.ptdelta$/i.test(String(hit.name || '')) &&
          !/\.photos\.ptdelta$/i.test(String(hit.name || '')) &&
          !/--[A-Za-z0-9_-]+-\d+\.ptdelta$/i.test(String(hit.name || '')),
      )
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return { ok: true, hits };
  }

  /**
   * OpticPlan handoff / live-sync JSON files exported to Elvis (`phototrack-manifest.json`,
   * `*.phototrack.json`, `opticplan-live.json`, `*-live.json`, `*-update-*.json`).
   * If `folder` is provided, searches that folder and its subfolders; if empty or `/`,
   * searches across Elvis for OpticPlan handoff files.
   */
  async function listOpticPlanFiles(config, folder) {
    const f = String(folder || '').trim().replace(/\/+$/, '');
    const isOpticPlanName = (raw) => {
      const n = String(raw || '').toLowerCase();
      if (!n.endsWith('.json')) return false;
      if (n.endsWith('_slot.json') || n.endsWith('.elvis.json')) return false;
      return (
        n === 'phototrack-manifest.json' ||
        n.endsWith('.phototrack.json') ||
        n.endsWith('-live.json') ||
        /-update-\d{8}-\d{6}-.+\.json$/.test(n) ||
        n.includes('opticplan')
      );
    };

    let q;
    if (!f || f === '/') {
      q = [
        `filename:${quoteQuery('phototrack-manifest.json')}`,
        `name:${quoteQuery('phototrack-manifest.json')}`,
        'filename:opticplan*',
        'name:opticplan*',
      ].join(' OR ');
    } else if (!f.startsWith('/')) {
      return { ok: false, stage: 'file', error: 'Start the folder path with /, e.g. /Live Events' };
    } else {
      q = `folderPath:${quoteQuery(f)} OR ancestorPaths:${quoteQuery(f)}`;
    }

    const found = await search(config, { q, limit: 2000 });
    if (!found.ok) return found;
    const modified = (hit) => Number(new Date(hit.metadata?.assetModified ?? hit.metadata?.fileModified ?? 0)) || 0;
    const priority = (hit) => {
      const n = String(hit.name || '').toLowerCase();
      if (n === 'phototrack-manifest.json' || n.endsWith('.phototrack.json')) return 2;
      if (n.endsWith('-live.json')) return 1;
      return 0;
    };
    const hits = found.hits
      .filter((hit) => isOpticPlanName(hit.name || hit.metadata?.filename || hit.metadata?.name))
      .sort((a, b) => modified(b) - modified(a) || priority(b) - priority(a) || String(a.name).localeCompare(String(b.name)));
    return { ok: true, hits };
  }

  /**
   * Walk the connection one step at a time and report each, so a failure
   * says *where* it broke — address, network, login, or search — instead of
   * one undifferentiated "couldn't connect".
   */
  async function test(config) {
    const steps = [];
    const resolved = resolveBase(config.endpoint);
    if (!resolved.ok) {
      steps.push({ ok: false, label: 'Server address', detail: resolved.error });
      return { ok: false, steps };
    }
    steps.push({ ok: true, label: 'Server address', detail: resolved.base });

    if (config.authMode === 'login') {
      const auth = await authHeadersFor(resolved.base, config, { fresh: true });
      if (!auth.ok) {
        steps.push({ ok: false, label: 'Log in', detail: auth.error, hint: auth.hint, url: auth.url });
        return { ok: false, steps };
      }
      steps.push({ ok: true, label: 'Log in', detail: `Logged in as ${config.username} — ${auth.scheme}` });
    } else {
      steps.push({ ok: true, label: 'Log in', detail: config.authMode === 'none' ? 'Skipped — no authentication selected' : `Using ${config.authMode} credentials` });
    }

    const found = await search(config, { num: 1 });
    if (!found.ok) {
      steps.push({ ok: false, label: 'Search', detail: found.error, hint: found.hint, url: found.url });
      return { ok: false, steps };
    }
    steps.push({ ok: true, label: 'Search', detail: 'This account can search Elvis' });
    return { ok: true, steps };
  }

  function forget() {
    sessions.clear();
  }

  return { test, search, lookup, assetsById, listFiles, listOpticPlanFiles, fetchImage, download, findFile, findRelayFiles, removeFiles, upload, forget };
}

module.exports = { createElvisClient, resolveBase, parseAssetRef };
