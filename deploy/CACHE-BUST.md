# MawaeNet — cache-busting procedure (the recurring foot-gun)

**Read this before any deploy that touches a JS/CSS/HTML asset.** `mawae.net` sits
behind Cloudflare, which caches assets aggressively and **cannot be purged from
this box** (no Cloudflare API token / purge access). The ONLY lever is a
**versioned query string** (`?v=...`) that makes Cloudflare treat the URL as new.

If you ship a changed asset without bumping the bust, the edge serves the OLD file
for up to 4 hours (`max-age=14400`, `cf-cache-status: HIT`) and users see stale
code even though the origin is correct. This has bitten us more than once.

---

## The bust chain (three layers, keep them in sync)

A page load walks this chain. **A stale link anywhere in the chain breaks the
whole thing** — the newest file is useless if an upstream iframe still points at
an old `?v=`.

| # | Layer | File | What it loads | Bust lives in |
|---|-------|------|---------------|---------------|
| 1 | Homepage | `index.html` + `private/index.html` | `/assets/*` (incl. `tool.css`), `/sim/sim.html?v=XXX` | the `?v=` on homepage asset refs + the iframe `src` |
| 2 | Sim script tags | `sim/sim.html` (all 18: config, art, shaders, helpers, gl-env, world, genome, structures, farms, raid-intel, units, spider, render, ui, main, fallback, diag-watchdog, page-bridge); `sim/gallery.html` (shared prefix: config, art, shaders, helpers + `js/gallery.js`) | `js/*.js?v=XXX` | the `?v=` on every `<script src>` |
| 3 | Asset itself | `sim/js/*.js` (incl. `gallery.js`), `sim/gallery.html` | — | must be re-`scp`'d to the build dir |

All three busts should carry the **same** version token so the chain is auditable
at a glance. Current token convention: `?v=YYYYMMDD<letter>` (letter = intra-day
rev, e.g. `20261217d`).

---

## Procedure — bump the bust correctly

1. **Decide the new token.** Today's date + next unused letter. Grep the repo to
   find the highest existing letter for today so you don't collide:
   ```sh
   cd /workspace/general/mawae-site/app
   grep -rhoE "\?v=[0-9]{8}[a-z]?" index.html private/index.html sim/sim.html sim/gallery.html | sort -u
   # also confirm no asset in the chain is missing a bust entirely
   # (tool.css was un-busted until token 20261217h):
   grep -nE '(src|href)="[^"?]*\.(css|js)"' index.html private/index.html sim/sim.html sim/gallery.html
   ```
2. **Bump ALL layers to the new token in one pass** (never leave one behind):
   ```sh
   # old token e.g. 20261217c, new e.g. 20261217d
   OLD=20261217c; NEW=20261217d
   sed -i "s/?v=$OLD/?v=$NEW/g" index.html private/index.html sim/sim.html sim/gallery.html
   # sanity: every occurrence now reads NEW
   grep -rhoE "\?v=[0-9]{8}[a-z]?" index.html private/index.html sim/sim.html sim/gallery.html | sort -u
   ```
   `sim/sim.html` has ~18 `<script>` tags and `sim/gallery.html` 5 (config, art,
   shaders, helpers, gallery.js) — they must ALL move together. The homepage
   asset refs (incl. `tool.css`) live in `index.html` / `private/index.html` and
   are swept by the same sed — that is why those files are on the list.
3. **Commit** so rollback is a checkout, not a re-typed string.
4. **Deploy** (scp the changed files to the prox3 build dir, rebuild the image,
   recreate the container — see `DEPLOY.md` TL;DR). `scp -r sim index.html
   private prox3:/data/mawaenet-site-build/app/`.
5. **Verify the FULL chain through the CDN**, not just origin:
   ```sh
   # 1. homepage iframe points at the new token
   curl -s "https://mawae.net/" | grep -o 'sim.html?v=[0-9a-z]*' | head -1
   # 2. sim.html js tags point at the new token
   curl -s "https://mawae.net/sim/sim.html" | grep -o "?v=[0-9a-z]*" | sort -u
   # 3. the changed asset under the new token actually has the new content
   curl -s "https://mawae.net/sim/js/<file>.js?v=$NEW" | grep -c "<new-symbol>"
   # 4. cache status of the asset under the new token
   curl -s -o /dev/null -D - "https://mawae.net/sim/js/<file>.js?v=$NEW" | grep -i "cf-cache-status"
   ```
   A brand-new `?v=` returns `DYNAMIC`/fresh on first hit. If it shows `HIT` with
   old content, the edge already cached it under that token earlier — use the next
   letter.

---

## Diagnosis — "I deployed but see the old thing"

Check in this order; each is a distinct failure mode:

1. **Origin is stale?** The build uses the *copied* files on prox3, not git. If
   you edited locally but didn't `scp`, the build baked the old file.
   ```sh
   ssh prox3 'curl -s http://127.0.0.1:8501/sim/js/<file>.js | grep -c "<new-symbol>"'
   ```
   `0` = the file on the box is old → you forgot to `scp` it (or scp'd the wrong
   dir). **This is a separate bug from caching** — fix the sync, not the bust.
2. **Origin is fresh, CDN is stale?** `cf-cache-status: HIT` + old content =
   the edge cached the old file under the token you're using. Bump to a NEW
   token (next letter) and redeploy. You cannot purge.
3. **Partial sync?** Diff every live asset against local to find which files
   didn't make it:
   ```sh
   for f in $(ls sim/js/*.js); do
     n=$(basename $f)
     diff <(curl -s "https://mawae.net/sim/js/$n?v=$NEW") "$f" >/dev/null || echo "STALE: $n"
   done
   ```
   Any `STALE:` line = that file wasn't synced (or is cached under an old bust).

---

## Rules of thumb

- **Never** rely on "hard refresh" to fix a CDN staleness problem — the edge
  serves the same old bytes regardless of the browser cache. Only a new `?v=`
  works.
- **Always bump the whole chain** (homepage assets + `tool.css`, sim iframe, all `sim/sim.html` + `sim/gallery.html` script tags) to one token.
- **`rsync` is not installed** on this box — use `scp -r`. (A past deploy died on
  `rsync: command not found`.)
- The `Master-Nox/MawaeNet-Website` repo holds BOTH sites on one remote: branch
  `master` = the new site (default), branch `main` = the old legacy Streamlit
  site. Git is not part of deployment — deploy from files copied to the prox3
  build dir. Push procedure: `../.github-token-pointer`.
- `home.mawae.net` returning `401` is the TinyAuth gate working, not a failure.
