"""Run everything on this computer, with a pretend AWS: .venv/bin/python dev.py"""
import base64
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent
sys.path[:0] = [str(ROOT / "backend"), str(ROOT / "tests")]
import local_aws

app = local_aws.start(admin_key="local")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a):
        super().__init__(*a, directory=str(ROOT / "web"))

    def api(self):
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        out = app.api({"requestContext": {"http": {"method": self.command}}, "rawPath": self.path, "isBase64Encoded": True,
                       "headers": {k.lower(): v for k, v in self.headers.items()}, "body": base64.b64encode(body).decode()}, None)
        self.send_response(out["statusCode"])
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(out["body"].encode())

    do_POST = do_PUT = do_DELETE = api

    def do_GET(self):
        self.api() if self.path.startswith(("/sites/", "/cameras/")) else super().do_GET()


print("Open http://localhost:8000  (admin key: local)", flush=True)
ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
