import http.server, functools, sys, os
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
d = os.path.join(os.path.dirname(os.path.abspath(__file__)), sys.argv[2])
class S(http.server.ThreadingHTTPServer):
    request_queue_size = 128   # a page opens ~15 modules at once; the default backlog of 5 resets connections on a busy machine
    daemon_threads = True
S(('', int(sys.argv[1])), functools.partial(H, directory=d)).serve_forever()
