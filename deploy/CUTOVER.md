# MawaeNet cutover plan — test-then-flip (prox3)

Owner rule: prox3 stacks are edited ONLY via the stack's own compose file +
Portainer redeploy (skill `portainer-ops`). This plan prepares and executes
within that rule; nothing here runs until the owner gives the go-ahead.

## Current state (inspected 2026-12-16, read-only)

| Fact | Value |
|---|---|
| Stack | Portainer stack 5, `name: mawaenet`, compose at `/var/lib/docker/volumes/portainer_data/_data/compose/5/docker-compose.yml` |
| Containers | `mawaenet` (`mawaenet:latest`, sha256:6f2014dd…) up 3 weeks healthy, `0.0.0.0:8501→8501`; `private-mawaenet` (`mawaenet-private:latest`, sha256:8c5938c6…) up 3 weeks healthy, `0.0.0.0:8502→8501` |
| Network | `mawaenet_default` (bridge), restart `unless-stopped` |
| Volumes | `/config/mawaenet/persistent:/app/persistent` on `mawaenet` only (HOF file lives there; 2 live entries verified) |
| Edge | Pangolin EE 1.27.1 → middleware-manager (`:3456`) → Traefik HTTP provider. Routers: `11-MawaeNet-router` `Host(mawae.net)` → `http://10.0.10.3:8501` (middlewares crowdsec, badger); `12-Private-MawaeNet-router` `Host(home.mawae.net)` → `http://10.0.10.3:8502` (middlewares crowdsec, **tinyauth**, badger). Targets are plain host:port — **no Pangolin resource/port mapping to repoint.** |
| Test ports | 8511/8512 confirmed free |

Key consequence: because Pangolin targets `10.0.10.3:8501/8502` directly and
the new container serves BOTH apps on one port pair, **the flip is: stop old
stack → start new stack. No Pangolin edit, no DNS change, TinyAuth gate on
home.mawae.net is untouched** (it is a Traefik middleware, not app-level).

## Steps

### 0. Preflight (owner go-ahead)
- Re-check `ss -ltn` that 8511/8512 are still free.
- Confirm no other work is on mawae.net/home.mawae.net during the flip window.
- Snapshot for rollback:
  `sudo -n docker tag mawaenet:latest docker.nox/rollback:mawaenet` and
  `sudo -n docker tag mawaenet-private:latest docker.nox/rollback:mawaenet-private`.

### 1. Build on prox3
- Build context must contain `app/` + `deploy/` together. Copy the repo
  subset (app/ and deploy/ only — exclude `.git`). `rsync` is NOT installed on
  prox3 — use `scp -r` with tar to exclude `.git`:
  `tar -C /workspace/general/mawae-site -cf - app deploy --exclude=.git | ssh prox3 "mkdir -p /data/mawaenet-site-build && tar -xf - -C /data/mawaenet-site-build"`
- `cd /data/mawaenet-site-build && sudo -n docker build -f deploy/Dockerfile -t mawaenet-site:latest .`
  (run detached via ssh-background-launch; log to `/data/mawaenet-site-build/build.log`).
- Smoke the image before any port work:
  `sudo -n docker run --rm -p 127.0.0.1:8511:8080 mawaenet-site:latest` then
  `curl -s http://127.0.0.1:8511/ | head -c 200` and
  `curl -s http://127.0.0.1:8511/api/hof`.

### 2. Test container on temp ports (no production impact)
```
sudo -n docker run -d --name mawaenet-site-test \
  -p 127.0.0.1:8511:8080 -p 127.0.0.1:8512:8081 \
  -v /config/mawaenet/persistent:/opt/app/persistent \
  mawaenet-site:latest
```
8511→8080 (public), 8512→8081 (private; `/` = private dashboard). Verify from prox3:
```
for u in / /cipher /npc-generator /level-distribution /private/ /api/hof \
         /assets/css/main.css /sim/sim.html /favicon.svg; do
  curl -s -o /dev/null -w "$u %{http_code}\n" "http://127.0.0.1:8511$u"
done
curl -s -o /dev/null -w "private-root %{http_code}\n" http://127.0.0.1:8512/   # private dashboard HTML
curl -s http://127.0.0.1:8512/api/hof
curl -s -o /dev/null -w "private-404 %{http_code}\n" http://127.0.0.1:8512/nope.css
```
Expect: all 200 on 8511; 8512 `/` = "Private MawaeNet" HTML; `/api/hof` JSON with
the 2 live entries; unknown path on 8512 falls back to the PRIVATE shell (200,
title "Private MawaeNet") — never the public shell.
**HOF note:** the test container shares the live HOF file. Do NOT click
"Add to Hall of Fame" during testing, or delete any test entry you create
afterward. (Verified locally: writes append one line; cleanup = truncate the
test line only.)

### 3. HOF migration
**No copy needed.** The new stack mounts the same host path
`/config/mawaenet/persistent` → `/opt/app/persistent` as old stack 5. The 2
live entries carry over automatically. Verify after flip:
`curl -s http://127.0.0.1:8501/api/hof` shows both original entries.

### 4. Flip (short window, ~seconds)
1. Remove test container: `sudo -n docker rm -f mawaenet-site-test`.
2. Old stack down **via Portainer** (stack 5 → Stop, or docker stop the two
   containers if Portainer is unavailable — both are reversible):
   `sudo -n docker stop mawaenet private-mawaenet` (they stay present for rollback).
3. New stack up **via Portainer only**: create stack `mawaenet-site` from
   `deploy/docker-compose.yml` content and redeploy (skill `portainer-ops`).
   Never `docker compose up` on an ad-hoc file — that creates Limited orphans.
4. Verify:
```
curl -s -o /dev/null -w "%{http_code}\n" https://mawae.net/
curl -s -o /dev/null -w "%{http_code}\n" https://home.mawae.net/   # expect 302 → TinyAuth login
curl -s https://mawae.net/api/hof                                   # 2 entries
curl -s -o /dev/null -w "%{http_code}\n" https://mawae.net/cipher   # 200 (SPA fallback)
```
5. Post to #docker-updates (old→new ids).

### 5. Rollback (if anything fails)
1. `sudo -n docker stop mawaenet-site` (Portainer stop if created there).
2. `sudo -n docker start mawaenet private-mawaenet` — old containers were
   never removed, so this is instant; Pangolin targets 8501/8502 still point
   at them, traffic resumes with zero edge changes.
3. Investigate; re-attempt cutover only after root cause is fixed.

### Cleanup after stable
- Old images `mawaenet:latest` / `mawaenet-private:latest` + rollback tags
  may be removed once the new stack has run clean for a week (owner call).
- Stack 5 can then be deleted in Portainer.