const GITHUB_API = "https://api.github.com";
const ALLOWED_PATH = /^\/repos\/[^/]+\/[^/]+\/(?:releases(?:\/.*)?|contents(?:\/.*)?)$/;
const REGISTRY_REPO = "Coobyk/registry";
const MAX_FIELD_LENGTH = 80;
const PACKAGE_NAME = /^[a-z0-9][a-z0-9-]*$/;
const ACTIVE_RUN_STATUSES = new Set(["queued", "in_progress", "waiting", "requested", "pending"]);

let statusCache = { at: 0, data: null };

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

function relevantLogLines(raw) {
  const lines = [];
  let seenRun = false;
  let started = false;
  for (const entry of raw.split(/\r?\n/)) {
    const match = entry.replace(/^\uFEFF/, "").match(/^\d{4}-\d{2}-\d{2}T\S+\s(.*)$/);
    const content = match ? match[1] : entry;
    if (!seenRun) {
      if (content.includes("blood run -- auto-release")) {
        seenRun = true;
      }
      continue;
    }
    if (!started) {
      if (content.includes("##[endgroup]")) {
        started = true;
      }
      continue;
    }
    if (content.startsWith("Post job cleanup.")) {
      break;
    }
    if (content.startsWith("##[")) {
      continue;
    }
    const cleaned = content.replace(/\x1b\[[0-9;]*m/g, "").trim();
    if (cleaned) {
      lines.push(cleaned);
    }
  }
  return lines;
}

async function workflowJobProgress(run, env) {
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    "User-Agent": "tool-registry",
  };
  let step = "";
  let lines = [];
  try {
    const jobsResponse = await fetch(
      `${GITHUB_API}/repos/${REGISTRY_REPO}/actions/runs/${run.id}/jobs?per_page=20`,
      { headers },
    );
    if (!jobsResponse.ok) {
      return { step, lines };
    }
    const jobs = (await jobsResponse.json()).jobs || [];
    const job = jobs.find((item) => item.status === "in_progress") || jobs[0];
    if (!job) {
      return { step, lines };
    }
    for (const item of job.steps || []) {
      if (item.status === "in_progress") {
        step = item.name;
      }
    }
    const logsResponse = await fetch(
      `${GITHUB_API}/repos/${REGISTRY_REPO}/actions/jobs/${job.id}/logs`,
      { headers, redirect: "manual" },
    );
    let raw = "";
    if (logsResponse.status >= 300 && logsResponse.status < 400) {
      const location = logsResponse.headers.get("location");
      if (location) {
        const logResponse = await fetch(location);
        if (logResponse.ok) {
          raw = await logResponse.text();
        }
      }
    } else if (logsResponse.ok) {
      raw = await logsResponse.text();
    }
    if (raw) {
      lines = relevantLogLines(raw);
    }
  } catch {
    // Progress details are best-effort.
  }
  return { step, lines };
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
    return Response.json({ ok: true, status: "idle", run_url: "", step: "", log: [] });
  }
  let status = "queued";
  if (run.status === "in_progress") {
    status = "in_progress";
  } else if (run.status === "completed") {
    status = run.conclusion === "success" ? "approved" : "blocked";
  }
  let step = "";
  let log = [];
  if (run.status === "in_progress" || run.status === "completed") {
    const progress = await workflowJobProgress(run, env);
    step = progress.step;
    log = progress.lines;
  }
  return Response.json({ ok: true, status, run_url: run.html_url || "", step, log });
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

async function loadStatus(env) {
  const now = Date.now();
  if (statusCache.data && now - statusCache.at < 2000) {
    return statusCache.data;
  }
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    "User-Agent": "tool-registry",
  };
  let runs = [];
  try {
    const runsResponse = await fetch(
      `${GITHUB_API}/repos/${REGISTRY_REPO}/actions/workflows/auto-release.yml/runs?per_page=25`,
      { headers },
    );
    if (runsResponse.ok) {
      const data = await runsResponse.json();
      for (const run of data.workflow_runs || []) {
        const packageMatch = (run.display_title || "").match(/\(([^)]+)\)/);
        const entry = {
          id: run.id,
          package: packageMatch ? packageMatch[1] : "",
          title: run.display_title || run.name || "",
          status: run.status || "",
          conclusion: run.conclusion || "",
          created_at: run.created_at || "",
          updated_at: run.updated_at || "",
          url: run.html_url || "",
          step: "",
          log: [],
        };
        if (ACTIVE_RUN_STATUSES.has(run.status)) {
          const progress = await workflowJobProgress(run, env);
          entry.step = progress.step;
          entry.log = progress.lines.slice(-30);
        }
        runs.push(entry);
      }
    }
  } catch {
    // Status is best-effort.
  }
  let packages = [];
  try {
    const registryResponse = await fetch(
      "https://raw.githubusercontent.com/Coobyk/registry/main/registry.json?ts=" + now,
    );
    if (registryResponse.ok) {
      const registry = await registryResponse.json();
      packages = (registry.packages || []).map((pkg) => ({
        name: pkg.name,
        version: pkg.version,
        repo: pkg.repo,
        description: pkg.description || "",
      }));
    }
  } catch {
    // Keep package list empty if the registry cannot be loaded.
  }
  const data = { generated_at: new Date().toISOString(), runs, packages };
  statusCache = { at: now, data };
  return data;
}

async function statusLog(url, env) {
  try {
    const id = cleanField(url.searchParams.get("id"));
    if (!/^[0-9]+$/.test(id)) {
      return jsonError(400, "invalid run id");
    }
    if (!env.GITHUB_TOKEN) {
      return jsonError(500, "status is not configured");
    }
    const progress = await workflowJobProgress({ id }, env);
    return Response.json(
      { ok: true, step: progress.step, log: progress.lines },
      { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } },
    );
  } catch (error) {
    return jsonError(500, "could not load log: " + (error?.message || "unknown error"));
  }
}

async function statusApi(env) {
  if (!env.GITHUB_TOKEN) {
    return jsonError(500, "status is not configured");
  }
  return Response.json(await loadStatus(env), {
    headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/status.json") {
      return statusApi(env);
    }
    if (url.pathname === "/status/log") {
      return statusLog(url, env);
    }
    if (url.pathname === "/status") {
      return env.ASSETS.fetch(new Request(new URL("/status.html", url), request));
    }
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
