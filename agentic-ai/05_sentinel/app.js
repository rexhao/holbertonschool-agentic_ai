// Sentinel dashboard: fetches the latest GitHub issues and renders them.
// Vanilla JS only. API data is always inserted with textContent (no innerHTML).
// No token here: front-end code is public, so the browser uses the public API.

const GITHUB_API_URL = "https://api.github.com";
const ISSUE_LIMIT = 5;
// The issues endpoint also returns pull requests. Repos with many bot PRs can
// fill whole pages with PRs, so keep paging until 5 real issues are found.
// MAX_PAGES caps the cost (unauthenticated limit: 60 requests per hour).
const FETCH_PAGE_SIZE = 100;
const MAX_PAGES = 5;
const REQUEST_TIMEOUT_MS = 10_000;
const NAME_PATTERN = /^[A-Za-z0-9._-]+$/;

const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

class GitHubError extends Error {}

// ---------- Network ----------

function buildIssuesUrl(owner, repo, page) {
  const url = new URL(`${GITHUB_API_URL}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`);
  url.searchParams.set("state", "all");
  url.searchParams.set("sort", "created");
  url.searchParams.set("direction", "desc");
  url.searchParams.set("per_page", String(FETCH_PAGE_SIZE));
  url.searchParams.set("page", String(page));
  return url;
}

function describeHttpError(response, owner, repo) {
  const remaining = response.headers.get("x-ratelimit-remaining");
  switch (response.status) {
    case 401:
      return "401 Unauthorized: invalid or missing token.";
    case 403:
      return remaining === "0"
        ? "403 Forbidden: GitHub API rate limit exceeded (60 requests per hour without a token). Try again later."
        : "403 Forbidden: insufficient permissions to read this repository.";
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
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (error) {
    if (error.name === "TimeoutError") {
      throw new GitHubError(`Timeout: GitHub did not respond within ${REQUEST_TIMEOUT_MS / 1000}s.`);
    }
    throw new GitHubError("Network error: GitHub is unreachable. Check your connection.");
  }
}

function toIssueSummary(issue) {
  return {
    number: issue.number,
    title: issue.title,
    state: issue.state,
    author: issue.user?.login ?? "unknown",
    labels: (issue.labels ?? []).map((label) => (typeof label === "string" ? label : label.name)),
    assignees: (issue.assignees ?? []).map((assignee) => assignee.login),
    comments: issue.comments ?? 0,
    createdAt: issue.created_at,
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

// ---------- Analysis ----------

function countBy(values) {
  const counts = new Map();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function summarize(issues) {
  return {
    total: issues.length,
    open: issues.filter((issue) => issue.state === "open").length,
    closed: issues.filter((issue) => issue.state === "closed").length,
    unassigned: issues.filter((issue) => issue.assignees.length === 0).length,
    unlabeled: issues.filter((issue) => issue.labels.length === 0).length,
    labels: countBy(issues.flatMap((issue) => issue.labels)),
    assignees: countBy(issues.flatMap((issue) => issue.assignees))
  };
}

// ---------- DOM helpers ----------

function createElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) {
    element.className = className;
  }
  if (text !== undefined) {
    element.textContent = text;
  }
  return element;
}

function setText(selector, text) {
  document.querySelector(selector).textContent = text;
}

function showStatus(message, kind) {
  const status = document.querySelector("#status");
  status.replaceChildren();
  status.className = `status status-${kind}`;
  if (kind === "error") {
    status.append(createElement("strong", null, "Could not load issues. "));
  }
  status.append(document.createTextNode(message));
  status.hidden = false;
}

function hideStatus() {
  document.querySelector("#status").hidden = true;
}

function createStateBadge(state) {
  const badge = createElement("span", `badge badge-${state}`);
  badge.append(createElement("span", `state-icon state-${state}`), document.createTextNode(state === "open" ? "Open" : "Closed"));
  return badge;
}

function createChipList(values, emptyText) {
  if (values.length === 0) {
    return createElement("span", "muted", emptyText);
  }
  const list = createElement("ul", "chip-list");
  for (const value of values) {
    list.append(createElement("li", "chip", value));
  }
  return list;
}

// ---------- Rendering ----------

function renderStats(summary) {
  setText("#stat-total", String(summary.total));
  setText("#stat-open", String(summary.open));
  setText("#stat-closed", String(summary.closed));
  setText("#stat-unassigned", String(summary.unassigned));
  setText("#stat-unlabeled", String(summary.unlabeled));
}

function renderStateBar(summary) {
  const bar = document.querySelector("#state-bar");
  const legend = document.querySelector("#state-legend");
  bar.replaceChildren();
  legend.replaceChildren();

  const parts = [
    { state: "open", label: "Open", count: summary.open },
    { state: "closed", label: "Closed", count: summary.closed }
  ];

  for (const part of parts) {
    if (part.count > 0) {
      const segment = createElement("span", `segment segment-${part.state}`);
      segment.style.flexGrow = String(part.count);
      segment.title = `${part.label}: ${part.count}`;
      bar.append(segment);
    }
    const item = createElement("li", "legend-item");
    item.append(
      createElement("span", `state-icon state-${part.state}`),
      document.createTextNode(`${part.label} ${part.count}`)
    );
    legend.append(item);
  }

  bar.setAttribute("aria-label", `${summary.open} open and ${summary.closed} closed out of ${summary.total} issues`);
}

function renderBreakdown(selector, entries, total, emptyText) {
  const list = document.querySelector(selector);
  list.replaceChildren();

  if (entries.length === 0) {
    list.append(createElement("li", "muted", emptyText));
    return;
  }

  for (const [name, count] of entries) {
    const item = createElement("li", "breakdown-item");
    const track = createElement("span", "meter-track");
    const fill = createElement("span", "meter-fill");
    fill.style.width = `${(count / total) * 100}%`;
    track.append(fill);
    item.append(createElement("span", "breakdown-name", name), track, createElement("span", "breakdown-count", String(count)));
    list.append(item);
  }
}

function createIssueRow(issue) {
  const row = document.createElement("tr");

  const numberCell = createElement("td", "issue-number", `#${issue.number}`);

  const titleCell = document.createElement("td");
  const link = createElement("a", "issue-title", issue.title);
  link.href = issue.url;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  titleCell.append(link);

  const stateCell = document.createElement("td");
  stateCell.append(createStateBadge(issue.state));

  const labelsCell = document.createElement("td");
  labelsCell.append(createChipList(issue.labels, "None"));

  const assigneesCell = document.createElement("td");
  assigneesCell.append(createChipList(issue.assignees, "Unassigned"));

  const authorCell = createElement("td", null, issue.author);
  const commentsCell = createElement("td", "numeric", String(issue.comments));

  const createdCell = document.createElement("td");
  const time = createElement("time", null, dateFormatter.format(new Date(issue.createdAt)));
  time.dateTime = issue.createdAt;
  createdCell.append(time);

  row.append(numberCell, titleCell, stateCell, labelsCell, assigneesCell, authorCell, commentsCell, createdCell);
  return row;
}

function renderIssues(issues) {
  const body = document.querySelector("#issues-body");
  body.replaceChildren();

  if (issues.length === 0) {
    const row = document.createElement("tr");
    const cell = createElement("td", "muted", "This repository has no issues.");
    cell.colSpan = 8;
    row.append(cell);
    body.append(row);
    return;
  }

  for (const issue of issues) {
    body.append(createIssueRow(issue));
  }
}

function renderDashboard(issues) {
  const summary = summarize(issues);
  renderStats(summary);
  renderStateBar(summary);
  renderBreakdown("#labels-list", summary.labels, summary.total, "No labels on these issues.");
  renderBreakdown("#assignees-list", summary.assignees, summary.total, "No assignees on these issues.");
  renderIssues(issues);
}

function renderRepoHeader(owner, repo) {
  const link = document.querySelector("#repo-link");
  link.textContent = `${owner}/${repo}`;
  link.href = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

// ---------- Controller ----------

function readRepoInputs() {
  const owner = document.querySelector("#owner-input").value.trim();
  const repo = document.querySelector("#repo-input").value.trim();
  if (!NAME_PATTERN.test(owner) || !NAME_PATTERN.test(repo)) {
    throw new GitHubError("Owner and repository may only contain letters, digits, '.', '_' or '-'.");
  }
  return { owner, repo };
}

function setLoading(isLoading) {
  const button = document.querySelector("#refresh-button");
  button.disabled = isLoading;
  button.textContent = isLoading ? "Loading…" : "Refresh";
  document.querySelector("main").setAttribute("aria-busy", String(isLoading));
}

async function loadDashboard() {
  setLoading(true);
  showStatus("Fetching issues from GitHub…", "info");
  try {
    const { owner, repo } = readRepoInputs();
    const issues = await fetchRecentIssues(owner, repo);
    renderRepoHeader(owner, repo);
    renderDashboard(issues);
    setText("#last-updated", `Updated ${dateFormatter.format(new Date())}`);
    hideStatus();
  } catch (error) {
    const message = error instanceof GitHubError ? error.message : `Unexpected error: ${error.message}`;
    showStatus(message, "error");
  } finally {
    setLoading(false);
  }
}

function init() {
  document.querySelector("#repo-form").addEventListener("submit", (event) => {
    event.preventDefault();
    loadDashboard();
  });
  loadDashboard();
}

init();
