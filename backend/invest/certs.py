"""Windows: let Yahoo and the other HTTPS sources pass certificate checks.

Both HTTP stacks (yfinance's curl_cffi and httpx) trust only certifi's bundle by default, not Windows' own
certificate store. On a PC whose antivirus or company network checks HTTPS (it re-signs every site with its own root,
installed in Windows' store) every request then fails with a certificate error. curl also cannot open a CA file whose
path has non-English letters (a user folder like C:\\Users\\<name in another alphabet>).

`use_windows_roots()` writes one PEM file (certifi's roots plus the roots Windows trusts for websites) to a folder
whose path is plain ASCII and points SSL_CERT_FILE at it; curl_cffi and httpx both read that variable. Public
certificates only, nothing private. It does nothing off Windows, or when SSL_CERT_FILE is already set.
"""
from __future__ import annotations

import logging
import os
import ssl
import sys
import tempfile
from pathlib import Path
from typing import Iterable, Optional

log = logging.getLogger(__name__)
SERVER_AUTH = "1.3.6.1.5.5.7.3.1"          # "trusted to identify websites"
NAME = "projectinvest-ca.pem"


def _windows_roots() -> list[str]:
    out = []
    for der, enc, trust in ssl.enum_certificates("ROOT"):      # type: ignore[attr-defined]  (Windows only)
        if enc == "x509_asn" and (trust is True or SERVER_AUTH in trust) and _readable(der):
            out.append(ssl.DER_cert_to_PEM_cert(der))
    return out


def _readable(der: bytes) -> bool:
    """One certificate OpenSSL cannot read would make the whole file unusable: such a one is left out."""
    try:
        ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT).load_verify_locations(cadata=der)
        return True
    except (ssl.SSLError, ValueError):
        return False


def _folders() -> Iterable[Path]:
    from .config import data_dir
    yield data_dir()
    if os.environ.get("PROGRAMDATA"):
        yield Path(os.environ["PROGRAMDATA"]) / "ProjectInvest"
    yield Path(tempfile.gettempdir())


def use_windows_roots(platform: str = sys.platform) -> Optional[str]:
    if platform != "win32" or os.environ.get("SSL_CERT_FILE"):
        return None
    try:
        import certifi
        text = Path(certifi.where()).read_text(encoding="ascii", errors="ignore") + "\n" + "".join(_windows_roots())
    except Exception as e:       # never stop the app over this: the default certificates still apply
        log.warning("Windows certificates not read (%s): using the default ones", e)
        return None
    for d in _folders():
        f = d / NAME
        if not str(f).isascii():
            continue
        try:
            d.mkdir(parents=True, exist_ok=True)
            if not f.exists() or f.read_text(encoding="ascii", errors="ignore") != text:
                f.write_text(text, encoding="ascii", errors="ignore")
        except OSError:
            continue
        os.environ["SSL_CERT_FILE"] = str(f)
        return str(f)
    log.warning("no folder with a plain-ASCII path for the certificate file: using the default certificates")
    return None
