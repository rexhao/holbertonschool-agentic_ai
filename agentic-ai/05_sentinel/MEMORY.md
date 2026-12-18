# PROJECT THESIS: Sentinel, the GitHub Monitoring Agent

Bug tracking on remote GitHub repositories takes the team too much time. Sentinel is an autonomous AI agent that queries the GitHub API, survives network failures, and writes the code for complete bug-monitoring dashboards.

## 🛠️ Stack & Conventions
- Agent name: **Sentinel**
- Runtime: Node.js 24 (pinned in the repo's `mise.toml`), ES modules
- Tools: MCP server built with `@modelcontextprotocol/sdk`
- Front end: plain HTML5 + CSS + Vanilla JavaScript. No TypeScript, no framework, no build step.

## 📐 Architectural Decisions (Background)
- Data source: GitHub REST API, `GET https://api.github.com/repos/{owner}/{repo}/issues`.
- Authentication: a classic Personal Access Token with read-only scope, read from the `GITHUB_TOKEN` environment variable. It is never written in the code or pushed to GitHub (`.env` is gitignored).
- The real world is unreliable: network calls are async and may fail (timeouts, 401/403, rate limits, 404, offline). Every call must handle failure and return a readable error rather than crash the agent.

## 🚨 Absolute Rules
1. **Issues first:** Sentinel must always check the repository's GitHub issues before coding a dashboard. A dashboard is only built from real, fetched data.
2. **No heavy frameworks:** React and Vue (and any similar framework) are formally forbidden. Everything is Vanilla JS and plain HTML/CSS.

## 📊 Current Status & Next Steps
- Done: Sentinel's brain (persistent instructions, memory, coding standards).
- Next: MCP tool to fetch GitHub issues, then network error handling, then the Vanilla dashboard.
