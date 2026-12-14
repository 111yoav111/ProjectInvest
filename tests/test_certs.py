"""Windows certificate file (certs.py): runs everywhere with Windows' store faked."""
import os
import ssl

import certifi

from invest import certs

FAKE = ssl.DER_cert_to_PEM_cert(b"\x30\x03\x02\x01\x01")      # any DER bytes: only the PEM wrapping is checked


def fake_store(monkeypatch):
    rows = [(b"\x30\x03\x02\x01\x01", "x509_asn", True),
            (b"\x30\x03\x02\x01\x02", "x509_asn", {"1.3.6.1.5.5.7.3.3"}),     # code signing only: left out
            (b"\x30\x03\x02\x01\x03", "pkcs_7_asn", True)]                    # not a certificate: left out
    monkeypatch.setattr(ssl, "enum_certificates", lambda store: rows if store == "ROOT" else [], raising=False)


def test_writes_certifi_plus_windows_roots_and_points_curl_and_httpx_at_it(tmp_path, monkeypatch):
    fake_store(monkeypatch)
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "data"))
    path = certs.use_windows_roots("win32")
    assert path == str(tmp_path / "data" / certs.NAME) and os.environ["SSL_CERT_FILE"] == path
    text = open(path, encoding="ascii").read()
    assert text.count("BEGIN CERTIFICATE") == open(certifi.where(), encoding="ascii", errors="ignore").read().count("BEGIN CERTIFICATE") + 1
    assert FAKE.strip() in text


def test_a_non_ascii_folder_is_skipped(tmp_path, monkeypatch):
    fake_store(monkeypatch)
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path / "נתונים"))
    monkeypatch.setenv("PROGRAMDATA", str(tmp_path / "pd"))
    assert certs.use_windows_roots("win32") == str(tmp_path / "pd" / "ProjectInvest" / certs.NAME)


def test_nothing_off_windows_or_when_the_user_set_a_file(tmp_path, monkeypatch):
    monkeypatch.setenv("INVEST_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("SSL_CERT_FILE", raising=False)
    assert certs.use_windows_roots("linux") is None and "SSL_CERT_FILE" not in os.environ
    monkeypatch.setenv("SSL_CERT_FILE", "mine.pem")
    assert certs.use_windows_roots("win32") is None and os.environ["SSL_CERT_FILE"] == "mine.pem"
