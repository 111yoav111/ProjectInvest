"""Windows certificate file (certs.py): runs everywhere with Windows' store faked."""
import os
import re
import ssl

import certifi
import pytest

from invest import certs

PEMS = re.findall(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----", open(certifi.where(), encoding="ascii").read(), re.S)
REAL = ssl.PEM_cert_to_DER_cert(PEMS[0])          # a real root, as Windows' store would give it


@pytest.fixture(autouse=True)
def own_env(monkeypatch):
    """use_windows_roots sets SSL_CERT_FILE itself: set it here first, so monkeypatch puts the real value back."""
    monkeypatch.setenv("SSL_CERT_FILE", "placeholder")
    monkeypatch.delenv("SSL_CERT_FILE")


def fake_store(monkeypatch):
    rows = [(REAL, "x509_asn", True),
            (REAL, "x509_asn", {"1.3.6.1.5.5.7.3.3"}),        # code signing only: left out
            (b"\x30\x03\x02\x01\x01", "x509_asn", True),     # unreadable: left out, or it would break the whole file
            (REAL, "pkcs_7_asn", True)]                       # not a certificate: left out
    monkeypatch.setattr(ssl, "enum_certificates", lambda store: rows if store == "ROOT" else [], raising=False)


def test_writes_certifi_plus_windows_roots_and_points_curl_and_httpx_at_it(tmp_path, monkeypatch):
    fake_store(monkeypatch)
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "data"))
    path = certs.use_windows_roots("win32")
    assert path == str(tmp_path / "data" / certs.NAME) and os.environ["SSL_CERT_FILE"] == path
    assert open(path, encoding="ascii").read().count("BEGIN CERTIFICATE") == len(PEMS) + 1
    ssl.create_default_context(cafile=path)          # the whole file loads


def test_a_non_ascii_folder_is_skipped(tmp_path, monkeypatch):
    fake_store(monkeypatch)
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "נתונים"))
    monkeypatch.setenv("PROGRAMDATA", str(tmp_path / "pd"))
    assert certs.use_windows_roots("win32") == str(tmp_path / "pd" / "ProjectInvest" / certs.NAME)


def test_nothing_off_windows_or_when_the_user_set_a_file(tmp_path, monkeypatch):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    assert certs.use_windows_roots("linux") is None and "SSL_CERT_FILE" not in os.environ
    monkeypatch.setenv("SSL_CERT_FILE", "mine.pem")
    assert certs.use_windows_roots("win32") is None and os.environ["SSL_CERT_FILE"] == "mine.pem"
