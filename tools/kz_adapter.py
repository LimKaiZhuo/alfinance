"""Fictional SQLite projection adapter. No KZ filesystem access or network client.

Read the contract in docs/kz-adapter.md. The two inputs are isolated, in-memory,
synthetic projections only. No connection to a legacy schema is implemented.
"""
from collections import Counter
from contextlib import contextmanager
from datetime import date, timedelta
from dataclasses import dataclass
from decimal import Decimal, localcontext
from hashlib import sha256
import json
import re
import sqlite3

MAX_BYTES = 2 * 1024 * 1024
LIMIT = 10**12
PARSER = "uob-coordinate-v1.1"


class Rejected(ValueError):
    """Only fixed diagnostic codes may cross the adapter boundary."""


def require(condition, code):
    if not condition:
        raise Rejected(code)


def day(value):
    require(isinstance(value, str) and re.fullmatch(r"20\d\d-\d\d-\d\d", value, re.ASCII), "date")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise Rejected("date") from None


def cents(*values):
    require(all(type(n) is int and abs(n) < LIMIT for n in values), "integer-cents")


def exact(value):
    require(isinstance(value, str) and re.fullmatch(
        r"-?(?:0|[1-9][0-9]{0,10})(?:\.[0-9]{1,12})?", value), "precision")
    return Decimal(value)


def valid_key(value):
    return isinstance(value, str) and 0 < len(value) <= 256 and value == value.strip()


def identity(statement, fingerprint):
    require(valid_key(statement) and valid_key(fingerprint), "identity")
    pair = json.dumps([statement, fingerprint], ensure_ascii=True, separators=(",", ":"))
    return sha256(pair.encode("ascii")).hexdigest()


def aliases(db, table, pattern):
    # All table names are constants chosen by this module.
    mapping = {}
    used = set()
    for key, code in db.execute(f"SELECT local_key, alias FROM {table}"):
        require(valid_key(key) and key not in mapping and
                isinstance(code, str) and re.fullmatch(pattern, code) and code not in used, "alias-map")
        mapping[key] = code
        used.add(code)
    return mapping


@contextmanager
def view(db, role):
    # A real source reader must be designed and authorized separately. Even an
    # isolated disk database is outside this fixture-only interface.
    require(not db.in_transaction and db.row_factory is None, "connection")
    require(db.execute("PRAGMA database_list").fetchall() == [(0, "main", "")], "memory-only")
    db.execute("PRAGMA query_only=ON")
    db.row_factory = sqlite3.Row
    try:
        db.execute("BEGIN")
        meta = db.execute("SELECT profile, role, cut, as_of, expected_accounts FROM fixture_meta").fetchall()
        require(len(meta) == 1 and meta[0]["profile"] == "fictional-v1" and
                meta[0]["role"] == role and valid_key(meta[0]["cut"]) and
                type(meta[0]["expected_accounts"]) is int, "fixture-profile")
        yield meta[0]
    finally:
        db.rollback()
        db.row_factory = None


def rows_of_statement(db, s, account, purposes, statuses, seen):
    key = s["sid"]
    # Aggregate controls are queried independently of the lineage join below.
    controls = db.execute("""
        SELECT count(*), coalesce(sum(max(amount,0)),0), coalesce(sum(max(-amount,0)),0)
        FROM fixture_canonical WHERE sid=?
    """, (key,)).fetchone()
    require(tuple(controls) == (s["row_count"], s["credits"], s["debits"]), "source-controls")
    rows = db.execute("""
        SELECT e.seq, e.fingerprint, e.resolved, e.running, e.amount AS original,
               c.booking_day, c.amount, c.status_key, c.purpose_key, c.approved,
               c.source_fingerprint, e.expected_booking_day
        FROM fixture_extracted e
        JOIN fixture_lineage l ON e.eid=l.eid
        JOIN fixture_canonical c ON l.cid=c.cid
        WHERE e.sid=? AND c.sid=e.sid ORDER BY e.seq
    """, (key,))
    running = s["opening"]
    count = 0
    for row in rows:
        count += 1
        require(row["seq"] == count and row["resolved"] == 1, "extraction")
        require(row["source_fingerprint"] == row["fingerprint"] and
                row["booking_day"] == row["expected_booking_day"], "source-link")
        amount = row["amount"]
        cents(amount, row["running"], row["original"])
        running += amount
        require(row["original"] == amount and running == row["running"], "running-balance")
        require(day(s["start_day"]) <= day(row["booking_day"]) <= day(s["end_day"]), "booking-window")
        token = identity(key, row["fingerprint"])
        require(token not in seen, "duplicate-source")
        seen.add(token)
        status, permitted = statuses.get(row["status_key"], (None, None))
        require(status and type(row["approved"]) is int and row["approved"] in (0, 1)
                and row["approved"] == permitted, "review-state")
        if row["approved"]:
            category = purposes.get(row["purpose_key"])
            require(category, "accepted-purpose")
        else:
            require(row["purpose_key"] is None, "unapproved-purpose")
            category = "Unclassified"
        yield dict(sourceKey=token, alias=account, date=row["booking_day"],
                   amount=amount, category=category, status=status)
    require(count == s["row_count"] and running == s["closing"], "closing-balance")


def ledger(db, cutoff, expected):
    accounts = aliases(db, "fixture_accounts", r"A(?:0[1-9]|[1-9][0-9])")
    purposes = aliases(db, "fixture_purposes", r"C[0-9]{3}")
    codes = aliases(db, "fixture_statuses", r"R[0-9]{2}")
    statuses = {key:(codes[key], permitted) for key, permitted in db.execute(
        "SELECT local_key, allows_purpose FROM fixture_statuses")}
    require(0 < expected == len(accounts) <= 99, "account-coverage")
    # A bijection is mandatory. Counts alone cannot detect a simultaneous split
    # and merge or an orphan behind an inner join.
    for table, column in [("fixture_extracted", "eid"), ("fixture_canonical", "cid")]:
        invalid = db.execute(f"""
            SELECT 1 FROM {table} r LEFT JOIN fixture_lineage l ON r.{column}=l.{column}
            GROUP BY r.{column} HAVING count(l.{column}) != 1 LIMIT 1
        """).fetchone()
        require(invalid is None, "structural-edit")
    require(db.execute("""
        SELECT 1 FROM fixture_lineage l
        LEFT JOIN fixture_extracted e ON l.eid=e.eid
        LEFT JOIN fixture_canonical c ON l.cid=c.cid
        LEFT JOIN fixture_statements s ON c.sid=s.sid
        WHERE e.eid IS NULL OR c.cid IS NULL OR s.sid IS NULL OR e.sid IS NOT c.sid LIMIT 1
    """).fetchone() is None, "orphan-source")
    require({r[0] for r in db.execute("SELECT DISTINCT account_key FROM fixture_statements")} ==
            set(accounts), "unmapped-account")
    windows = {r["account_key"]: r for r in db.execute("SELECT * FROM fixture_windows")}
    require(set(windows) == set(accounts), "window-coverage")
    summaries, output, seen = [], [], set()
    used_bytes = 0
    for local, alias in sorted(accounts.items(), key=lambda pair: pair[1]):
        first, previous, balance = None, None, None
        declared = Counter()
        observed = Counter()
        for s in db.execute("SELECT * FROM fixture_statements WHERE account_key=? ORDER BY start_day", (local,)):
            require(valid_key(s["sid"]), "statement-identity")
            require(s["parser"] == PARSER and s["provenance_verified"] == 1 and
                    s["product"] == "deposit" and s["currency"] == "SGD", "source-scope")
            require(s["complete"] == 1 and s["stored_ok"] == 1 and s["delta"] == 0, "reconciliation")
            start, end = day(s["start_day"]), day(s["end_day"])
            require(start <= end <= cutoff, "statement-window")
            cents(s["opening"], s["closing"], s["credits"], s["debits"], s["row_count"], s["delta"])
            require(s["credits"] >= 0 and s["debits"] >= 0 and s["row_count"] >= 0 and
                    s["opening"] + s["credits"] - s["debits"] == s["closing"], "statement-arithmetic")
            if previous is not None:
                require(previous + timedelta(days=1) == start and balance == s["opening"], "adjacency")
            else:
                require(day(windows[local]["first_day"]) == start, "partial-window")
                first = s["opening"]
            previous, balance = end, s["closing"]
            declared.update({k:s[k] for k in ("row_count","credits","debits")})
            for r in rows_of_statement(db, s, alias, purposes, statuses, seen):
                used_bytes += len(json.dumps(r, separators=(",", ":"))) + 1
                require(used_bytes <= MAX_BYTES, "size-cap")
                output.append(r)
                label = (r["category"],r["status"])
                observed[label, "count"] += 1
                observed[label, "net"] += r["amount"]
        require(day(windows[local]["last_day"]) == previous, "partial-window")
        labels = []
        calculated = Counter()
        for label in db.execute("""
            SELECT coalesce(p.alias,'Unclassified') category, t.alias status, count(*) n, sum(c.amount) net
            FROM fixture_canonical c JOIN fixture_statements s ON s.sid=c.sid
            LEFT JOIN fixture_purposes p ON p.local_key=c.purpose_key AND c.approved=1
            JOIN fixture_statuses t ON t.local_key=c.status_key
            WHERE s.account_key=? GROUP BY 1,2 ORDER BY 1,2
        """, (local,)):
            pair = label["category"],label["status"]
            cents(label["net"])
            calculated[pair,"count"] = label["n"]
            calculated[pair,"net"] = label["net"]
            labels.append(dict(category=pair[0],status=pair[1],count=label["n"],net=label["net"]))
        require(calculated == observed, "category-controls")
        cents(*declared.values())
        summaries.append(dict(bank="UOB", alias=alias, currency="SGD", opening=first, closing=balance,
                              coverageStart=windows[local]["first_day"], coverageEnd=windows[local]["last_day"],
                              count=declared["row_count"], credits=declared["credits"],
                              debits=declared["debits"], categories=labels))
    return summaries, output


def portfolio(db, cutoff, expected):
    instruments = aliases(db, "fixture_instruments", r"S[0-9]{3}")
    positions, totals, brokers = [], [], set()
    releases = db.execute("SELECT * FROM fixture_releases ORDER BY broker").fetchall()
    require(len(releases) == expected and 0 <= expected <= 2, "release-coverage")
    require(db.execute("""
        SELECT 1 FROM fixture_holdings h LEFT JOIN fixture_releases r ON r.local_key=h.local_key
        WHERE r.local_key IS NULL LIMIT 1
    """).fetchone() is None, "orphan-holding")
    # Each v1 release has one independently reconciled native currency. Do not
    # invent FX or split a base-currency NAV across holdings currencies.
    for r in releases:
        require(valid_key(r["local_key"]), "release-identity")
        broker, currency, stamp = r["broker"], r["currency"], r["through_day"]
        require(broker in ("IBKR", "Tiger") and broker not in brokers, "broker-collision")
        brokers.add(broker)
        require(all(r[field] == 1 for field in ("schema_ok", "active", "finalized", "attested",
                                                  "complete", "terminal_nav")), "release-unverified")
        require(day(stamp) <= cutoff and all(r[k] == stamp for k in
                ("snapshot_day","nav_day","cash_day")), "release-date")
        require(currency in ("SGD","USD","HKD","GBP","EUR") and
                r["cash_currency"] == r["nav_currency"] == currency, "mixed-currency")
        require(exact(r["liabilities"]) == exact(r["accruals"]) == 0 and
                exact(r["cash"]) >= 0 and exact(r["nav"]) >= 0, "unsupported-components")
        group = dict(broker=broker,date=stamp,currency=currency)
        total, included = Decimal(0), set()
        for h in db.execute("""
            SELECT h.instrument_key,h.day,h.valuation_day,h.currency,h.replayed,h.reported,
                   h.market_value,h.valued,h.fresh
            FROM fixture_holdings h LEFT JOIN fixture_instruments i ON i.local_key=h.instrument_key
            WHERE h.local_key=? ORDER BY i.alias
        """, (r["local_key"],)):
            alias = instruments.get(h["instrument_key"])
            require(alias and alias not in included, "instrument-identity")
            require(h["day"] == h["valuation_day"] == stamp and h["valued"] == h["fresh"] == 1,
                    "stale-valuation")
            require(h["currency"] == currency, "mixed-currency")
            require(exact(h["replayed"]) == exact(h["reported"]) > 0, "quantity-mismatch")
            value = exact(h["market_value"])
            require(value >= 0, "liability")
            total += value
            included.add(alias)
            positions.append(dict(**group,instrument=alias,units=h["reported"],value=h["market_value"]))
        require(len(included) == r["expected_holdings"] and total == exact(r["holdings_value"]),
                "holding-controls")
        require(total + exact(r["cash"]) == exact(r["nav"]), "nav-reconciliation")
        totals.append(dict(**group,count=len(included),value=r["holdings_value"],
                           cash=r["cash"],nav=r["nav"],released=True))
    return positions, totals


@dataclass(frozen=True)
class Controls:
    """Pinned independently by the fixture producer, never inferred at export."""
    cut: str
    as_of: str
    mapping_digest: str
    release_digest: str
    finance_digest: str


def digest_records(records):
    # Each list is in the contract's stable order. Only internal comparisons use
    # these digests. They are not included in a packet or exposed as diagnostics.
    digest = sha256()
    for label, rows in records:
        digest.update((label+"\n").encode("ascii"))
        for row in rows:
            item = json.dumps(list(row), ensure_ascii=True, separators=(",", ":"))
            digest.update((item+"\n").encode("ascii"))
    return digest.hexdigest()


def mapping_digest(f, i):
    return digest_records([
        ("accounts", f.execute("SELECT local_key,alias FROM fixture_accounts ORDER BY local_key")),
        ("windows", f.execute("SELECT account_key,first_day,last_day FROM fixture_windows ORDER BY account_key")),
        ("purposes", f.execute("SELECT local_key,alias FROM fixture_purposes ORDER BY local_key")),
        ("statuses", f.execute("SELECT local_key,alias,allows_purpose FROM fixture_statuses ORDER BY local_key")),
        ("instruments", i.execute("SELECT local_key,alias FROM fixture_instruments ORDER BY local_key")),
    ])


def finance_digest(db):
    # Bind each reviewed decision to its original statement and fingerprint.
    # Ignore temporary projection row numbers, free text and predictions.
    return digest_records([
        ("statements", db.execute("""
            SELECT sid,account_key,parser,product,currency,start_day,end_day,
                   opening,closing,row_count,credits,debits,stored_ok,delta
            FROM fixture_statements ORDER BY sid
        """)),
        ("sources", db.execute("""
            SELECT sid,seq,fingerprint,amount,running,expected_booking_day
            FROM fixture_extracted ORDER BY sid,seq
        """)),
        ("decisions", db.execute("""
            SELECT sid,source_fingerprint,booking_day,amount,purpose_key,approved,status_key
            FROM fixture_canonical ORDER BY sid,source_fingerprint
        """)),
    ])


def release_digest(db):
    return digest_records([
        ("releases", db.execute("""
            SELECT local_key,broker,through_day,snapshot_day,nav_day,cash_day,currency,cash_currency,
                   nav_currency,expected_holdings,holdings_value,cash,nav,liabilities,accruals
            FROM fixture_releases ORDER BY local_key
        """)),
        ("holdings", db.execute("""
            SELECT local_key,instrument_key,day,valuation_day,currency,reported,market_value
            FROM fixture_holdings ORDER BY local_key,instrument_key
        """)),
    ])


def project(finance, investments, controls):
    """Return validated CLI input bytes in memory, never print or log the packet."""
    try:
        with view(finance, "finance") as f, view(investments, "investments") as i, localcontext() as ctx:
            ctx.prec = 50
            require(isinstance(controls, Controls) and f["cut"] == i["cut"] == controls.cut
                    and f["as_of"] == i["as_of"] == controls.as_of, "snapshot-cut")
            cutoff = day(f["as_of"])
            accounts, rows = ledger(finance, cutoff, f["expected_accounts"])
            holdings, totals = portfolio(investments, cutoff, i["expected_accounts"])
            require(mapping_digest(finance, investments) == controls.mapping_digest, "mapping-control")
            require(finance_digest(finance) == controls.finance_digest, "finance-control")
            require(release_digest(investments) == controls.release_digest, "release-control")
            packet = dict(schema=2, asOf=f["as_of"], accounts=accounts, rows=rows,
                          positions=holdings, positionTotals=totals)
            payload = json.dumps(packet, ensure_ascii=True, separators=(",", ":")).encode("ascii")
            require(len(payload) <= MAX_BYTES, "size-cap")
            return payload
    except Rejected:
        raise
    except (ValueError, TypeError, IndexError, ArithmeticError, sqlite3.Error):
        raise Rejected("fixture-contract") from None
