"""Phone → PC by QR code: a one-time address on this PC's Wi-Fi where the phone sends its portfolio.

The PC shows the address as a QR code (Settings > Move by QR code > Import). The phone scans it and POSTs its transfer
code there, encrypted (PIE1:…) with a key that is only in the QR code (after "#", never sent over the network, never
seen by this server): the PC's own page decrypts it. The PC then shows the usual Import preview; nothing is saved
until the user imports it.

The address is a small separate listener on the PC's own network address (the main app stays on 127.0.0.1):
- only on a home-network address (10.x, 172.16-31.x, 192.168.x), the same rule the phone checks. A VPN or Docker has such
  addresses too, and the phone can't reach them: the Wi-Fi/cable one goes first, and the window lets the user pick another;
- one path, /r/<random token>, POST only; anything else gets 404, and five wrong POSTs close it;
- one fixed port (PORT, 8766; INVEST_QR_PORT changes it) so a firewall can allow it once; if that port is busy, any
  free one (the window then says the port changes each time);
- a connection that stays silent is dropped after 10 seconds;
- open for five minutes at most, closed after the first good upload or when the window is closed;
- the body must be a transfer code and nothing else, at most a few MB; it is kept in memory only, never on disk.
"""
from __future__ import annotations

import hmac
import http.server
import ipaddress
import os
import json
import re
import secrets
import socket
import sys
import threading
import time
from pathlib import Path
from typing import Optional

TTL = 300.0                      # seconds the address stays open
PORT = int(os.environ.get("INVEST_QR_PORT") or 8766)   # one port to allow in a firewall (the app itself is 8765)
MAX_BODY = 6_000_000             # bytes: a transfer code is far smaller (the web app caps a backup at 5 M characters)
IDLE = 10                        # seconds a connection may stay silent
MAX_BAD = 5                      # wrong paths or bodies before the address closes
CODE = re.compile(r"PIE1:[A-Za-z0-9_-]{40,}")   # encrypted on the phone: 12-byte nonce + ciphertext + 16-byte tag


def _route_ip() -> Optional[str]:
    """The address this PC would use to reach the internet (no packet is sent). With a VPN on, that is the VPN's."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))                     # TEST-NET-1: never routed, nothing goes out on UDP connect
            ip = s.getsockname()[0]
    except OSError:
        return None
    return ip if home_ip(ip) else None


def home_ip(ip: str) -> bool:
    """A home-network IPv4 address (RFC 1918), the only kind the phone sends to."""
    try:
        a = ipaddress.IPv4Address(ip)
    except ValueError:
        return False
    x, y = a.packed[:2]
    return x == 10 or (x == 172 and 16 <= y <= 31) or (x == 192 and y == 168)


# network interfaces a phone on the Wi-Fi can't reach: VPN tunnels, Docker and virtual machines
VIRTUAL = re.compile(r"^(tun|tap|wg|ppp|utun|ipsec|docker|br-|veth|virbr|vmnet|vboxnet|lxc|lxd|podman|cni|zt|tailscale|nordlynx|proton|mullvad|wt\d)", re.I)


def _interfaces() -> list[tuple[str, str]]:
    """(name, IPv4 address) of each network interface; Windows gives the addresses without the names."""
    out: list[tuple[str, str]] = []
    try:
        import fcntl
        import struct
        ask = 0xC0206921 if sys.platform == "darwin" else 0x8915        # SIOCGIFADDR
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            for _, name in socket.if_nameindex():
                try:
                    r = fcntl.ioctl(s.fileno(), ask, struct.pack("256s", name.encode()[:15]))
                    out.append((name, socket.inet_ntoa(r[20:24])))
                except OSError:
                    continue                                          # an interface without an address
    except (ImportError, OSError):
        try:
            out = [("", ip) for ip in socket.gethostbyname_ex(socket.gethostname())[2]]
        except OSError:
            pass
    return out


def lan_ips() -> list[str]:
    """This PC's home-network addresses, the one a phone most likely reaches first."""
    route, seen = _route_ip(), {}
    for name, ip in [*_interfaces(), *([("", route)] if route else [])]:
        if home_ip(ip) and ip not in seen:
            seen[ip] = (bool(VIRTUAL.match(name)), ip != route, not ip.startswith("192.168."))
    return sorted(seen, key=lambda ip: seen[ip])


def lan_ip() -> Optional[str]:
    return next(iter(lan_ips()), None)


def firewall() -> Optional[str]:
    """"ufw" when that firewall is on (its switch is readable by everyone; its rules only by root, so the window shows
    the line to allow the port without knowing whether it was run already)."""
    try:
        text = Path("/etc/ufw/ufw.conf").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None
    return "ufw" if re.search(r"^\s*ENABLED\s*=\s*[\"']?yes", text, re.M | re.I) else None


class Receiver:
    """One open address at a time; a new one closes the old."""

    def __init__(self):
        self._lock = threading.Lock()
        self._starting = threading.Lock()      # one start at a time (the page can ask twice at once)
        self._cur: Optional[dict] = None
        self._closers: list[threading.Thread] = []

    def start(self, host: Optional[str] = None, ttl: float = TTL, now=time.monotonic, port: Optional[int] = None) -> dict:
        with self._starting:
            return self._start(host, ttl, now, port)

    def _start(self, host, ttl, now, port) -> dict:
        hosts = [host] if host else lan_ips()
        host = next(iter(hosts), None)
        if not host:
            raise RuntimeError("This PC is not on a home network the phone can reach (connect it to your Wi-Fi or router).")
        self.stop(wait=True)                      # the old one lets go of the port first
        token = secrets.token_urlsafe(24)
        st = {"id": secrets.token_hex(8), "token": token, "code": None, "state": "waiting", "bad": 0, "seen": False, "until": now() + ttl}
        recv = self

        class Handler(http.server.BaseHTTPRequestHandler):
            server_version = "ProjectInvest"
            sys_version = ""
            timeout = IDLE                      # a silent connection is dropped, not kept waiting

            def setup(self):                    # something reached this PC: the firewall is not what blocks the phone
                st["seen"] = True
                super().setup()

            def log_message(self, *a):          # no request log (it would hold the token)
                pass

            def _send(self, code: int, body: dict):
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(data)

            def _refuse(self):
                # the state changes before the answer goes out, so whoever sees the 404 also sees it closed
                with recv._lock:
                    st["bad"] += 1
                    close = st["bad"] >= MAX_BAD
                    if close and st["state"] == "waiting":
                        st["state"] = "closed"
                if close:
                    recv._close(st, "closed")            # started before the answer: the listener stops either way
                self._send(404, {"error": "not found"})

            def do_OPTIONS(self):               # a browser's preflight (the phone app itself sends none)
                self.send_response(204)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "POST")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.end_headers()

            def do_GET(self):                   # not counted: a web page could send these (an <img>) to close it
                self._send(404, {"error": "not found"})

            def do_POST(self):
                if not hmac.compare_digest(self.path.encode(), f"/r/{token}".encode()) or st["state"] != "waiting":
                    return self._refuse()
                try:
                    n = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    n = -1
                if not 0 < n <= MAX_BODY:
                    return self._refuse()
                try:
                    body = json.loads(self.rfile.read(n))
                    code = body.get("code") if isinstance(body, dict) else None
                except ValueError:
                    code = None
                if not isinstance(code, str) or not CODE.fullmatch(code):
                    return self._refuse()
                with recv._lock:
                    if st["state"] != "waiting":
                        return self._send(410, {"error": "closed"})
                    st["code"], st["state"] = code, "received"
                recv._close(st, "received")              # this answer still goes out on its own connection
                self._send(200, {"ok": True})

        want = PORT if port is None else port
        try:
            srv = _Server((host, want), Handler)
        except OSError:
            if not want:
                raise
            srv = _Server((host, 0), Handler)         # the fixed port is busy: any free one
        st["server"], st["now"] = srv, now
        st["url"] = f"http://{host}:{srv.server_address[1]}/r/{token}"
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.25}, daemon=True).start()
        timer = threading.Timer(ttl, lambda: self._close(st, "expired"))
        timer.daemon = True
        timer.start()
        st["timer"] = timer
        with self._lock:
            self._cur = st
        got = srv.server_address[1]
        return {"id": st["id"], "url": st["url"], "host": host, "expires_in": int(ttl), "port": got, "configured": PORT, "hosts": hosts, "firewall": firewall(),
                "fixed": bool(want) and got == want}

    def _close(self, st: dict, state: str, wait: bool = False):
        with self._lock:
            if st["state"] == "waiting":
                st["state"] = state
            srv, st["server"] = st.get("server"), None
        if st.get("timer"):
            st["timer"].cancel()
        if srv:
            if wait:
                srv.shutdown(); srv.server_close()
            else:
                t = threading.Thread(target=lambda: (srv.shutdown(), srv.server_close()), daemon=True)
                t.start()
                with self._lock:
                    self._closers = [c for c in self._closers if c.is_alive()] + [t]

    def settle(self, timeout: float = 5.0):
        """Wait until every address closed in the background has let go of its port (tests)."""
        with self._lock:
            closers = list(self._closers)
        for t in closers:
            t.join(timeout)

    def poll(self, rid: str) -> dict:
        """The window asks every second. A received code is handed over once, then forgotten."""
        with self._lock:
            st = self._cur
            if not st or not hmac.compare_digest(st["id"], rid):
                return {"state": "closed"}
            if st["state"] == "waiting" and st["now"]() > st["until"]:
                st["state"] = "expired"
            out = {"state": st["state"], "seen": st["seen"]}
            if st["state"] == "received" and st["code"]:
                out["code"], st["code"], st["state"] = st["code"], None, "done"
        if out["state"] in ("expired", "closed"):
            self._close(st, out["state"])
        return out

    def stop(self, rid: Optional[str] = None, wait: bool = False):
        with self._lock:
            st = self._cur
            if not st or (rid is not None and not hmac.compare_digest(st["id"], rid)):
                return
            self._cur = None
            st["code"] = None
        self._close(st, "closed", wait)


class _Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    # on Windows SO_REUSEADDR lets a second program take a port that is in use: never there
    allow_reuse_address = os.name != "nt"


RECEIVER = Receiver()
