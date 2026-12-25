"""Stands in for github.com in update-test.yml: serves <dir>'s update files at a release's addresses, with
GitHub's redirect. Usage: update-test-server.py <dir> <cert.pem> <key.pem>"""

import http.server
import os
import ssl
import sys

root, cert, key = sys.argv[1:]


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args):
        super().__init__(*args, directory=root)

    def do_GET(self):
        if self.path.startswith("/Bharyang/hittab/releases/"):
            self.send_response(302)
            self.send_header("Location", "https://github.com/" + os.path.basename(self.path))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        super().do_GET()


server = http.server.ThreadingHTTPServer(("127.0.0.1", 443), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(cert, key)
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
