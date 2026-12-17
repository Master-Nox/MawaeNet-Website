# MawaeNet site — deployment artifacts

> **Routine deploys: see `DEPLOY.md`** — the repeatable scp+build+run path,
> the Cloudflare cache-bust trap, and why there is no git pull. `CUTOVER.md`
> below is the one-time Streamlit→new-site flip (historical).

Deployment prep for the MawaeNet website re-implementation on prox3.
App source: `/workspace/general/mawae-site/app/` (complete, approved).
Nothing here deploys anything — see `CUTOVER.md` for the owner-gated plan.

## Artifacts

| File | What it is |
|---|---|
| `Dockerfile` | Single-stage `python:3.12-slim` + Node.js image. Copies the app tree; bakes `window.MawaeHOF_URL = location.origin` into `index.html` so the HOF client calls same-origin instead of its `127.0.0.1` dev default. Healthcheck probes both server instances. |
| `prod-server.py` | Zero-dependency (stdlib) static server adapted from the app's `server/serve-spa.py`. Binds `host:port` from argv (the dev script binds 127.0.0.1 — unreachable via Docker published ports), History-API fallback, `/api/hof` proxy to the in-container sidecar, `MAWAE_PRIVATE=1` switches root semantics so `/` serves the private dashboard. |
| `entrypoint.sh` | Runs three processes: public server `:8080`, private server `:8081` (`MAWAE_PRIVATE=1`), HOF sidecar `127.0.0.1:8731`. If any dies, all die → Docker restart policy recovers cleanly. |
| `docker-compose.yml` | New stack `mawaenet-site`: one container, ports `8501:8080` (public) + `8502:8081` (private), volume `/config/mawaenet/persistent:/opt/app/persistent` (same host path as old stack 5 → HOF entries carry over, rollback instant), `restart: unless-stopped`, no secrets. |
| `CUTOVER.md` | Test-then-flip plan: preflight, build on prox3, test container on 8511/8512, flip (Portainer-only), verify, rollback. |

## Server choice (why Python, documented per task)

The app's own `serve-spa.py` already implements History-API fallback; only
two container-specific changes were needed (0.0.0.0 bind, `/api/hof` proxy),
so `prod-server.py` adapts it rather than re-implementing a Node static
server. Node stays in the image solely to run the app's zero-dependency
`server/hof-sidecar.js`. No pip/npm installs anywhere; app is build-free,
so there is no build stage.

**Two instances, not one:** Q21 requires the private dashboard at the ROOT
of `home.mawae.net`, but Pangolin targets are plain host:port with no path
rewriting — one server cannot serve `/` as two different apps on two ports.
So the entrypoint runs the same script twice: `:8080` public fallback,
`:8081` private fallback (`MAWAE_PRIVATE=1`). Compose maps 8501→8080,
8502→8081.

## HOF wiring

Sidecar binds `127.0.0.1:8731` (never published). The app's `npc.js` defaults
to `http://127.0.0.1:8731` — the VISITOR's localhost, wrong in production.
The Dockerfile injects `window.MawaeHOF_URL = location.origin`, so the client
calls `<origin>/api/hof`, which `prod-server.py` proxies to the sidecar.
Writes append one line to `/opt/app/persistent/NPC_Hall_of_Fame.txt`
(the mounted volume). Verified locally: GET/POST/OPTIONS proxy, 201 on append,
existing 2 entries preserved.

## Build / deploy (owner go-ahead required)

1. Copy build context to prox3: `app/` + `deploy/` together (exclude `.git`).
2. `sudo -n docker build -f deploy/Dockerfile -t mawaenet-site:latest .`
3. Test container on 8511/8512, verify, then flip per `CUTOVER.md`.
   Stack edits happen ONLY via the stack's own compose file + Portainer
   redeploy (skill `portainer-ops`).