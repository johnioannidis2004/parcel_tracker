"""Local server for Parcel Globe: static files plus /api/track.

  python dev/serve.py          talks to the real 17TRACK API
  python dev/serve.py --fake   talks to dev/fake17.py instead (key: local-test-key-0001)

Sends the same headers as vercel.json, so a blocked resource shows up here too.
"""

import json
import pathlib
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path[:0] = [str(ROOT / "api"), str(ROOT / "dev")]

import track  # noqa: E402

PORT = 4173
HEADERS = json.loads((ROOT / "vercel.json").read_text(encoding="utf-8"))["headers"][0]["headers"]


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_POST(self):
        if self.path == "/api/track":
            track.handler.do_POST(self)
        else:
            self.send_error(404)

    def end_headers(self):
        for header in HEADERS:
            self.send_header(header["key"], header["value"])
        if self.command == "GET":
            self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    if "--fake" in sys.argv:
        import fake17
        track.UPSTREAM = f"http://127.0.0.1:{fake17.start().server_address[1]}/track/v2.4"
    print(f"Parcel Globe on http://localhost:{PORT}", flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
