# Agent Instructions (`ask-ask-something`)

## Cloud Shell & Low-Disk Worktree Setup (`CLOUD_SHELL=true` or `< 8 GB` free on `$HOME`)

1. **Initialize the submodule in new worktrees:**
   - `app/vendor/antigravity-workbench` is a git submodule; `git worktree add` leaves it empty. Inside `.worktrees/<name>`, run:
     ```bash
     git -c protocol.gcs.allow=always submodule update --init --recursive
     ```
     *(Works for both `origin` and `gcs` remotes; on `gcs`-configured machines you can also set `git config --global protocol.gcs.allow always` once.)*
2. **Always bind-mount before installing dependencies or building:**
   - Never run `npm install`, `npm ci`, `next build`, or `uv sync` in a new checkout or `.worktrees/<name>` before setting up `/tmp` bind mounts.
   - From the checkout or worktree root, run:
     ```bash
     ./app/setup_mounts.sh --mounts-only   # or ./app/setup_mounts.sh to also sync deps
     ```
   - This bind-mounts `$HOME/.cache`, `$HOME/.npm`, `app/agent-service/.venv`, `app/web/node_modules`, and `app/web/.next` onto `/tmp`.
   - If running `npm ci` manually after `--mounts-only`, run `npm ci --no-audit --no-fund && npm cache clean --force` inside `app/web/`.
   - *(On normal machines where `CLOUD_SHELL` is unset and `$HOME` has `>= 8 GB` free, `app/setup_mounts.sh` automatically skips `/tmp` bind mounts.)*
3. **Check true `$HOME` disk usage:**
   - Bind-mounted folders appear under the repo path in `ls`, so use `df -h "$HOME"` or `du -shx .worktrees` to measure actual `$HOME` disk usage.
4. **Clean up mounts and submodule before removing a worktree:**
   - Inside `.worktrees/<name>`, run `./app/setup_mounts.sh --unmount` (or `--prune`) **before** `git worktree remove`.
   - Verify `git status --porcelain -uall` is clean inside the worktree, then run `git submodule deinit --all` before removing the worktree.

## Verification

- **Frontend (`app/web/`):**
  - **In the root / main checkout:** Run `npx tsc --noEmit`, `npm run lint`, `node --experimental-strip-types --test src/lib/turnScrollerWindow.test.mjs`. **NEVER run `npm run build` or `next build` in the root/main tree** (even to "refresh" `.next`) — `./app/dev.sh` / `./app/prod.sh` uses the root `app/web/.next/` directory, and running `next build` there overwrites it and breaks the live server (e.g., `Cannot find module './vendor-chunks/...'`).
  - **In a worktree (`.worktrees/<name>`):** Running `npm run build` **is allowed** inside an isolated git worktree (ensure `./app/setup_mounts.sh` / `--mounts-only` has been run if on Cloud Shell / low disk), since its `.next/` is isolated from the root checkout.
- **Backend (`app/agent-service/`):** `.venv/bin/pytest -q` (or `uv run --no-sync pytest -q`)
