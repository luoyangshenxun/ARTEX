"""Expose the overseas-only residential proxy at a LOCAL port by tunnelling to it
through clash (127.0.0.1:7897).

local 127.0.0.1:7000  ==(CONNECT 204.1.67.149:6949 via clash)==>  residential proxy ingress

After this runs, 127.0.0.1:7000 behaves exactly like the residential proxy, so
mitmproxy/curl can use  http://<user>:<pass>@127.0.0.1:7000  as a normal upstream.
"""
import socket
import threading

LISTEN = ("127.0.0.1", 7000)
CLASH = ("127.0.0.1", 7897)
RESI = ("204.1.67.149", 6949)


def pipe(a, b):
    try:
        while True:
            data = a.recv(65536)
            if not data:
                break
            b.sendall(data)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass


def handle(client):
    try:
        up = socket.create_connection(CLASH, timeout=30)
        up.sendall(
            ("CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n\r\n" % (RESI[0], RESI[1], RESI[0], RESI[1])).encode()
        )
        # read until end of CONNECT response headers
        buf = b""
        up.settimeout(30)
        while b"\r\n\r\n" not in buf:
            chunk = up.recv(4096)
            if not chunk:
                break
            buf += chunk
        if b" 200" not in buf.split(b"\r\n", 1)[0]:
            client.close()
            up.close()
            return
        up.settimeout(None)
        # If clash sent extra bytes after headers, forward them
        extra = buf.split(b"\r\n\r\n", 1)[1]
        if extra:
            client.sendall(extra)
        threading.Thread(target=pipe, args=(client, up), daemon=True).start()
        pipe(up, client)
    except OSError:
        try:
            client.close()
        except OSError:
            pass


def main():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(LISTEN)
    srv.listen(128)
    print("relay up on %s:%d -> clash -> %s:%d" % (LISTEN[0], LISTEN[1], RESI[0], RESI[1]), flush=True)
    while True:
        c, _ = srv.accept()
        threading.Thread(target=handle, args=(c,), daemon=True).start()


if __name__ == "__main__":
    main()
