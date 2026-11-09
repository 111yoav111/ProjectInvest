"""Optional FastAPI router (pip install "pattern-engine[api]").

Mount it inside your existing FastAPI app:

    from fastapi import FastAPI
    from pattern_engine import get_service
    from pattern_engine.api import create_router

    app = FastAPI()
    svc = get_service(data_path="data/us_stocks")
    app.include_router(create_router(svc), prefix="/patterns")
    app.add_event_handler("startup", svc.start)          # load before the first request

Endpoints:
  POST /patterns/search   full result (with chart paths) for UIs
  POST /patterns/summary  compact result for AI agents
  POST /patterns/reload   rebuild from fresh data without downtime
  GET  /patterns/health
"""
from __future__ import annotations

from typing import Union

from pydantic import BaseModel, Field


class SearchRequest(BaseModel):
    ticker: str
    start: str
    end: str
    universe: Union[str, list[str]] = "all"
    top_k: int = Field(10, ge=1, le=50)
    horizons: list[Union[int, str]] = ["1m", "3m", "6m", "1y"]
    warps: list[float] = [0.8, 1.0, 1.25]
    amplitude_tolerance: float = Field(2.0, ge=1.0)
    max_per_event: int = Field(2, ge=1)
    min_correlation: float = 0.0
    include_paths: bool = True
    exact: bool = False


def create_router(service):
    """service: a PatternService (recommended) or a PatternEngine."""
    from fastapi import APIRouter, HTTPException
    from fastapi.concurrency import run_in_threadpool

    from .engine import PatternEngine
    from .service import PatternService

    if isinstance(service, PatternEngine):
        eng, service = service, PatternService()
        service._engine = eng

    router = APIRouter()

    async def _call(fn, req: SearchRequest):
        try:
            # Kernels release the GIL, so the thread pool runs searches in parallel.
            return await run_in_threadpool(fn, **req.model_dump())
        except (KeyError, ValueError) as e:
            raise HTTPException(status_code=400, detail=str(e).strip("'\""))

    @router.post("/search")
    async def search(req: SearchRequest):
        return await _call(service.search, req)

    @router.post("/summary")
    async def summary(req: SearchRequest):
        return await _call(service.summary, req)

    @router.post("/reload")
    async def reload():
        await run_in_threadpool(service.reload)
        return service.info()

    @router.get("/health")
    def health():
        return service.info()

    return router
