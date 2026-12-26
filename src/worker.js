const GITHUB_API = "https://api.github.com";
const CACHE_SECONDS = 300;
const RELEASE_PATH = /^\/repos\/[^/]+\/[^/]+\/releases(?:\/.*)?$/;
const REGISTRY_REPO = "Coobyk/registry";
const MAX_FIELD_LENGTH = 80;

function jsonError(status, message) {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function proxyGitHub(request, url, env, ctx) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonError(405, "method not allowed");
  }

  const path = url.pathname.slice("/github".length);
  if (!RELEASE_PATH.test(path)) {
    return jsonError(404, "not found");
  }

  const upstream = new URL(path, GITHUB_API);
  upstream.search = url.search;

  const cacheKey = new Request(upstream.toString(), { method: "GET" });
  const cache = caches.default;
  const incomingAuth = request.headers.get("Authorization");
  const useCache = !incomingAuth;
  if (useCache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return cached;
    }
  }

  const headers = new Headers({
    Accept: "application/vnd.github+json",
    "User-Agent": "tool-registry",
  });
  if (incomingAuth) {
    headers.set("Authorization", incomingAuth);
  } else if (env.GITHUB_TOKEN) {
    headers.set("Authorization", `Bearer ${env.GITHUB_TOKEN}`);
  }

  const response = await fetch(upstream, { headers });
  if (!response.ok) {
    return response;
  }

  const cachedResponse = new Response(response.body, response);
  cachedResponse.headers.set("Cache-Control", `public, max-age=${CACHE_SECONDS}`);
  if (useCache) {
    ctx.waitUntil(cache.put(cacheKey, cachedResponse.clone()));
  }
  return cachedResponse;
}

function cleanField(value) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().slice(0, MAX_FIELD_LENGTH);
}

async function submitRegistry(request, env) {
  if (request.method !== "POST") {
    return jsonError(405, "method not allowed");
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonError(400, "invalid JSON");
  }

  const repo = cleanField(payload.repo);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return jsonError(400, "repo must look like owner/repo");
  }
  if (!env.GITHUB_TOKEN) {
    return jsonError(500, "submissions are not configured");
  }

  const kind = payload.kind === "desktop" ? "desktop" : payload.kind === "cli" ? "cli" : "";
  const body = {
    event_type: "registry-submit",
    client_payload: {
      repo,
      name: cleanField(payload.name),
      submitter: cleanField(payload.submitter),
      kind,
    },
  };

  const response = await fetch(`${GITHUB_API}/repos/${REGISTRY_REPO}/dispatches`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "tool-registry",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (response.status !== 204) {
    const detail = await response.text();
    return jsonError(502, `could not queue submission (${response.status}): ${detail.slice(0, 200)}`);
  }

  return Response.json({ ok: true, message: "submission queued" });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/registry/submit") {
      return submitRegistry(request, env);
    }
    if (url.pathname === "/github" || url.pathname.startsWith("/github/")) {
      return proxyGitHub(request, url, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
