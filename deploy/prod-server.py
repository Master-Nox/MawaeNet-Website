#!/usr/bin/env python3
"""MawaeNet production static server — zero dependencies (stdlib only).

Adapted from app/server/serve-spa.py for container deployment. Differences
from the dev script (and why):
  * binds host:port from argv (default 0.0.0.0:8080) — serve-spa.py binds
    127.0.0.1, which Docker published ports cannot reach;
  * /api/hof is proxied to the HOF sidecar in the same container
    (127.0.0.1:8731), so the app calls same-origin. The image bakes
    window.MawaeHOF_URL = location.origin into index.html, so npc.js builds
    '<origin>/api/hof' instead of its 127.0.0.1 default;
  * History-API fallback excludes /private/ too (a missing private asset is
    a real 404, not the SPA shell);
  * MAWAE_PRIVATE=1 switches the document root semantics to the private
    dashboard: "/" and unknown paths serve /private/index.html. The entrypoint
    runs TWO instances of this script — public on :8080, private on :8081 —
    because Q21 requires the private dashboard at the ROOT of home.mawae.net
    while Pangolin targets are plain host:port (no path rewriting possible).
  * ROOT overridable via MAWAE_ROOT env for local verification
    (default /opt/app, the in-image path).
"""
import http.client
import http.server
import os
import sys

ROOT = os.environ.get("MAWAE_ROOT", "/opt/app")
PRIVATE = os.environ.get("MAWAE_PRIVATE") == "1"
HOME_DOC = "/private/index.html" if PRIVATE else "/index.html"
_addr = sys.argv[1] if len(sys.argv) > 1 else "0.0.0.0:8080"
HOST, _, PORT = _addr.rpartition(":")
PORT = int(PORT)
HOF_HOST, HOF_PORT = "127.0.0.1", int(os.environ.get("HOF_PORT", "8731"))

# Prefixes whose misses are real 404s — never SPA-fallback.
STATIC_PREFIXES = ("/assets/", "/sim/", "/private/")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def _resolves_to_file(self, path):
        fs = os.path.join(ROOT, path.lstrip("/"))
        if os.path.isdir(fs):
            fs = os.path.join(fs, "index.html")
        return os.path.isfile(fs)

    def send_head(self):
        path = self.path.split("?")[0].split("#")[0]
        if path == "/api/hof":
            return self._proxy()
        if PRIVATE and path == "/":
            self.path = HOME_DOC
        elif not self._resolves_to_file(path) and not path.startswith(STATIC_PREFIXES):
            self.path = HOME_DOC
        return super().send_head()

    def do_POST(self):
        if self.path.split("?")[0] == "/api/hof":
            self._proxy()
        else:
            self.send_error(404)

    def do_OPTIONS(self):
        if self.path.split("?")[0] == "/api/hof":
            self._proxy()
        else:
            self.send_error(404)

    def _proxy(self):
        """Forward /api/hof (GET/POST/OPTIONS) to the same-container sidecar."""
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else None
        conn = http.client.HTTPConnection(HOF_HOST, HOF_PORT, timeout=10)
        try:
            conn.request(
                self.command, self.path, body=body,
                headers={"Content-Type": self.headers.get("Content-Type", "text/plain")},
            )
            r = conn.getresponse()
            data = r.read()
            self.send_response(r.status)
            self.send_header("Content-Type", r.getheader("Content-Type", "application/json"))
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:
            self.send_error(502, "hof sidecar unavailable")
        finally:
            conn.close()

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    http.server.ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()