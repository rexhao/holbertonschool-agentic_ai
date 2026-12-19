import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Sentinel MCP server.
// stdout is reserved for the MCP protocol: diagnostics go to stderr only.
// The GitHub token is read from process.env.GITHUB_TOKEN and is never logged.

const GITHUB_API_URL = "https://api.github.com";
const ISSUE_LIMIT = 5;
// The issues endpoint also returns pull requests. Repos with many bot PRs can
// fill whole pages with PRs, so keep paging until 5 real issues are found.
// MAX_PAGES caps the number of requests per tool call.
const FETCH_PAGE_SIZE = 100;
const MAX_PAGES = 5;
const REQUEST_TIMEOUT_MS = 10_000;
const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

const FETCH_ISSUES_TOOL = {
  name: "fetch_github_issues",
  description:
    "Fetches the 5 most recent issues (open or closed, pull requests excluded) of a GitHub repository.",
  inputSchema: {
    type: "object",
    properties: {
      owner: { type: "string", description: "Repository owner (user or organization), e.g. 'nodejs'" },
      repo: { type: "string", description: "Repository name, e.g. 'node'" }
    },
    required: ["owner", "repo"]
  }
};

class GitHubError extends Error {}

function textResult(text) {
  return { content: [{ type: "text", text }] };
}

function validateName(value, field) {
  if (typeof value !== "string" || !NAME_PATTERN.test(value) || /^\.+$/.test(value)) {
    throw new GitHubError(`Invalid '${field}': expected a GitHub name (letters, digits, '.', '_' or '-').`);
  }
  return value;
}

function buildIssuesUrl(owner, repo, page) {
  const url = new URL(`${GITHUB_API_URL}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`);
  url.searchParams.set("state", "all");
  url.searchParams.set("sort", "created");
  url.searchParams.set("direction", "desc");
  url.searchParams.set("per_page", String(FETCH_PAGE_SIZE));
  url.searchParams.set("page", String(page));
  return url;
}

function buildHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "sentinel-mcp"
  };
  const token = process.env.GITHUB_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function describeHttpError(response, owner, repo) {
  const remaining = response.headers.get("x-ratelimit-remaining");
  switch (response.status) {
    case 401:
      return "401 Unauthorized: the GitHub token is invalid, expired or missing. Check GITHUB_TOKEN.";
    case 403:
      return remaining === "0"
        ? "403 Forbidden: GitHub API rate limit exceeded. Wait for the limit to reset or use a valid token."
        : "403 Forbidden: the token does not have permission to read this repository.";
    case 404:
      return `404 Not Found: repository '${owner}/${repo}' does not exist or is private.`;
    case 429:
      return "429 Too Many Requests: GitHub API rate limit exceeded. Try again later.";
    default:
      return `GitHub API error ${response.status} ${response.statusText}.`;
  }
}

async function requestGitHub(url) {
  try {
    return await fetch(url, {
      headers: buildHeaders(),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error.name === "TimeoutError") {
      throw new GitHubError(`Timeout: GitHub did not respond within ${REQUEST_TIMEOUT_MS / 1000}s.`);
    }
    throw new GitHubError(`Network error: GitHub is unreachable (${error.message}).`);
  }
}

function toIssueSummary(issue) {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    author: issue.user?.login ?? null,
    labels: issue.labels.map((label) => (typeof label === "string" ? label : label.name)),
    assignees: issue.assignees.map((assignee) => assignee.login),
    comments: issue.comments,
    created_at: issue.created_at,
    updated_at: issue.updated_at,
    url: issue.html_url
  };
}

async function fetchIssuesPage(owner, repo, page) {
  const response = await requestGitHub(buildIssuesUrl(owner, repo, page));
  if (!response.ok) {
    throw new GitHubError(describeHttpError(response, owner, repo));
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new GitHubError("GitHub returned a response that is not valid JSON.");
  }
  if (!Array.isArray(data)) {
    throw new GitHubError("GitHub returned an unexpected response format.");
  }

  return data;
}

async function fetchRecentIssues(owner, repo) {
  const issues = [];
  for (let page = 1; page <= MAX_PAGES && issues.length < ISSUE_LIMIT; page += 1) {
    const items = await fetchIssuesPage(owner, repo, page);
    issues.push(...items.filter((item) => !item.pull_request));
    if (items.length < FETCH_PAGE_SIZE) {
      break; // last page reached
    }
  }
  return issues.slice(0, ISSUE_LIMIT).map(toIssueSummary);
}

async function handleFetchIssues(args = {}) {
  try {
    const owner = validateName(args.owner, "owner");
    const repo = validateName(args.repo, "repo");
    const issues = await fetchRecentIssues(owner, repo);
    return textResult(JSON.stringify({ repository: `${owner}/${repo}`, count: issues.length, issues }, null, 2));
  } catch (error) {
    const message = error instanceof GitHubError ? error.message : `Unexpected error: ${error.message}`;
    return textResult(message);
  }
}

const server = new Server(
  { name: "sentinel-github", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [FETCH_ISSUES_TOOL] }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;
  if (name !== FETCH_ISSUES_TOOL.name) {
    return textResult(`Unknown tool: ${name}`);
  }
  return handleFetchIssues(args);
});

process.on("unhandledRejection", (reason) => {
  console.error("[sentinel] Unhandled rejection:", reason instanceof Error ? reason.message : reason);
});

async function main() {
  if (!process.env.GITHUB_TOKEN) {
    console.error("[sentinel] Warning: GITHUB_TOKEN is not set; requests are unauthenticated (60 req/h).");
  }
  await server.connect(new StdioServerTransport());
  console.error("[sentinel] MCP server running on stdio.");
}

try {
  await main();
} catch (error) {
  console.error("[sentinel] Failed to start:", error.message);
  process.exitCode = 1;
}
