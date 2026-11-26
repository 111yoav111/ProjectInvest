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
from contextlib import asynccontextmanager
from typing import Literal, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import config
from .chat import ChatRunner, status as chat_status
from .db import DB
from .portfolio import Portfolio
from .prices import PriceProvider, QuoteCache, YFinanceProvider
from .reports import Reports
from .settings import get_settings, update_settings, public_settings

log = logging.getLogger("invest")

RANGES = {"1M": 31, "3M": 92, "6M": 183, "YTD": None, "1Y": 366, "3Y": 3 * 366, "5Y": 5 * 366, "MAX": 40 * 366}


class HoldingIn(BaseModel):
    mode: Literal["shares", "amount"]
    ticker: str
    shares: Optional[float] = Field(None, gt=0)
    avg_cost: Optional[float] = Field(None, ge=0)
    amount: Optional[float] = Field(None, gt=0)
    currency: Optional[str] = None
    cost_basis: Optional[float] = Field(None, ge=0)
    date: Optional[str] = None


class TradeIn(BaseModel):
    ticker: str
    side: Literal["buy", "sell"]
    shares: float = Field(gt=0)
    price: float = Field(ge=0)
    fee: float = Field(0, ge=0)
    date: Optional[str] = None
    note: Optional[str] = None


class CashIn(BaseModel):
    currency: str
    amount: float


class WatchIn(BaseModel):
    ticker: str
    note: Optional[str] = None


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=8000)
    session_id: Optional[str] = Field(None, max_length=100, pattern=r"^[A-Za-z0-9-]+$")    # legacy, unused
    chat_id: Optional[str] = Field(None, max_length=40, pattern=r"^[a-f0-9]+$")            # continue this saved chat
    mode: Literal["quick", "full", "chart"] = "full"   # quick = side panel: short answer, no report; chart = chart session
    context: Optional[str] = Field(None, max_length=80)   # what the user is looking at, e.g. "the NVDA stock page"


class ReportIn(BaseModel):
    title: str
    kind: str = "analysis"
    tickers: list[str] = []
    source: str = "terminal"
    body: dict


# Origins of the Android app's WebView (Capacitor). Only allowed when a token is set.
APP_ORIGINS = ["https://localhost", "http://localhost", "capacitor://localhost"]


def _is_network(e: BaseException) -> bool:
    """Connection failures from yfinance (curl_cffi), httpx or requests, anywhere in the cause chain."""
    seen = 0
    while e is not None and seen < 6:
        mod = type(e).__module__ or ""
        if isinstance(e, (ConnectionError, TimeoutError)) or mod.startswith(("curl_cffi", "httpx", "requests", "urllib3")):
            return True
        e, seen = e.__cause__ or e.__context__, seen + 1
    return False


def _dumps(obj) -> bytes:
    """Compact JSON for large answers: orjson (a Rust encoder, ~6x faster) when installed, else the standard library."""
    try:
        import orjson
        return orjson.dumps(obj)
    except ImportError:
        return json.dumps(obj, separators=(",", ":"), allow_nan=False).encode("utf-8")


def create_app(db: Optional[DB] = None, provider: Optional[PriceProvider] = None,
               serve_web: bool = True, background: bool = True, api_token: Optional[str] = None) -> FastAPI:
    config.load_dotenv()
    api_token = api_token or os.environ.get("INVEST_API_TOKEN") or None
    db = db or DB(config.db_path())
    provider = provider or YFinanceProvider()
    cache = QuoteCache(provider, ttl=float(get_settings(db)["refresh_seconds"]))
    pf = Portfolio(db, cache)
    reports = Reports(db)

    runner = ChatRunner(db)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        task = None
        if background:
            from . import scheduler
            task = asyncio.create_task(scheduler.loop(db, pf, runner))
        try:
            yield
        finally:
            if task:
                task.cancel()

    app = FastAPI(title="ProjectInvest", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan)

    if api_token:
        # Phone app ("PC mode") reaches this server over your network/Tailscale:
        # every /api call must carry the token; the app's WebView origin may call us.
        from fastapi.middleware.cors import CORSMiddleware
        from fastapi.responses import JSONResponse

        @app.middleware("http")
        async def require_token(request, call_next):
            if request.url.path.startswith("/api") and request.method != "OPTIONS":
                given = request.headers.get("x-invest-token", "")
                if not hmac.compare_digest(given.encode(), api_token.encode()):
                    return JSONResponse({"detail": "Missing or wrong access token"}, status_code=401)
            return await call_next(request)

        app.add_middleware(CORSMiddleware, allow_origins=APP_ORIGINS, allow_methods=["*"],
                           allow_headers=["Content-Type", "X-Invest-Token"])
    else:
        # Local mode has no token, so the browser is the only guard. Without these checks a web page you
        # happen to visit could reach this server: by pointing its own domain at 127.0.0.1 (DNS rebinding,
        # which makes it "same-origin"), or with plain cross-site requests such as <img src=.../api/...>.
        from fastapi.responses import JSONResponse

        def _local(host: str) -> bool:
            h = host.strip().lower()
            h = h[1:h.index("]")] if h.startswith("[") and "]" in h else h.rsplit(":", 1)[0] if h.count(":") == 1 else h
            return h in ("127.0.0.1", "localhost", "::1", "testserver")

        @app.middleware("http")
        async def local_only(request, call_next):
            if request.url.path.startswith("/api"):
                origin = request.headers.get("origin")
                if (not _local(request.headers.get("host", ""))
                        or (origin and origin != "null" and not _local(origin.split("://", 1)[-1]))
                        or (origin == "null" and request.method not in ("GET", "HEAD"))
                        or request.headers.get("sec-fetch-site") == "cross-site"):
                    return JSONResponse({"detail": "This server only answers its own page on this computer."}, status_code=403)
            return await call_next(request)
    app.state.db, app.state.portfolio, app.state.reports, app.state.chat = db, pf, reports, runner

    def bad(e: Exception):
        raise HTTPException(400, str(e).strip("'\""))

    async def run(fn, *a, **kw):
        try:
            return await run_in_threadpool(fn, *a, **kw)
        except (ValueError, KeyError) as e:
            bad(e)
        except Exception as e:
            if _is_network(e):      # Yahoo unreachable: a clear 503 the page can show, not a crash and a traceback
                log.warning("%s: data source unreachable: %s", getattr(fn, "__name__", "request"), e)
                raise HTTPException(503, "Yahoo Finance is not answering right now (your connection or a Yahoo outage). "
                                         "This part will load when Yahoo answers again.")
            raise

    # ---------------------------------------------------------------- portfolio
    @app.get("/api/portfolio")
    async def portfolio(force: bool = False):
        return await run(pf.snapshot, force)

    @app.get("/api/history")
    async def history(range: str = "1Y", mode: Literal["actual", "current"] = "actual"):
        from . import ranges
        try:
            start = ranges.start_date(range, RANGES)
        except ValueError as e:
            bad(e)
        return await run(pf.history, start.isoformat(), mode)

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

    @app.delete("/api/holdings/{ticker}")
    async def delete_holding(ticker: str):
        return {"deleted": await run(pf.delete_holding, ticker)}

    @app.get("/api/transactions")
    async def transactions(ticker: Optional[str] = None):
        return pf.transactions(ticker)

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
    async def quotes(tickers: str):
        ts = [t.strip().upper() for t in tickers.split(",") if t.strip()][:50]
        res = await run(cache.get, ts)
        return {t: q.to_dict() for t, q in res.items()}

    # ---------------------------------------------------------------- stock page
    @app.get("/api/stock/{ticker}")
    async def stock_detail(ticker: str):
        from . import stock
        return await run(stock.detail, _ticker(ticker), cache)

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
        try:
            return await run(_sec, whales.fund, cik)
        except KeyError as e:
            raise HTTPException(404, str(e).strip("'\""))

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
        """Once insiders are used, read the holdings' and watchlist's company insiders in the background."""
        from .disclosures import service
        try:
            watched = [r["ticker"] for r in db.all("SELECT ticker FROM watchlist")]
            service.warm([*pf.tickers(), *watched], get_settings(db))
        except Exception as e:                 # a warm-up never breaks the page that started it
            log.info("insiders warm-up did not start: %s", e)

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
    async def insiders_ai_read(body: dict):
        """Have the AI read one scanned report (PC only). Rows appear on the pages when it is done."""
        from .disclosures import service
        try:
            return await run(service.ai_read_report, str(body.get("url") or ""))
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
            c.execute("INSERT OR REPLACE INTO watchlist(ticker, note) VALUES(?, ?)", (t, w.note))
        return {"ticker": t}

    @app.delete("/api/watchlist/{ticker}")
    async def unwatch(ticker: str):
        with db.tx() as c:
            c.execute("DELETE FROM watchlist WHERE ticker=?", (ticker.upper(),))
        return {"ok": True}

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

    # ---------------------------------------------------------------- reports (from the AI advisor)
    @app.get("/api/reports")
    async def list_reports(limit: int = 50, ticker: Optional[str] = None):
        return reports.list(limit, ticker)

    @app.get("/api/reports/{rid}")
    async def get_report(rid: int):
        r = reports.get(rid)
        if not r:
            raise HTTPException(404, "report not found")
        return r

    @app.post("/api/reports")
    async def add_report(r: ReportIn):
        return {"id": await run(reports.add, r.title, r.body, r.kind, r.tickers, r.source)}

    @app.delete("/api/reports/{rid}")
    async def delete_report(rid: int):
        reports.delete(rid)
        return {"ok": True}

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

    @app.get("/api/health")
    async def health():
        return {"ok": True, "provider": provider.name}

    # ---------------------------------------------------------------- web app
    dist = config.web_dist()
    if serve_web and dist.exists():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str):
            f = dist / path
            if path and f.is_file() and dist in f.resolve().parents:
                return FileResponse(f)
            return FileResponse(dist / "index.html")

    return app

