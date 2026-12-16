#!/usr/bin/env python3
"""Static server with History-API fallback for MawaeNet SPA dev/verification."""
import http.server, os, sys

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8080

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def send_head(self):
        path = self.path.split("?")[0].split("#")[0]
        fs = os.path.join(ROOT, path.lstrip("/"))
        if os.path.isdir(fs):
            fs = os.path.join(fs, "index.html")
        if not os.path.isfile(fs) and not path.startswith(("/assets/", "/sim/")):
            self.path = "/index.html"
        return super().send_head()

    def log_message(self, *a):
        pass

if __name__ == "__main__":
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()