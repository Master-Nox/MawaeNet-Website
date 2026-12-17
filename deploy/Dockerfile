# MawaeNet site image — zero-dependency static server + HOF sidecar, one
# container serving BOTH the public app (mawae.net) and the private
# dashboard (home.mawae.net, /private/).
#
# SERVER CHOICE (documented per task): python:3.12-slim running
# deploy/prod-server.py (Python stdlib only) — an adaptation of the app's
# own server/serve-spa.py. Why not the dev script as-is: it binds
# 127.0.0.1 (unreachable via Docker published ports) and takes ROOT PORT as
# separate argv. Why not node:slim: serve-spa semantics (History-API
# fallback + /api/hof proxy) already exist in Python; re-implementing in
# Node would be extra code. Node IS still in the image, but only to run the
# app's zero-dependency server/hof-sidecar.js (stdlib http/fs/path).
# No pip/npm installs anywhere. Single-stage: the app is build-free static
# files, so build stage == runtime stage.
#
# Ports: 8080 = public app, 8081 = private dashboard (MAWAE_PRIVATE=1 instance;
# "/" serves /private/index.html per Q21). Compose maps host 8501→8080 and
# 8502→8081 — Pangolin targets 10.0.10.3:8501/8502 directly, no path rewriting.
# HOF sidecar stays on 127.0.0.1:8731 inside the container — never published.

FROM python:3.12-slim

# Node.js runtime for the HOF sidecar (Debian bookworm nodejs is fine — the
# sidecar uses only node:stdlib http/fs/path).
RUN apt-get update \
 && apt-get install -y --no-install-recommends nodejs \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt

# App tree (static site + server scripts).
COPY app/ /opt/app/

# Production server + entrypoint (two processes: static server + sidecar).
COPY deploy/prod-server.py /opt/prod-server.py
COPY deploy/entrypoint.sh  /opt/entrypoint.sh
RUN chmod +x /opt/entrypoint.sh

# Wire the HOF client to same-origin: npc.js defaults to
# http://127.0.0.1:8731 (the VISITOR's localhost — wrong in production).
# Inject window.MawaeHOF_URL = location.origin so it calls
# '<origin>/api/hof', which prod-server.py proxies to the sidecar.
RUN sed -i 's#</head>#<script>window.MawaeHOF_URL = location.origin;</script></head>#' \
      /opt/app/index.html \
 && grep -q 'MawaeHOF_URL' /opt/app/index.html

# Persistent Hall of Fame: /opt/app/persistent is the mounted volume
# (sidecar resolves ../persistent relative to /opt/app/server/).
VOLUME /opt/app/persistent

EXPOSE 8080 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import urllib.request,sys; ok=lambda p: urllib.request.urlopen(p,timeout=4).status==200; sys.exit(0 if (ok('http://127.0.0.1:8080/') and ok('http://127.0.0.1:8081/')) else 1)"

ENTRYPOINT ["/opt/entrypoint.sh"]
# No CMD: the entrypoint hardcodes the two server ports (8080 public,
# 8081 private) and the sidecar port (HOF_PORT env, default 8731).