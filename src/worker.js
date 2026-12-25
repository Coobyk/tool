const GITHUB_API = "https://api.github.com";
const CACHE_SECONDS = 300;
const RELEASE_PATH = /^\/repos\/[^/]+\/[^/]+\/releases(?:\/.*)?$/;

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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/github" || url.pathname.startsWith("/github/")) {
      return proxyGitHub(request, url, env, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
