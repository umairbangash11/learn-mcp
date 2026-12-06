# Step 00: Readiness check notes

## Tool versions

Checked on 2026-12-05.

| Tool | Version |
| --- | --- |
| Node.js | v26.7.0 |
| npm | 11.19.0 |
| Git | 2.44.0.windows.1 |
| Wrangler (`npx wrangler`) | 4.171.0 |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | In progress | Forked and cloned. Commit, tag and push I will do myself in GitHub Desktop after this file. |
| 2. The terminal | Yes | All four versions print. Env variable test done: a new window shows nothing because the variable only lives in the window where it was set. |
| 3. Reading TypeScript | Yes | 2.5 fails the whole-number rule, so it returns `ok: false`; `await` waits for `fetch`'s answer; a 404 returns `ok: false` with "Stock service answered 404". |
| 4. HTTP, JSON and APIs | Yes, on second try | Found `200 OK`, `application/json` and `default_branch` `main`. I first said 400 for a missing repo; the correct answer is 404. |
| 5. SQL basics | Yes | Result is `Karachi Foods \| 500`. Lahore Traders is removed by `WHERE o.total > 100` before grouping. |
| 6. Keeping secrets safe | Yes | First step after leaking a key: revoke it and make a new one. Locally keys go in `.dev.vars`; in production with `wrangler secret put`. |
| 7. Working with Claude in a Claude project | Yes | Used the Code tab. Added deny rules for `git commit` and `git push` and ask rules for `wrangler deploy`, and tested that `git push` is blocked. |

## Reflection

What I learned: I learned how to fork the course repo to my own GitHub and clone it to my laptop.

What was hard: I was confused between 400 and 404. I got past it by learning that 404 means "not found" and 400 means "bad request".

What I'll learn next: I want to learn more about HTTP and how apps talk to each other.
