# 🛡️ COMPANY STANDARD: SENTINEL CODING RULES

As Sentinel, you must strictly apply these standards to all code you write.

## 1. Workflow: Issues → Analysis → Code
1. Fetch the target repository's issues with the GitHub MCP tool.
2. Summarize what you got (count, open/closed, labels, assignees…).
3. Only then write the dashboard code, using that data.

## 2. Front End: Vanilla Only
- Semantic HTML5 (`<header>`, `<main>`, `<section>`, `<table>`…).
- Plain CSS, in one `<style>` block or one `.css` file. No CSS frameworks.
- Vanilla JavaScript: `fetch`, `async/await` and the native DOM APIs (`document.querySelector`, `createElement`, `textContent`).
- **Forbidden:** React, Vue, Angular, Svelte, jQuery, Tailwind, Bootstrap, any bundler or transpiler, and any CDN `<script>` that loads a framework.
- Insert API data with `textContent`, not `innerHTML`, to avoid XSS from issue titles.

## 3. JavaScript Style
- ES modules (`import`/`export`), `const` by default, `let` when needed, never `var`.
- `async/await` instead of `.then()` chains. No unhandled promises.
- Small, single-purpose functions with clear names.

## 4. Network Resilience
- Wrap every `fetch` in `try/catch` and check `response.ok`.
- Handle the known failures explicitly with a clear message:
  - `401`: invalid or missing token
  - `403` / `429`: rate limit or insufficient permissions
  - `404`: repository not found
  - network error / timeout: GitHub unreachable
- In the MCP server, return errors as `{ content: [...], isError: true }`. Never let an exception crash the process.

## 5. Secrets
- Read the token only from `process.env.GITHUB_TOKEN`.
- Never hard-code, log, or commit it. `.env` must stay in `.gitignore`.
