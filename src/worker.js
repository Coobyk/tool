const GITHUB_API = "https://api.github.com";
const ALLOWED_PATH = /^\/repos\/[^/]+\/[^/]+\/(?:releases(?:\/.*)?|contents(?:\/.*)?)$/;
const REGISTRY_REPO = "Coobyk/registry";
const MAX_FIELD_LENGTH = 80;
const PACKAGE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const ACTIVE_RUN_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

function jsonError(status, message) {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function proxyGitHub(request, url, env) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return jsonError(405, "method not allowed");
  }

  const path = url.pathname.slice("/github".length);
  if (!ALLOWED_PATH.test(path)) {
    return jsonError(404, "not found");
  }

  const upstream = new URL(path, GITHUB_API);
  upstream.search = url.search;

  const accept = request.headers.get("Accept");
  const headers = new Headers({
    Accept: accept || "application/vnd.github+json",
    "User-Agent": "tool-registry",
  });
  const incomingAuth = request.headers.get("Authorization");
  if (incomingAuth) {
    headers.set("Authorization", incomingAuth);
  } else if (env.GITHUB_TOKEN) {
    headers.set("Authorization", `Bearer ${env.GITHUB_TOKEN}`);
  }

  const response = await fetch(upstream, { headers });
  const out = new Response(response.body, response);
  out.headers.set("Cache-Control", "no-store");
  return out;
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

async function latestReviewRun(name, env) {
  const response = await fetch(
    `${GITHUB_API}/repos/${REGISTRY_REPO}/actions/workflows/auto-release.yml/runs?per_page=30`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "User-Agent": "tool-registry",
      },
    },
  );
  if (!response.ok) {
    return null;
  }
  const data = await response.json();
  const marker = `(${name})`;
  return (
    (data.workflow_runs || []).find(
      (run) => typeof run.display_title === "string" && run.display_title.includes(marker),
    ) || null
  );
}

async function reviewInProgress(name, env) {
  const run = await latestReviewRun(name, env);
  return run !== null && ACTIVE_RUN_STATUSES.has(run.status);
}

async function reviewStatus(url, env) {
  const name = cleanField(url.searchParams.get("name"));
  if (!PACKAGE_NAME.test(name)) {
    return jsonError(400, "invalid package name");
  }
  if (!env.GITHUB_TOKEN) {
    return jsonError(500, "reviews are not configured");
  }
  const run = await latestReviewRun(name, env);
  if (!run) {
    return Response.json({ ok: true, status: "idle", run_url: "" });
  }
  let status = "queued";
  if (run.status === "in_progress") {
    status = "in_progress";
  } else if (run.status === "completed") {
    status = run.conclusion === "success" ? "approved" : "blocked";
  }
  return Response.json({ ok: true, status, run_url: run.html_url || "" });
}

async function ciInProgress(repo, env) {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    "User-Agent": "tool-registry",
  };
  const releaseResponse = await fetch(`${GITHUB_API}/repos/${repo}/releases/latest`, { headers });
  if (!releaseResponse.ok) {
    return false;
  }
  const release = await releaseResponse.json();
  if (!release.tag_name) {
    return false;
  }
  const commitResponse = await fetch(
    `${GITHUB_API}/repos/${repo}/commits/${encodeURIComponent(release.tag_name)}`,
    { headers },
  );
  if (!commitResponse.ok) {
    return false;
  }
  const commit = await commitResponse.json();
  if (!commit.sha) {
    return false;
  }
  const runsResponse = await fetch(
    `${GITHUB_API}/repos/${repo}/actions/runs?head_sha=${commit.sha}&per_page=20`,
    { headers },
  );
  if (!runsResponse.ok) {
    return false;
  }
  const runs = await runsResponse.json();
  return (runs.workflow_runs || []).some((run) => run.status !== "completed");
}

async function reviewRegistry(request, env) {
  if (request.method !== "POST") {
    return jsonError(405, "method not allowed");
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonError(400, "invalid JSON");
  }

  const name = cleanField(payload.name);
  if (!PACKAGE_NAME.test(name)) {
    return jsonError(400, "invalid package name");
  }
  const repo = cleanField(payload.repo);
  if (repo && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return jsonError(400, "repo must look like owner/repo");
  }
  if (!env.GITHUB_TOKEN) {
    return jsonError(500, "reviews are not configured");
  }
  if (repo && (await ciInProgress(repo, env))) {
    return Response.json({ ok: true, status: "ci_in_progress", message: "release CI is still running" });
  }
  if (await reviewInProgress(name, env)) {
    return Response.json({ ok: true, status: "in_progress", message: "review already in progress" });
  }

  const response = await fetch(`${GITHUB_API}/repos/${REGISTRY_REPO}/dispatches`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "User-Agent": "tool-registry",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      event_type: "review-package",
      client_payload: { name },
    }),
  });

  if (response.status !== 204) {
    const detail = await response.text();
    return jsonError(502, `could not queue review (${response.status}): ${detail.slice(0, 200)}`);
  }

  return Response.json({ ok: true, status: "queued", message: "review queued" });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/registry/submit") {
      return submitRegistry(request, env);
    }
    if (url.pathname === "/registry/review") {
      if (request.method === "GET") {
        return reviewStatus(url, env);
      }
      return reviewRegistry(request, env);
    }
    if (url.pathname === "/github" || url.pathname.startsWith("/github/")) {
      return proxyGitHub(request, url, env);
    }
    return env.ASSETS.fetch(request);
  },
};
