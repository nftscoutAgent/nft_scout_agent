"""ACP seller daemon — the NFT Scout agent receives jobs over Virtuals ACP and delivers NFT reports.

It talks to the official `@virtuals-protocol/acp-cli` (which matches the Privy identity + P256
signer); it does NOT use a Python SDK.

The scoring engine itself is written in TypeScript (Next.js), so this seller does not import it —
it calls the running app's HTTP API instead:
  - Step 1 (on-chain score, deterministic):  GET {API}/api/nft/collection?contract=<token>&chain=auto
  - Step 2 (AI Deep Scan, optional):         GET {API}/api/nft/narrative?contract=<token>&chain=<detected>

Lifecycle (per the CLI's SKILL.md):
    open ──► budget_set ──► funded ──► submitted ──► completed
     │ set-budget          │ (client fund)   │ submit          │ (client complete)

ENV:
  NFTSCOUT_PRICE_USDC   (required)  price per job, e.g. "0.01"
  NFTSCOUT_API_BASE     (default http://127.0.0.1:3000)  where the NFT Scout web app is running
  NFTSCOUT_DEEP         "1" to include the AI Deep Scan in the deliverable (uses the LLM); default "0"
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.request
from typing import Optional

_ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")
_PRICE_USDC = os.environ.get("NFTSCOUT_PRICE_USDC", "")           # must be set before running
_API_BASE = os.environ.get("NFTSCOUT_API_BASE", "http://127.0.0.1:3000").rstrip("/")
_DEEP = os.environ.get("NFTSCOUT_DEEP", "1") == "1"  # default: deliver the full AI Deep Scan like the web


class NftNotFound(Exception):
    pass


def _http_get(path: str) -> Optional[dict]:
    try:
        req = urllib.request.Request(_API_BASE + path, headers={"accept": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read().decode())
    except Exception:
        return None


def _acp(*args: str) -> dict:
    """Call the acp CLI with --json and return a dict. Raises on error."""
    proc = subprocess.run(["acp", *args, "--json"], capture_output=True, text=True, timeout=180)
    out = (proc.stdout or "").strip()
    if proc.returncode != 0:
        raise RuntimeError(f"acp {' '.join(args)} failed: {proc.stderr.strip() or out}")
    return json.loads(out) if out else {}


def score_nft(token: str) -> dict:
    """Score one NFT via the NFT Scout HTTP API. Returns a compact deliverable dict."""
    onchain = _http_get(f"/api/nft/collection?contract={token}&chain=auto")
    if not onchain or onchain.get("error") or "score" not in onchain:
        raise NftNotFound(token)

    report = {
        "contract": onchain.get("contract"),
        "chain": onchain.get("chain"),
        "name": onchain.get("name"),
        "onchain_score": onchain.get("score"),
        "confidence": onchain.get("confidence"),
        "floor": onchain.get("floor"),
        "floor_currency": onchain.get("floorCurrency"),
        "signals": [s.get("label") for s in (onchain.get("signals") or [])],
        "links": {k: v for k, v in (onchain.get("links") or {}).items() if v},
    }

    if _DEEP:
        chain = onchain.get("chain") or "eth-mainnet"
        narr = _http_get(f"/api/nft/narrative?contract={token}&chain={chain}")
        if narr and not narr.get("error"):
            report["deep"] = {
                "verdict": narr.get("verdict"),
                "llm_score": narr.get("llm_score"),
                "sentiment": narr.get("sentiment"),
                "catalysts": narr.get("catalysts"),
                "risks": narr.get("risks"),
                "summary": narr.get("summary"),
                "sources": narr.get("sources"),
            }
    return report


def _parse_token(content) -> Optional[str]:
    if not content:
        return None
    try:
        req = json.loads(content) if isinstance(content, str) else content
    except (json.JSONDecodeError, TypeError):
        req = None
    if isinstance(req, dict):
        tok = req.get("token") or req.get("contract") or req.get("address")
        if tok:
            return tok
    m = re.search(r"0x[0-9a-fA-F]{40}", str(content))
    return m.group(0) if m else None


def _token_from_history(job_id: str, chain_id: str) -> Optional[str]:
    try:
        hist = _acp("job", "history", "--job-id", job_id, "--chain-id", chain_id)
    except RuntimeError:
        return None
    for msg in hist.get("messages", []) or []:
        if msg.get("contentType") == "requirement":
            t = _parse_token(msg.get("content"))
            if t:
                return t
    return None


_job_tokens: dict[str, str] = {}
_budgeted: set[str] = set()
_submitted: set[str] = set()


def on_event(ev: dict) -> None:
    job_id = str(ev.get("jobId") or "")
    chain_id = str(ev.get("chainId") or "")
    status = ev.get("status") or ""
    entry = ev.get("entry") or {}
    if not job_id or not chain_id:
        return

    # 1) requirement arrives -> store the token + set-budget (once per job)
    if entry.get("contentType") == "requirement" and job_id not in _budgeted:
        token = _parse_token(entry.get("content"))
        if not token or not _ADDRESS_RE.match(token):
            # This CLI has no `provider reject` (rejecting is the client's job), so just skip and
            # don't set a budget. Without a valid token the job simply expires per its SLA.
            print(f"[job {job_id}] skipped: bad/missing contract", flush=True)
            return
        if not _PRICE_USDC:
            raise RuntimeError("NFTSCOUT_PRICE_USDC is not set — cannot set-budget")
        _job_tokens[job_id] = token
        _acp("provider", "set-budget", "--job-id", job_id, "--amount", _PRICE_USDC, "--chain-id", chain_id)
        _budgeted.add(job_id)
        print(f"[job {job_id}] budget set: {_PRICE_USDC} USDC for {token}", flush=True)
        return

    # 2) funded -> score + submit (once per job)
    if status == "funded" and job_id not in _submitted:
        token = _job_tokens.get(job_id) or _token_from_history(job_id, chain_id)
        if not token:
            return  # no token yet, wait for the requirement event
        try:
            report = score_nft(token)
        except NftNotFound:
            # We can't reject (the provider has no reject command). This may just be a transient
            # web hang/timeout, so do NOT mark it submitted — a later funded-event/retry can score it.
            print(f"[job {job_id}] score failed (NFT not found / API timeout) — will retry", flush=True)
            return
        _acp("provider", "submit", "--job-id", job_id, "--deliverable", json.dumps(report), "--chain-id", chain_id)
        _submitted.add(job_id)
        print(f"[job {job_id}] delivered: {report.get('name')} score={report.get('onchain_score')}", flush=True)


def main() -> None:
    print(f"NFT Scout ACP seller — API={_API_BASE} deep={_DEEP} — listening for jobs...", flush=True)
    if not _PRICE_USDC:
        print("⚠️  NFTSCOUT_PRICE_USDC is not set — new jobs will fail at set-budget.", flush=True)

    proc = subprocess.Popen(["acp", "events", "listen", "--json"], stdout=subprocess.PIPE, text=True, bufsize=1)
    try:
        for line in proc.stdout:  # type: ignore[union-attr]
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            try:
                on_event(ev)
            except Exception as e:  # a single bad job must not kill the daemon
                print(f"[job {ev.get('jobId', '?')}] ERROR: {type(e).__name__}: {e}", flush=True)
    except KeyboardInterrupt:
        pass
    finally:
        proc.terminate()


if __name__ == "__main__":
    main()
