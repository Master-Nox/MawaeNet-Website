# MawaeNet site — how to deploy (repeatable procedure)

This is the **routine** deploy path for ongoing changes. It is distinct from
`CUTOVER.md`, which was the one-time Streamlit→new-site flip. Read this before
touching production; it encodes the traps that bit us once already.

## TL;DR — the one command that matters

```sh
cd /workspace/general/mawae-site/app
scp -r sim private prox3:/data/mawaenet-site-build/app/ \
  && scp index.html prox3:/data/mawaenet-site-build/app/index.html \
  && ssh prox3 "sudo -n docker build -f /data/mawaenet-site-build/deploy/Dockerfile \
      -t mawaenet-site:latest /data/mawaenet-site-build 2>&1 | tail -1 \
    && sudo -n docker rm -f mawaenet-site >/dev/null 2>&1; \
       sudo -n docker run -d --name mawaenet-site --restart unless-stopped \
         -p 8501:8080 -p 8502:8081 \
         -v /config/mawaenet/persistent:/opt/app/persistent \
         mawaenet-site:latest >/dev/null \
    && sleep 4 && curl -s -o /dev/null -w 'HTTP %{http_code}\n' http://127.0.0.1:8501/"
```

That rebuilds the image from the **copied files** and recreates the container.
No GitHub, no git pull on prox3 — see "Source of truth" below.

## Source of truth (why there is no git pull)

- The running site is built by `deploy/Dockerfile`, which does `COPY app/ /opt/app/`.
  **No `git clone`, no `git pull`** — it copies whatever files are in the build
  context on prox3.
- Build context lives at `/data/mawaenet-site-build/` on prox3. You must `scp`
  the changed files there before building, or the build uses stale code.
- The `Master-Nox/MawaeNet-Website` GitHub repo holds BOTH sites on one remote:
  branch `master` = the NEW site (default), branch `main` = the old legacy
  Streamlit site. GitHub is NOT the deploy source — deploy from the files copied
  to the prox3 build dir. Push procedure: `../.github-token-pointer`. (The local
  `app/.git` repo is for history/rollback only.)

## Step-by-step

1. **Commit locally first** (so rollback is a `git checkout`, not a re-typing):
   ```sh
   cd /workspace/general/mawae-site/app
   git add -A && git commit -m "..."
   ```
2. **Sync changed files to prox3 build dir.** At minimum `sim/` (the sim is the
   most-edited surface). Also `index.html` / `private/index.html` if you touched
   them, and `assets/` / `private/` if those changed. `scp -r` the dir, or
   `scp` individual files. Do NOT use `rsync` — it is not installed on this box
   (this exact failure cost a deploy once).
3. **Rebuild + recreate** the container on prox3 (the command above). Build logs
   go to the ssh stream; `tail -1` keeps it short.
4. **Verify the origin, not just the CDN** (see trap below):
   ```sh
   ssh prox3 'curl -s http://127.0.0.1:8501/sim/js/<file>.js | grep -c <new-symbol>'
   ```
   The origin (127.0.0.1:8501) serves the NEW code immediately. Confirm your
   change is present there before blaming the deploy.
5. **Bump the cache-bust version** if you changed any asset the browser/CDN may
   hold (see trap below), then redeploy. **This is mandatory, not optional** —
   the full procedure is in [`CACHE-BUST.md`](./CACHE-BUST.md). Quick version:
   ```sh
   # 1. pick the next token (today's date + next unused letter)
   grep -rhoE "\?v=[0-9]{8}[a-z]?" index.html private/index.html sim/sim.html sim/gallery.html | sort -u
   # 2. bump ALL layers to the new token in one pass (homepage assets incl.
   #    tool.css ride in index.html/private/index.html — same sed sweep)
   OLD=<current>; NEW=<next>
   sed -i "s/?v=$OLD/?v=$NEW/g" index.html private/index.html sim/sim.html sim/gallery.html
   # 3. verify every occurrence moved together
   grep -rhoE "\?v=[0-9]{8}[a-z]?" index.html private/index.html sim/sim.html sim/gallery.html | sort -u
   ```
   All three layers (homepage iframe → `sim.html` script tags → the asset itself)
   must carry the **same** token. A stale link anywhere breaks the chain.

## Traps that have already bitten us

### Cloudflare holds stale assets — the #1 recurring foot-gun
- `mawae.net` sits behind Cloudflare. **JS/CSS assets are served with
  `cache-control: max-age=14400` and get `cf-cache-status: HIT`** — the edge can
  serve an OLD file for up to 4 hours after a correct deploy. HTML is `DYNAMIC`
  (always fresh).
- There is **no Cloudflare API token / purge access** on this box. You cannot
  purge the CDN. The only lever is **cache-busting versioned URLs**.
- The sim chain (iframe `src` in `index.html`/`private/index.html` + all
  `<script src>` tags in `sim/sim.html` and `sim/gallery.html`, incl.
  `js/gallery.js`) carries `?v=` busts — keep them bumped together. A sim change
  shipped under an unchanged token appears stale on the CDN even though the
  origin is correct.
  - **Fix pattern:** bump every `?v=` in `index.html`, `private/index.html`,
    `sim/sim.html` and `sim/gallery.html` to one new token (homepage assets such
    as `tool.css` are swept by the same pass). A new query string makes
    Cloudflare treat the URL as new (`DYNAMIC`) and bypass the stale HIT.
  - After bumping, re-run the deploy so the new HTML ships.
- **Verify through the CDN, not just origin:**
  ```sh
  curl -s -o /dev/null -D - -A "Mozilla/5.0" https://mawae.net/sim/js/units.js \
    | grep -i "cf-cache-status\|age:"
  ```
  `HIT` + old `age` = stale edge copy. `DYNAMIC` = fresh.

### `rsync` is not installed
Use `scp -r` / `scp` with explicit destinations. (`rsync: command not found`.)

### The live container is a bare `docker run`, not a Portainer stack
- The running `mawaenet-site` container was created by the `docker run` in the
  command above (`--restart unless-stopped`), **not** by Portainer stack 5.
  Stack 5 (`mawaenet`) still holds the OLD Streamlit compose.
- This means a container recreate via `docker rm -f` + `docker run` is the
  deploy. If you instead touch Portainer stack 5, you will deploy the wrong
  (Streamlit) image. Keep using the `docker run` path unless deliberately
  migrating to a stack.
- Owner rule still applies for any **Portainer** stack edit: only via the
  stack's own compose file + Portainer redeploy (skill `portainer-ops`). The
  bare `docker run` path above is not a Portainer stack op.

### Verify after deploy
```sh
# origin has the change:
ssh prox3 'curl -s http://127.0.0.1:8501/ | grep -o "sim.html?v=[0-9a-z]*"'
# both ports up:
ssh prox3 'curl -s -o /dev/null -w "%{http_code} " http://127.0.0.1:8501/; \
           curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8502/'
# home.mawae.net returns 401 (TinyAuth gate) — that is CORRECT, not a failure.
```

## Rollback
```sh
cd /workspace/general/mawae-site/app
git checkout <prior-commit> -- .        # or git reset --hard <prior>
# then re-run the deploy command above
```
Because the image is built from copied files, rolling back the files and
rebuilding is sufficient; there is no separate image tag to manage.

## What is NOT here
- No GitHub push/pull is part of deployment. Repo updates are a separate,
  bookkeeping step, not a deploy gate. Push procedure: see
  `/workspace/general/mawae-site/.github-token-pointer` (remote `origin` =
  `Master-Nox/MawaeNet-Website`, branch `master` = the new site; `main` is the
  legacy Streamlit site and stays untouched).
- No automated CI. Deploys are manual `scp` + `docker build` + `docker run`.