# LiveLobbi: rules for every AI session (keep this file short)

Start here, in this order, and read nothing else until you need it:
1. `npm run ll -- status` in the Bridge folder (10 lines: what is set up, what is verified, what is running).
2. `QA/PROGRESS.md` in the site folder (what was done last, what is next). Update it before you stop.
3. `QA/reports/LATEST.md` (last test result).

Who is who: Milo is the founder, not a developer. Claude is the lead developer. ChatGPT reviews read-only through GitHub.

## Hard limits (enforced by `.claude/hooks/ll-guard.mjs`, git hooks, the staging-only Supabase token and GitHub; not by this file)
- Production is never touched: no production SQL, deploy, release, merge or push to `main`. Those are Milo's, by approving a pull request or running reviewed SQL himself.
- Work only on review branches (`qa/...`). Staging project only.
- Never print, log, commit or paste a credential, private link, token or raw diagnostic output. Credentials live in the Keychain; `ll` passes them to the process that needs them.
- Never touch `~/.livelobbi` (the real Bridge) or close the real Bridge or a streaming app.
- If the guard refuses something, do not look for another way. Stop and ask Milo.
- No GitHub CLI and no personal logins: `gh`, ssh keys and git's stored logins belong to Milo's administrator account. Each work folder pushes with its own deploy key. `ll pr` prints pull request links; Milo opens and merges them.
- The staging database is used only with full certificate and host name verification. If it is refused, report it; never work around it.
- Guards are changed only in `scripts/ll/guard.mjs` and `scripts/ll/githooks`, reviewed, then installed by Milo (`ll guard install`).

## Interrupt Milo only for
Credential authorization, physical hardware (phone, Stream Deck, OBS on a real LIVE), design decisions, business decisions (prices, plans, paid services), production approval. Everything else: do it, test it, document it.

## How to work
- One command each: `ll doctor` (what is wrong, `--fix` repairs), `ll up` / `ll down`, `ll update`, `ll check quick|local|hosted|full`, `ll status`.
- Before a commit: `ll check quick`. Before pushing a review branch: `ll check local` (and `hosted` if SQL, relay, access or voice code changed). Commit the report in `QA/reports`.
- Say what was **executed locally**, **executed on hosted staging**, or only **read**. Never call untested things verified. Record commit hashes.
- Every finding: reproduce, fix the cause, add a regression test, update `QA/QA_REPORT.md`, `CHANGELOG.md`, `TEST_MATRIX.md`, `KNOWN_ISSUES.md`.
- Keep scope narrow. No renames, no new user-facing features without Milo's approval. New features are dev-only for @miloxor first.

## Saving context
- Read reports and `ll status`, not logs. Full logs are in `~/.livelobbi-dev/logs`; open one only for a failing suite, and grep it.
- Do not reread the QA documents whole: grep for the QA id. Do not paste long outputs back.
- `ll` prints at most a screen. If you need more, ask it for the one suite: `ll check suite <name>`.

## Writing for Milo
Plain words, the outcome first. No em dashes, no emojis. Text must contrast with its background. AI prompts in copyable code blocks. Gmail drafts only. Only Milo's own sound effects. When adding something, add its undo or remove.
