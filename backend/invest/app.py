"""Local web server: JSON API under /api + the built web app at /.

Binds to 127.0.0.1 by default: the portfolio never leaves your machine.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import hmac
import os
import json
import logging
import threading
import time
from contextlib import asynccontextmanager
from typing import Annotated, Literal, Optional

from fastapi import FastAPI, HTTPException, Path, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import alpaca, config
from .chat import ChatRunner, status as chat_status
from .db import DB, hold
from .portfolio import Portfolio, SellBeyondHolding
from .prices import PriceProvider, QuoteCache, YFinanceProvider
from .reports import Reports
from .settings import get_settings, update_settings, public_settings

log = logging.getLogger("invest")

RANGES = {"1M": 31, "3M": 92, "6M": 183, "YTD": None, "1Y": 366, "3Y": 3 * 366, "5Y": 5 * 366, "MAX": 40 * 366}


# Request bodies. Every text has a length cap and every number must be finite: Python's JSON reader accepts
# NaN and Infinity, which would poison the portfolio math and then fail every later answer.
_STRICT = ConfigDict(allow_inf_nan=False)
Ticker = Annotated[str, Field(min_length=1, max_length=24)]
Day = Annotated[str, Field(max_length=10)]
Currency = Annotated[str, Field(min_length=1, max_length=10)]
Note = Annotated[str, Field(max_length=1000)]


class HoldingIn(BaseModel):
    model_config = _STRICT
    mode: Literal["shares", "amount"]
    ticker: Ticker
    shares: Optional[float] = Field(None, gt=0)
    avg_cost: Optional[float] = Field(None, ge=0)
    amount: Optional[float] = Field(None, gt=0)
    currency: Optional[Currency] = None
    cost_basis: Optional[float] = Field(None, ge=0)
    date: Optional[Day] = None


class QrStart(BaseModel):
    model_config = _STRICT
    host: Optional[Annotated[str, Field(max_length=15)]] = None


class TradeIn(BaseModel):
    model_config = _STRICT
    ticker: Ticker
    side: Literal["buy", "sell"]
    shares: float = Field(gt=0)
    price: float = Field(ge=0)
    fee: float = Field(0, ge=0)
    date: Optional[Day] = None
    note: Optional[Note] = None


class ImportedTrade(BaseModel):
    model_config = _STRICT
    side: Literal["buy", "sell"]
    shares: float = Field(gt=0)
    price: float = Field(ge=0)
    fee: float = Field(0, ge=0)
    date: Day
    cost_known: bool = True
    source: Literal["trade", "shares", "amount"] = "trade"
    note: Optional[str] = Field(None, max_length=2000)
    created_at: Optional[Day] = None


class TradesIn(BaseModel):
    model_config = _STRICT
    trades: list[ImportedTrade] = Field(min_length=1, max_length=20_000)


class CashIn(BaseModel):
    model_config = _STRICT
    currency: Currency
    amount: float


class PlanetSpec(BaseModel):
    model_config = _STRICT
    markets: list[Annotated[str, Field(max_length=12)]] = Field(default_factory=list, max_length=8)
    tickers: list[Ticker] = Field(default_factory=list, max_length=300)
    portfolio: bool = False
    # no "," or "|": the planet's key joins sector names with them
    sectors: list[Annotated[str, Field(max_length=60, pattern=r"^[^,|]*$")]] = Field(default_factory=list, max_length=20)


class SavedPlanet(BaseModel):
    model_config = _STRICT
    id: Annotated[str, Field(pattern=r"^[\w-]{1,40}$")]
    name: Annotated[str, Field(min_length=1, max_length=60)]
    spec: PlanetSpec


class WatchIn(BaseModel):
    model_config = _STRICT
    ticker: Ticker
    note: Optional[Note] = None


class WatchNoteIn(BaseModel):
    model_config = _STRICT
    note: Optional[Note] = None


class PriceAlertIn(BaseModel):
    """Alert me when the price is at or under `below`, or at or over `above` (in the stock's own currency); both null: none."""
    model_config = _STRICT
    below: Optional[float] = Field(None, gt=0)
    above: Optional[float] = Field(None, gt=0)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=24000)   # chart and map sessions send their state with the question; chat(): 8,000
    session_id: Optional[str] = Field(None, max_length=100, pattern=r"^[A-Za-z0-9-]+$")    # legacy, unused
    chat_id: Optional[str] = Field(None, max_length=40, pattern=r"^[a-f0-9]+$")            # continue this saved chat
    mode: Literal["quick", "full", "chart", "map"] = "full"   # quick = side panel: short answer, no report; chart/map = chart or report-map session
    context: Optional[str] = Field(None, max_length=80)   # what the user is looking at, e.g. "the NVDA stock page"


class ConditionIn(BaseModel):
    model_config = _STRICT
    metric: Literal["price", "revenue_growth", "gross_margin", "op_margin", "pe"]
    op: Literal[">", "<"]
    value: float


class ThesisIn(BaseModel):
    model_config = _STRICT
    why: str = Field("", max_length=2000)
    conditions: list[ConditionIn] = Field([], max_length=4)


class MapPointIn(BaseModel):
    """A fact a map chat adds to a report (reports.chat_point checks it again, strictly)."""
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")
    text: str = Field(min_length=1, max_length=280)
    label: str = Field("", max_length=32)
    signal: Literal["bull", "bear", "neutral"]
    weight: int = Field(1, ge=1, le=3)
    url: str = Field(max_length=500, pattern=r"^https?://")
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")


class MapLinkIn(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    from_: str = Field(alias="from", max_length=64)
    to: str = Field(max_length=64)
    why: str = Field("", max_length=140)


class MapKeepIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    keep: bool


class MapAddIn(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False, extra="forbid")
    section: str = Field(max_length=64)
    points: list[MapPointIn] = Field([], max_length=5)
    links: list[MapLinkIn] = Field([], max_length=8)


class ReportIn(BaseModel):
    model_config = _STRICT
    title: str = Field(max_length=300)
    kind: str = Field("analysis", max_length=40)
    tickers: list[Ticker] = Field([], max_length=200)
    source: str = Field("terminal", max_length=40)
    body: dict


class AiReadIn(BaseModel):
    url: str = Field(min_length=1, max_length=600)


# Origins of the Android app's WebView (Capacitor). Only allowed when a token is set.
APP_ORIGINS = ["https://localhost", "http://localhost", "capacitor://localhost"]


# Limits on what a request may send (bodies: reports and settings are the biggest, far below this).
MAX_BODY = 4 * 1024 * 1024
MAX_QUERY = 4096
MAX_FAILS, FAIL_WINDOW = 10, 60.0          # wrong tokens per address per minute (token mode)
LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1", "testserver")   # testserver: FastAPI's TestClient
DEV_PORT = "5173"                          # `npm run dev` (vite); its proxy forwards the page's own Host
UNSAFE = ("POST", "PUT", "PATCH", "DELETE")

# The built web app loads only its own files: no external scripts, fonts or images. Charts set inline styles.
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
       "font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; "
       "form-action 'self'; frame-ancestors 'none'")
SECURITY_HEADERS = [(b"x-content-type-options", b"nosniff"), (b"referrer-policy", b"no-referrer"),
                    (b"x-frame-options", b"DENY"), (b"cross-origin-opener-policy", b"same-origin"),
                    (b"permissions-policy", b"camera=(), microphone=(), geolocation=(), payment=(), usb=()")]
DOCS = ("/api/docs", "/api/redoc")         # FastAPI's API pages load their own scripts from a CDN


def _split_host(h: str) -> tuple[str, str]:
    """'Host'-style 'name:port' (or '[v6]:port') -> (lowercase name, port or '')."""
    h = h.strip().lower()
    if h.startswith("["):
        name, _, rest = h[1:].partition("]")
        return name, rest[1:] if rest.startswith(":") else ""
    if h.count(":") == 1:
        name, port = h.split(":")
        return name, port
    return h, ""


def local_request(method: str, host: str, origin: Optional[str], fetch_site: Optional[str]) -> bool:
    """Local mode: may this request reach the API? Only this computer's own page, or a program (no Origin)."""
    name, _ = _split_host(host)
    if name not in LOCAL_HOSTS:                              # DNS rebinding sends the attacker's name
        return False
    dev = False
    if origin and origin != "null":
        scheme, _, net = origin.partition("://")
        o_name, o_port = _split_host(net)
        if scheme not in ("http", "https") or o_name not in LOCAL_HOSTS:
            return False
        same = net.strip().lower() == host.strip().lower()
        dev = o_port == DEV_PORT
        if not (same or dev):                                # another local program's page
            return False
    elif origin == "null" and method not in ("GET", "HEAD"):  # sandboxed frames, file:// pages
        return False
    if fetch_site == "cross-site" or (fetch_site == "same-site" and not dev):
        return False
    return True


class Guard:
    """ASGI wrapper for every answer: refuses oversized query strings and form-encoded writes to the API,
    and adds the security headers (and the page's CSP) to every response."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path, api = scope.get("path", ""), scope.get("path", "").startswith("/api")
        if len(scope.get("query_string") or b"") > MAX_QUERY:
            return await self._refuse(send, 414, "The address is too long.")
        if api and scope.get("method") in UNSAFE:
            hs = {k.lower(): v for k, v in scope.get("headers") or []}
            has_body = hs.get(b"content-length", b"0").strip() not in (b"", b"0") or b"transfer-encoding" in hs
            ctype = hs.get(b"content-type", b"").split(b";")[0].strip().lower()
            if has_body and ctype != b"application/json":   # forms and text/plain posts are what other sites can send
                return await self._refuse(send, 415, "Send JSON (Content-Type: application/json).")

        async def send_with_headers(msg):
            if msg["type"] == "http.response.start":
                headers = list(msg.get("headers") or [])
                have = {k.lower() for k, _ in headers}
                extra = list(SECURITY_HEADERS)
                if not path.startswith(DOCS):
                    extra.append((b"content-security-policy", CSP.encode()))
                if api:
                    extra += [(b"cross-origin-resource-policy", b"same-origin"), (b"cache-control", b"no-store")]
                headers += [(k, v) for k, v in extra if k not in have]
                msg = {**msg, "headers": headers}
            await send(msg)

        await self.app(scope, receive, send_with_headers)

    @staticmethod
    async def _refuse(send, status: int, detail: str):
        body = json.dumps({"detail": detail}).encode()
        await send({"type": "http.response.start", "status": status,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                                *SECURITY_HEADERS]})
        await send({"type": "http.response.body", "body": body})


def _is_network(e: BaseException) -> bool:
    """Connection failures from yfinance (curl_cffi), httpx or requests, anywhere in the cause chain."""
    seen = 0
    while e is not None and seen < 6:
        mod = type(e).__module__ or ""
        if isinstance(e, (ConnectionError, TimeoutError)) or mod.startswith(("curl_cffi", "httpx", "requests", "urllib3")):
            return True
        e, seen = e.__cause__ or e.__context__, seen + 1
    return False


def _source_of(e: BaseException) -> str:
    """Which data source failed, for the message: the host a request went to (httpx / requests), else Yahoo Finance
    (yfinance's own connection), so an SEC or BLS failure is not blamed on Yahoo."""
    names = {"sec.gov": "The SEC", "bls.gov": "The BLS", "federalreserve.gov": "The Federal Reserve", "treasury.gov": "The US Treasury",
             "stlouisfed.org": "FRED", "yahoo.com": "Yahoo Finance", "wikipedia.org": "Wikipedia"}
    seen = 0
    while e is not None and seen < 6:
        try:                                           # (httpx raises when an error has no request set)
            req = getattr(e, "_request", None) or getattr(e, "request", None)
            url = str(getattr(req, "url", "") or "")
        except Exception:
            url = ""
        host = url.split("//", 1)[-1].split("/", 1)[0].split(":", 1)[0].lower() if url else ""
        if host:
            return next((v for k, v in names.items() if host == k or host.endswith("." + k)), host)
        e, seen = e.__cause__ or e.__context__, seen + 1
    return "Yahoo Finance"


def _dumps(obj) -> bytes:
    """Compact JSON for large answers: orjson (a Rust encoder, ~6x faster) when installed, else the standard library."""
    try:
        import orjson
        return orjson.dumps(obj)
    except ImportError:
        return json.dumps(obj, separators=(",", ":"), allow_nan=False).encode("utf-8")


def container_clients(route_file: str = "/proc/net/route") -> frozenset[str]:
    """Inside a Docker container: the addresses this computer's own requests arrive from. A port published on the
    host's 127.0.0.1 reaches the container from its default gateway (the host side of Docker's network), so that
    and loopback are let in; a request routed to the container from elsewhere on the network keeps its own address."""
    ips = {"127.0.0.1", "::1"}
    try:
        with open(route_file, encoding="utf-8") as f:
            for line in f.read().splitlines()[1:]:
                parts = line.split()
                if len(parts) > 2 and parts[1] == "00000000" and parts[2] != "00000000":   # the default route's gateway
                    ips.add(".".join(str(int(parts[2][i:i + 2], 16)) for i in (6, 4, 2, 0)))  # little-endian hex
    except OSError:
        pass
    return frozenset(ips)


def create_app(db: Optional[DB] = None, provider: Optional[PriceProvider] = None,
               serve_web: bool = True, background: bool = True, api_token: Optional[str] = None,
               clients: Optional[frozenset[str]] = None) -> FastAPI:
    config.load_dotenv()
    from . import yfguard
    yfguard.install()
    api_token = api_token or os.environ.get("INVEST_API_TOKEN") or None
    db = db or DB(config.db_path())
    provider = provider or YFinanceProvider()
    night = alpaca.Night(lambda: get_settings(db))
    cache = QuoteCache(provider, ttl=float(get_settings(db)["refresh_seconds"]), night=night)
    pf = Portfolio(db, cache)
    reports = Reports(db)

    runner = ChatRunner(db)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        task = None
        from .tools.__main__ import UNATTENDED_KEY
        free = hold(db.run_file)               # None: another copy of the app is in a scheduled run, and its edit lock stays
        if free:
            db.set_json(UNATTENDED_KEY, None)  # a lock left by a crash ends when the server starts again
            free.close()
        if background:
            from . import cleanup, scheduler
            task = asyncio.create_task(scheduler.loop(db, pf, runner))
            asyncio.get_running_loop().run_in_executor(None, lambda: cleanup.run(inbox=True))   # caches stay small
        try:
            yield
        finally:
            if task:
                task.cancel()

    app = FastAPI(title="ProjectInvest", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan,
                  max_body_size=MAX_BODY)
    from fastapi.responses import JSONResponse

    if api_token:
        # Phone app ("PC mode") reaches this server over your network/Tailscale:
        # every /api call must carry the token; the app's WebView origin may call us.
        from fastapi.middleware.cors import CORSMiddleware
        failures: dict[str, list[float]] = {}

        @app.middleware("http")
        async def require_token(request, call_next):
            if request.url.path.startswith("/api") and request.method != "OPTIONS":
                ip = request.client.host if request.client else "?"
                now = time.monotonic()
                recent = [t for t in failures.get(ip, ()) if now - t < FAIL_WINDOW]
                if len(recent) >= MAX_FAILS:       # guessing tokens: slow it down to a few tries a minute
                    failures[ip] = recent
                    return JSONResponse({"detail": "Too many wrong tokens: wait a minute."}, status_code=429)
                given = request.headers.get("x-invest-token", "")
                if not hmac.compare_digest(given.encode(), api_token.encode()):
                    failures[ip] = [*recent, now]
                    if len(failures) > 10_000:     # many addresses: forget the oldest
                        failures.pop(next(iter(failures)))
                    return JSONResponse({"detail": "Missing or wrong access token"}, status_code=401)
                failures.pop(ip, None)
            return await call_next(request)

        app.add_middleware(CORSMiddleware, allow_origins=APP_ORIGINS, allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                           allow_headers=["Content-Type", "X-Invest-Token"], allow_credentials=False, max_age=600)
    else:
        if clients is not None:
            # Docker (`serve --container`): the server listens on every address inside the container, so only this
            # computer's own requests (see container_clients) get an answer, page and API alike.
            @app.middleware("http")
            async def this_computer_only(request, call_next):
                ip = request.client.host if request.client else ""
                if ip not in clients:
                    log.warning("refused a request from %s: not this computer (Docker gateway or loopback)", ip)
                    return JSONResponse({"detail": "This server only answers this computer."}, status_code=403)
                return await call_next(request)

        # Local mode has no token, so the browser is the only guard. Without these checks a web page you
        # happen to visit could reach this server: by pointing its own domain at 127.0.0.1 (DNS rebinding,
        # which makes it "same-origin"), with plain cross-site requests such as <img src=.../api/...> or a
        # form post, or from another program's page on another local port (same-site, but not this app).
        @app.middleware("http")
        async def local_only(request, call_next):
            if request.url.path.startswith("/api") and not local_request(
                    request.method, request.headers.get("host", ""), request.headers.get("origin"),
                    request.headers.get("sec-fetch-site")):
                return JSONResponse({"detail": "This server only answers its own page on this computer."}, status_code=403)
            return await call_next(request)

    app.add_middleware(Guard)      # added last = runs first: limits and security headers on every answer

    from fastapi.exceptions import RequestValidationError

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        # where and what (the page turns it into a sentence: api.ts readableDetail), never the input echoed back:
        # it can be large, private, or a NaN that JSON cannot even carry
        return JSONResponse({"detail": [{"loc": list(e.get("loc", ())), "msg": str(e.get("msg", "")), "type": str(e.get("type", ""))}
                                        for e in exc.errors()]}, status_code=422)

    @app.exception_handler(Exception)
    async def internal_error(request, exc):
        # The console gets the details; the page gets no stack trace or local path.
        log.error("%s %s failed", request.method, request.url.path, exc_info=exc)
        return JSONResponse({"detail": "Internal error (details are in the server's console)."}, status_code=500)

    app.state.db, app.state.portfolio, app.state.reports, app.state.chat = db, pf, reports, runner

    def bad(e: Exception):
        raise HTTPException(400, str(e).strip("'\""))

    async def run(fn, *a, **kw):
        try:
            return await run_in_threadpool(fn, *a, **kw)
        except SellBeyondHolding as e:
            if pf.quotes.splits_unread([e.ticker]):    # not the user's input: a split Yahoo has not told yet
                raise HTTPException(503, f"Yahoo is not answering about {e.ticker}'s stock splits, so its share counts "
                                         "cannot be worked out yet (a sale after a split looks bigger than the buy before it). "
                                         "This loads when Yahoo answers: it is asked again within 10 minutes.")
            bad(e)
        except (ValueError, KeyError) as e:
            bad(e)
        except Exception as e:
            if _is_network(e):      # Yahoo unreachable: a clear 503 the page can show, not a crash and a traceback
                log.warning("%s: data source unreachable: %s", getattr(fn, "__name__", "request"), e)
                who = _source_of(e)
                raise HTTPException(503, f"{who} is not answering right now (your connection or an outage there). "
                                         "This part will load when it answers again.")
            raise

    # ---------------------------------------------------------------- portfolio
    @app.get("/api/portfolio")
    async def portfolio(force: bool = False):
        snap = await run(pf.snapshot, force)
        t = pf.sector_due(snap["holdings"]) if background else None
        if t:                  # one missing sector per refresh, beside the answer: the page never waits for it
            threading.Thread(target=pf.retry_sector, args=(t,), name="sector-retry", daemon=True).start()
        return snap

    @app.get("/api/history")
    async def history(range: str = "1Y", mode: Literal["actual", "current"] = "actual"):
        from . import ranges
        try:
            start = ranges.start_date(range, RANGES)
        except ValueError as e:
            bad(e)
        return await run(pf.history, start.isoformat(), mode)

    @app.get("/api/attribution")
    async def attribution(range: str = "1M"):
        """What moved the portfolio over a range: per holding, price and currency effects; trades count as flows."""
        from . import ranges
        r = ranges.normalize(range)
        start = None
        if r != "1D":
            try:
                start = ranges.start_date(r, RANGES).isoformat()
            except ValueError as e:
                bad(e)
        return {**await run(pf.attribution, start, r == "MAX"), "range": r}

    @app.get("/api/dividends")
    async def dividends():
        """Dividend income per holding and year, estimated from your trades (before tax)."""
        return await run(pf.dividends)

    @app.post("/api/holdings")
    async def set_holding(h: HoldingIn):
        if h.mode == "shares":
            if h.shares is None:
                bad(ValueError("shares is required"))
            await run(pf.set_shares, h.ticker, h.shares, h.avg_cost, h.date)
        else:
            if h.amount is None:
                bad(ValueError("amount is required"))
            await run(pf.set_amount, h.ticker, h.amount, h.currency, h.cost_basis, h.date)
        return {"ok": True}

    @app.put("/api/holdings/{ticker}/trades")
    async def replace_trades(body: TradesIn, ticker: str = Path(max_length=64)):
        """An import: this stock's trades replaced in one step, or nothing changed."""
        return {"saved": await run(pf.replace_trades, _ticker(ticker), [t.model_dump() for t in body.trades])}

    @app.delete("/api/holdings/{ticker}")
    async def delete_holding(ticker: str = Path(max_length=64)):
        return {"deleted": await run(pf.delete_holding, ticker)}

    @app.get("/api/transactions")
    async def transactions(ticker: Optional[str] = Query(None, max_length=64)):
        return await run(pf.transactions, ticker)           # can reach Yahoo (splits): never on the event loop

    @app.post("/api/transactions")
    async def add_trade(t: TradeIn):
        return {"id": await run(pf.add_trade, t.ticker, t.side, t.shares, t.price, t.date, t.fee, t.note)}

    @app.delete("/api/transactions/{tx_id}")
    async def delete_trade(tx_id: int):
        await run(pf.delete_trade, tx_id)
        return {"ok": True}

    @app.put("/api/cash")
    async def set_cash(c: CashIn):
        await run(pf.set_cash, c.currency, c.amount)
        return {"ok": True}

    # ---------------------------------------------------------------- market
    @app.get("/api/lookup")
    async def lookup(q: str = Query(min_length=1, max_length=64)):
        fn = getattr(provider, "search", None)
        return await run(fn, q) if fn else []

    @app.get("/api/quotes")
    async def quotes(tickers: str = Query(max_length=2000)):
        ts = [t.strip().upper() for t in tickers.split(",") if t.strip()][:50]
        ts = [_ticker(t) for t in ts]
        res = await run(cache.get, ts)
        return {t: q.to_dict() for t, q in res.items()}

    # ---------------------------------------------------------------- stock page
    @app.get("/api/stock/{ticker}")
    async def stock_detail(ticker: str):
        from . import stock
        d = await run(stock.detail, _ticker(ticker), cache)
        await run(pf.learn_details, d["ticker"], d)      # its sector, when the holding was saved without one
        return d

    @app.get("/api/stock/{ticker}/series")
    async def stock_series(ticker: str, range: str = "1D"):
        from . import stock
        from . import ranges
        return await run(stock.series, _ticker(ticker), ranges.normalize(range))

    @app.get("/api/stock/{ticker}/ohlc")
    async def stock_ohlc(ticker: str, interval: str = "1d", range: str = "1Y"):
        from . import stock
        from . import ranges
        r = await run(stock.ohlc, _ticker(ticker), interval, ranges.normalize(range))
        # Up to 20,000 bars of plain numbers: encoded directly (FastAPI's generic encoder walks every value first)
        return Response(content=_dumps(r), media_type="application/json")

    @app.get("/api/stock/{ticker}/earnings")
    async def stock_earnings(ticker: str):
        from . import stock
        return await run(stock.earnings, _ticker(ticker))

    @app.get("/api/stock/{ticker}/calendar")
    async def stock_calendar(ticker: str):
        from . import stock
        return await run(stock.calendar, _ticker(ticker))

    @app.get("/api/stock/{ticker}/financials")
    async def stock_financials(ticker: str):
        """Ten years of yearly figures: the SEC's filings with the user's contact, else Yahoo (fundamentals.py)."""
        from . import fundamentals
        return await run(fundamentals.annual, _ticker(ticker), get_settings(db))

    # Government contracts and lobbying (the stock page shows each only when the company has some)
    def _influence(fn, *a):
        try:
            return fn(*a), None
        except Exception as e:                 # the page leaves the section out; the console says why
            log.info("%s for %s did not load: %s", getattr(fn, "__name__", "influence"), a[0] if a else "", e)
            return None, f"{type(e).__name__}"

    @app.get("/api/stock/{ticker}/contracts")
    async def stock_contracts(ticker: str, name: str = Query(min_length=2, max_length=120)):
        """US federal contracts (USAspending.gov), matched to one recipient by legal name and parent UEI."""
        from .tools import gov
        _ticker(ticker)
        val, err = await run_in_threadpool(_influence, gov.stock_contracts, name)
        return {"contracts": val, **({"error": err} if err else {})}

    @app.get("/api/stock/{ticker}/lobbying")
    async def stock_lobbying(ticker: str, name: str = Query(min_length=2, max_length=120)):
        """Lobbying reports (LDA.gov) by the client's exact registered name, and House members who traded the stock
        and sit on a committee for one of the issues (two facts side by side)."""
        from .disclosures import lobbying, service
        t = _ticker(ticker)
        val, err = await run_in_threadpool(_influence, lobbying.lobbying, name)
        out: dict = {"lobbying": val, "overlap": [], "partial": False, **({"error": err} if err else {})}
        if val and val.get("issues"):
            def cross():
                service.use_settings(get_settings(db))
                year = dt.date.today().year
                off = service.ticker(t, [year, year - 1])
                return lobbying.overlap(off["people"], val["issues"], lobbying.members()), off["partial"], lobbying.members()["published"]
            res, _ = await run_in_threadpool(_influence, cross)
            if res:
                out["overlap"], out["partial"], out["committees_as_of"] = res
        return out

    # ---------------------------------------------------------------- rates and the economic calendar (macro.py)
    @app.get("/api/macro")
    async def macro_ep():
        """The Fed's range, Treasury yields, FOMC meetings and the latest BLS numbers (official sources, in memory)."""
        from . import macro
        return await run(macro.macro)

    @app.get("/api/timing/{ticker}")
    async def timing_ep(ticker: str, view: str = "30m", force: bool = False):
        """When during the day is this stock usually at its low? (packages/intraday_timing)"""
        from . import timing
        return await run(timing.timing, _ticker(ticker), view, force)

    @app.get("/api/patterns/{ticker}")
    async def patterns_ep(ticker: str, window: str = "3m"):
        """Past periods shaped like the last `window`, and what followed (packages/pattern_engine)."""
        from .tools import patterns
        return await run(patterns.page, _ticker(ticker), window)

    # ---------------------------------------------------------------- insiders & officials (official disclosures)
    @app.get("/api/insiders/status")
    async def insiders_status(year: int = Query(default_factory=lambda: dt.date.today().year, ge=2013, le=dt.date.today().year + 1)):
        from .disclosures import service
        service.use_settings(get_settings(db))
        service.house_year(year)               # starts reading in the background if needed
        service.warm_uk()                      # the UK register is slow (~40 s): start it while the House loads
        service.exec_data()                    # and the executive branch's reports (~1 min)
        from .disclosures import whales
        whales.warm(get_settings(db))          # and the newest SEC filings (whale alerts)
        return service.status(year)

    # whale alerts and big investors: the SEC's own filings, with the user's contact (whales.py)
    def _sec(fn, *args):
        from .disclosures import sec
        try:
            return fn(*args, get_settings(db))
        except sec.NeedsContact as e:
            return {"needs_contact": str(e)}

    @app.get("/api/insiders/whales")
    async def insiders_whales():
        from .disclosures import whales
        return await run(_sec, whales.whales)

    @app.get("/api/insiders/funds")
    async def insiders_funds(q: str = Query(min_length=2, max_length=80)):
        from .disclosures import whales
        return await run(_sec, whales.fund_search, q)

    @app.get("/api/insiders/fund/{cik}")
    async def insiders_fund(cik: int):
        from .disclosures import whales

        class Missing(Exception):
            pass

        def one():
            try:
                return _sec(whales.fund, cik)
            except KeyError as e:         # no such filer, or no 13F: a 404 (run() makes a KeyError a 400)
                raise Missing(str(e).strip("'\"")) from e
        try:
            return await run(one)
        except Missing as e:
            raise HTTPException(404, str(e))

    @app.get("/api/insiders/fund/{cik}/history")
    async def insiders_fund_history(cik: int, cusip: str = Query(min_length=6, max_length=12, pattern=r"^[0-9A-Za-z*@#]+$")):
        """One holding of a fund over its last 8 quarters (read in the background; partial while quarters arrive)."""
        from .disclosures import whales
        return await run(_sec, whales.fund_history, cik, cusip)

    @app.get("/api/insiders/famous-funds/{ticker}")
    async def insiders_famous_funds(ticker: str, ciks: str = Query(max_length=600, pattern=r"^\d{1,10}(,\d{1,10}){0,39}$")):
        """Which famous funds (the page's list of filer numbers) held this stock at their latest 13F."""
        from .disclosures import whales
        return await run(_sec, whales.famous_holders, _ticker(ticker), [int(c) for c in ciks.split(",")])

    @app.get("/api/sec/filings/{ticker}")
    async def sec_filings(ticker: str):
        """New filings on a holding for the portfolio page: 8-Ks and open-market insider buys of the last 30 days."""
        from .disclosures import sec
        since = (dt.date.today() - dt.timedelta(days=30)).isoformat()
        return await run(_sec, lambda s: sec.recent_filings(_ticker(ticker), s, since))

    @app.get("/api/insiders/overview")
    async def insiders_overview(year: int = Query(default_factory=lambda: dt.date.today().year, ge=2013, le=dt.date.today().year + 1)):
        from .disclosures import service
        service.use_settings(get_settings(db))
        return await run(service.overview, year)

    @app.get("/api/insiders/person")
    async def insiders_person(name: str = Query(min_length=2, max_length=80),
                              year: int = Query(default_factory=lambda: dt.date.today().year, ge=2013, le=dt.date.today().year + 1)):
        from .disclosures import service
        service.use_settings(get_settings(db))
        return await run(service.person, name, year)

    @app.get("/api/insiders/company/{ticker}")
    async def insiders_company(ticker: str, year: int = Query(default_factory=lambda: dt.date.today().year, ge=2013, le=dt.date.today().year + 1),
                               quick: bool = False):
        from .disclosures import service
        service.use_settings(get_settings(db))
        return await run(service.company, _ticker(ticker), year, get_settings(db), quick)

    def warm_insiders() -> None:
        """Once insiders are used, read the holdings' and watchlist's company insiders in the background. Called from
        async handlers: the holdings are looked up in a thread (it can reach Yahoo for splits), and only when due."""
        from .disclosures import service
        if not service.warm_due():
            return

        def job():
            try:
                watched = [r["ticker"] for r in db.all("SELECT ticker FROM watchlist")]
                service.warm([*pf.tickers(), *watched], get_settings(db))
            except Exception as e:             # a warm-up never breaks the page that started it
                log.info("insiders warm-up did not start: %s", e)
        threading.Thread(target=job, daemon=True).start()

    @app.get("/api/insiders/marks/{ticker}")
    async def insiders_marks(ticker: str):
        """Officials' and insiders' buys and sells for the stock page's price chart."""
        from .disclosures import service
        service.use_settings(get_settings(db))
        service.ensure_exec()
        warm_insiders()
        return await run(service.marks, _ticker(ticker), get_settings(db))

    @app.get("/api/insiders/summary/{ticker}")
    async def insiders_summary(ticker: str):
        """The stock page's box: what insiders and officials did with this stock lately."""
        from .disclosures import service
        service.use_settings(get_settings(db))
        service.ensure_exec()
        warm_insiders()
        return await run(service.stock_summary, _ticker(ticker), get_settings(db))

    @app.post("/api/insiders/ai-read")
    async def insiders_ai_read(body: AiReadIn):
        """Have the AI read one scanned report (PC only). Rows appear on the pages when it is done.
        Only a report the app itself listed, on an official host (service.ai_read_report / ai_read.start)."""
        from .disclosures import service
        if not body.url.startswith("https://"):
            bad(ValueError("only official https report links can be read"))
        try:
            return await run(service.ai_read_report, body.url)
        except (KeyError, ValueError) as e:
            raise HTTPException(400, str(e).strip("'\""))

    @app.get("/api/insiders/executive")
    async def insiders_executive(name: Optional[str] = Query(None, max_length=80)):
        from .disclosures import service
        return await run(service.executive, name)

    @app.get("/api/insiders/eu")
    async def insiders_eu(name: Optional[str] = Query(None, min_length=2, max_length=80)):
        from .disclosures import service
        return await run(service.eu_members, name)

    @app.get("/api/insiders/uk")
    async def insiders_uk(company: Optional[str] = Query(None, max_length=80)):
        from .disclosures import service
        return await run(service.uk_holdings, company)

    @app.get("/api/insiders/defaults")
    async def insiders_defaults():
        from .disclosures import service
        return {"companies": service.DEFAULT_COMPANIES}

    @app.get("/api/planets/markets")
    async def planet_markets():
        from . import planets
        return {"markets": [{"id": k, "name": m["name"], "region": m["region"], "page": m["pages"][0]} for k, m in planets.MARKETS.items()],
                "presets": planets.PRESETS}

    @app.get("/api/planets/saved")
    async def planets_saved():
        return db.get_json("planets", []) or []

    @app.put("/api/planets/saved")
    async def planets_save(items: Annotated[list[SavedPlanet], Field(max_length=40)]):
        out = [p.model_dump() for p in items]
        db.set_json("planets", out)
        return out

    @app.post("/api/planets/load")
    async def planet_load(spec: PlanetSpec):
        from . import planets
        sp = spec.model_dump()
        sp["tickers"] = list(dict.fromkeys(_ticker(t) for t in sp["tickers"]))
        sp["markets"] = list(dict.fromkeys(sp["markets"]))
        if not (sp["markets"] or sp["tickers"] or sp["portfolio"]):
            bad(ValueError("an empty planet: add a market, a stock or the portfolio"))
        bad_ids = [m for m in sp["markets"] if m not in planets.MARKETS]
        if bad_ids:
            bad(ValueError(f"unknown market {bad_ids[0]!r}"))
        # the holdings are read only when a build starts (in its thread), not on each progress poll
        res = planets.JOBS.get(sp, lambda s, prog: planets.build(
            s, holdings=pf.snapshot()["holdings"] if s["portfolio"] else [], db=db, progress=prog))
        return Response(_dumps(res), media_type="application/json")

    @app.get("/api/sector/{name}")
    async def sector_detail(name: str):
        from . import sector
        if len(name) > 60:
            bad(ValueError("sector name too long"))
        mine = [h["ticker"] for h in (await run(pf.snapshot))["holdings"] if h.get("sector") == name]
        return await run(sector.detail, name, cache, mine)

    def _ticker(t: str) -> str:
        t = t.strip().upper()
        if not t or len(t) > 24 or not all(ch.isalnum() or ch in ".-=^" for ch in t):
            bad(ValueError(f"Invalid ticker {t!r}"))
        return t

    @app.get("/api/watchlist")
    async def watchlist():
        rows = db.all("SELECT * FROM watchlist ORDER BY added_at DESC")
        qs = await run(cache.get, [r["ticker"] for r in rows])
        assets = {a["ticker"]: a for a in db.all("SELECT * FROM assets")}
        for r in rows:
            q = qs.get(r["ticker"])
            r.update(name=assets.get(r["ticker"], {}).get("name"), quote=q.to_dict() if q else None)
        return rows

    @app.post("/api/watchlist")
    async def watch(w: WatchIn):
        t = await run(pf.validate_ticker, w.ticker)
        await run(pf.ensure_asset, t)
        with db.tx() as c:
            # watching again keeps the item's note and date
            c.execute("INSERT INTO watchlist(ticker, note) VALUES(?, ?) ON CONFLICT(ticker) DO UPDATE SET note=COALESCE(excluded.note, note)",
                      (t, w.note))
        return {"ticker": t}

    @app.delete("/api/watchlist/{ticker}")
    async def unwatch(ticker: str = Path(max_length=64)):
        with db.tx() as c:
            c.execute("DELETE FROM watchlist WHERE ticker=?", (ticker.upper(),))
        return {"ok": True}

    @app.patch("/api/watchlist/{ticker}")
    async def watch_note(w: WatchNoteIn, ticker: str = Path(max_length=64)):
        """The watchlist item's own note (empty: none)."""
        note = (w.note or "").strip() or None
        with db.tx() as c:
            if not c.execute("UPDATE watchlist SET note=? WHERE ticker=?", (note, ticker.upper())).rowcount:
                raise HTTPException(404, f"{ticker.upper()} is not on the watchlist")
        return {"ticker": ticker.upper(), "note": note}

    @app.get("/api/price-alerts")
    async def price_alerts():
        """Price levels to be told about (the alert check sends each once; setting a level again re-arms it)."""
        return db.all("SELECT ticker, below, above, below_hit, above_hit FROM price_alerts ORDER BY ticker")

    @app.put("/api/price-alerts/{ticker}")
    async def set_price_alert(a: PriceAlertIn, ticker: str = Path(max_length=64)):
        t = _ticker(ticker)
        if a.below is not None and a.above is not None and a.below >= a.above:
            bad(ValueError("The 'under' price must be below the 'over' price."))
        with db.tx() as c:
            if a.below is None and a.above is None:
                c.execute("DELETE FROM price_alerts WHERE ticker=?", (t,))
                return {"ticker": t, "below": None, "above": None, "below_hit": None, "above_hit": None}
            old = c.execute("SELECT below, above, below_hit, above_hit FROM price_alerts WHERE ticker=?", (t,)).fetchone()
            # a level kept as it was keeps its "reached"; a new level is armed again
            bh = old[2] if old and old[0] == a.below else None
            ah = old[3] if old and old[1] == a.above else None
            c.execute("INSERT OR REPLACE INTO price_alerts(ticker, below, above, below_hit, above_hit, updated_at) "
                      "VALUES(?, ?, ?, ?, ?, datetime('now'))", (t, a.below, a.above, bh, ah))
        return {"ticker": t, "below": a.below, "above": a.above, "below_hit": bh, "above_hit": ah}

    # ---------------------------------------------------------------- thesis tracker (PC: thesis.py)
    @app.get("/api/thesis/{ticker}")
    async def thesis_get(ticker: str):
        from . import thesis
        t = _ticker(ticker)
        row = thesis.get(db, t)
        notes = [x["note"] for x in await run(pf.transactions, t) if x.get("side") == "buy" and x.get("note")]
        return {"ticker": t, "thesis": row, "review_due": thesis.review_due(row, dt.date.today()) if row else None,
                "buy_note": notes[-1] if notes else None,
                "metrics": [{"id": k, **v} for k, v in thesis.METRICS.items()]}

    @app.put("/api/thesis/{ticker}")
    async def thesis_put(ticker: str, body: ThesisIn):
        from . import thesis
        try:
            return thesis.save(db, _ticker(ticker), body.why, [c.model_dump() for c in body.conditions])
        except ValueError as e:
            bad(e)

    @app.delete("/api/thesis/{ticker}")
    async def thesis_delete(ticker: str):
        from . import thesis
        thesis.delete(db, _ticker(ticker))
        return {"ok": True}

    @app.post("/api/thesis/{ticker}/reviewed")
    async def thesis_reviewed(ticker: str):
        from . import thesis
        thesis.reviewed(db, _ticker(ticker))
        return {"ok": True}

    @app.get("/api/thesis/{ticker}/check")
    async def thesis_check(ticker: str):
        from . import thesis
        return await run(thesis.check, db, _ticker(ticker))

    # ---------------------------------------------------------------- settings
    @app.get("/api/settings")
    async def settings():
        return public_settings(get_settings(db))

    @app.patch("/api/settings")
    async def patch_settings(patch: dict):
        try:
            s = update_settings(db, patch)
        except ValueError as e:
            bad(e)
        cache.ttl = float(s["refresh_seconds"])
        return public_settings(s)

    @app.post("/api/sources/alpaca/check")
    async def alpaca_check():
        """Settings' "Test" button for the optional night-price key (one small request to Alpaca)."""
        return await run(alpaca.check, get_settings(db))

    # ---------------------------------------------------------------- reports (from the AI advisor)
    @app.get("/api/reports")
    async def list_reports(limit: int = Query(50, ge=1, le=1000), ticker: Optional[str] = Query(None, max_length=64)):
        return reports.list(limit, ticker)

    @app.get("/api/reports/{rid}")
    async def get_report(rid: int):
        r = reports.get(rid)
        if not r:
            raise HTTPException(404, "report not found")
        return r

    # ---- the advisor's pictures (pictures.py): one saved with a chat answer, or a comparison drawn now
    @app.get("/api/pictures/{pid}")
    async def get_picture(pid: int):
        from .pictures import Pictures
        s = await run(Pictures(db).get, pid)
        if not s:
            raise HTTPException(404, "this picture is no longer saved")
        return s

    @app.get("/api/picture/race")
    async def draw_race(tickers: str = Query(max_length=80)):
        from . import pictures
        from .tools._util import ticker as valid
        try:
            ts = list(dict.fromkeys(valid(t) for t in tickers.split(",") if t.strip()))
            if not 2 <= len(ts) <= 4:
                raise ValueError("two to four tickers")
            return (await run(pictures.draw, "race", ts))[0]
        except (ValueError, KeyError) as e:
            bad(e)

    @app.post("/api/reports")
    async def add_report(r: ReportIn):
        return {"id": await run(reports.add, r.title, r.body, r.kind, r.tickers, r.source)}

    @app.delete("/api/reports/{rid}")
    async def delete_report(rid: int):
        reports.delete(rid)
        return {"ok": True}

    # The Portfolio Constellation: the holdings and their saved scans as one map report (no AI run, no tokens).
    @app.post("/api/portfolio/map")
    async def portfolio_map_build():
        from . import portfolio_map
        return {"id": await run(portfolio_map.refresh, pf, reports)}

    # Facts a map chat adds to a report ("added in chat, not fact-checked"), and taking them off again.
    @app.post("/api/reports/{rid}/map")
    async def map_add(rid: int, body: MapAddIn):
        try:
            return await run_in_threadpool(reports.add_chat_points, rid, body.section, [p.model_dump() for p in body.points],
                                           [{"from": k.from_, "to": k.to, "why": k.why} for k in body.links])
        except LookupError as e:
            raise HTTPException(404, str(e).strip("'\""))
        except ValueError as e:
            bad(e)

    @app.patch("/api/reports/{rid}/map/{node_id}")
    async def map_keep(body: MapKeepIn, rid: int, node_id: str = Path(max_length=64, pattern=r"^[A-Za-z][\w-]{0,40}\.\d{1,4}$")):
        """Keep a chat-added fact for the next scan of that stock (it checks it against its source), or stop keeping it."""
        try:
            return await run_in_threadpool(reports.keep_chat_point, rid, node_id, body.keep)
        except LookupError as e:
            raise HTTPException(404, str(e).strip("'\""))
        except PermissionError as e:
            raise HTTPException(403, str(e))

    @app.delete("/api/reports/{rid}/map/{node_id}")
    async def map_remove(rid: int, node_id: str = Path(max_length=64, pattern=r"^[A-Za-z][\w-]{0,40}\.\d{1,4}$")):
        try:
            return await run_in_threadpool(reports.remove_chat_point, rid, node_id)
        except LookupError as e:
            raise HTTPException(404, str(e).strip("'\""))
        except PermissionError as e:
            raise HTTPException(403, str(e))

    # ---------------------------------------------------------------- web chat → Claude Code
    @app.get("/api/chat/status")
    async def chat_status_ep():
        st = await run(chat_status, get_settings(db))       # it may ask a CLI whether it is signed in: off the event loop
        if st["available"] and not get_settings(db)["agent"]["web_chat"]:
            st = {"available": False, "reason": "Web chat is turned off in Settings."}
        st["busy"] = runner.lock.locked()
        return st

    # ---------------------------------------------------------------- the advisor's AI provider (agents.py)
    @app.get("/api/agents")
    async def agents_list():
        from . import agents
        s = get_settings(db)
        return {"active": agents.active(s), "providers": await run(agents.all_status, s)}

    @app.post("/api/agents/{pid}/connect")
    async def agents_connect(pid: str):
        from . import ai_setup
        try:
            return await run(ai_setup.connect, db, pid)
        except ValueError as e:
            bad(e)

    @app.get("/api/agents/{pid}/connect")
    async def agents_connect_state(pid: str):
        from . import ai_setup
        return ai_setup.job_state(pid)

    @app.post("/api/chat")
    async def chat(c: ChatIn):
        if not get_settings(db)["agent"]["web_chat"]:
            raise HTTPException(403, "Web chat is turned off in Settings.")
        if c.mode in ("quick", "full") and len(c.message) > 8000:
            raise HTTPException(422, "Your message is too long (8,000 characters at most). Send it in parts.")

        cid = c.chat_id
        if cid and not runner.chats.row(cid):
            raise HTTPException(404, "chat not found")
        if cid and runner.running(cid):
            raise HTTPException(409, "This chat is still working on the previous message.")
        if not cid:
            cid = runner.chats.create(c.message, c.mode)       # listed at once, before any answer
        q = runner.subscribe(cid)
        runner.start(cid, c.message, c.mode, c.context)

        async def gen():
            # The run goes on in the background if this page is closed; the stream is only a live view.
            try:
                yield f"data: {json.dumps({'type': 'chat', 'chat_id': cid})}\n\n"
                while True:
                    ev = await q.get()
                    yield f"data: {json.dumps(ev)}\n\n"
                    if ev["type"] == "done":
                        break
            finally:
                runner.unsubscribe(cid, q)

        return StreamingResponse(gen(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.get("/api/chats")
    async def chats_list():
        return runner.chats.list()

    @app.get("/api/chats/{cid}")
    async def chat_get(cid: str):
        r = runner.chats.get(cid)
        if not r:
            raise HTTPException(404, "chat not found")
        return r

    @app.post("/api/chats/{cid}/stop")
    async def chat_stop(cid: str):
        return {"stopped": runner.stop(cid)}

    @app.delete("/api/chats/{cid}")
    async def chat_delete(cid: str):
        runner.stop(cid)
        runner.chats.delete(cid)
        return {"ok": True}

    # Phone -> PC by QR code: a one-time address on this PC's Wi-Fi for the phone to send its portfolio to
    # (qr_receive.py). The code stays in memory until the window takes it into the Import preview.
    @app.post("/api/qr/receive")
    async def qr_receive_start(body: Optional[QrStart] = None):
        from .qr_receive import RECEIVER, lan_ips
        if clients is not None:                 # `serve --container`: only the web port is published
            bad(ValueError("In Docker the phone can't reach the app. On the phone use Copy backup, then paste it here in Portfolio > Import."))
        host = body.host if body else None
        try:
            if not host:
                return await run(RECEIVER.start)
            hosts = await run(lan_ips)
            if host not in hosts:                       # only an address of this PC on a home network
                bad(ValueError("That is not one of this PC's home-network addresses any more. Make a new code."))
            return {**await run(RECEIVER.start, host), "hosts": hosts}
        except (RuntimeError, OSError) as e:
            bad(ValueError(str(e)))

    @app.get("/api/qr/receive/{rid}")
    async def qr_receive_poll(rid: Annotated[str, Path(pattern=r"^[0-9a-f]{16}$")]):
        from .qr_receive import RECEIVER
        return RECEIVER.poll(rid)

    @app.delete("/api/qr/receive/{rid}")
    async def qr_receive_stop(rid: Annotated[str, Path(pattern=r"^[0-9a-f]{16}$")]):
        from .qr_receive import RECEIVER
        RECEIVER.stop(rid)
        return {"ok": True}

    @app.get("/api/health")
    async def health():
        return {"ok": True, "provider": provider.name}

    # ---------------------------------------------------------------- web app
    dist = config.web_dist()
    if serve_web and dist.exists():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str):
            if path == "api" or path.startswith("api/"):     # an unknown API address is an error, not the page
                raise HTTPException(404, "Not found")
            f = dist / path
            if path and f.is_file() and dist in f.resolve().parents:
                return FileResponse(f)
            return FileResponse(dist / "index.html")

    return app

