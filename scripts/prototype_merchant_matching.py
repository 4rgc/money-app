#!/usr/bin/env python3
"""Local-only experiment: provisional merchant clusters from descriptions."""
import argparse
import csv
import difflib
import hashlib
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
import unicodedata

MAX_BYTES = 2 * 1024 * 1024
MAX_ROWS = 10_000
MAX_TEXT = 4096
DEFAULT_THRESHOLD = .90
GAP = .06
QUALIFIERS = {
    "purchase", "debit", "credit", "visa", "mastercard", "interac", "pos",
    "online", "payment", "autopay", "autoload", "autoreload", "reload",
}


def normalize(text):
    value = unicodedata.normalize("NFKC", text).casefold()
    value = re.sub(r"(?<=\w)\s*[*]\s*", " ", value)
    value = "".join(c if unicodedata.category(c)[0] in "LMN" else " " for c in value)
    return " ".join(value.split())


def fold_latin_accents(text):
    result = []
    for char in text:
        decomposed = unicodedata.normalize("NFD", char)
        if decomposed != char and decomposed[0].isascii() and decomposed[0].isalpha():
            result.append(decomposed[0])
        else:
            result.append(char)
    return "".join(result)


def merchant_core(text, location=""):
    """Remove generic transaction/branch evidence, retaining meaningful digits."""
    value = unicodedata.normalize("NFKC", text).casefold()
    # Consume typed metadata before the bare hash-number form so cue words
    # (Store/Location/etc.) do not remain in the core.
    value = re.sub(r"\b(?:store|str|location|loc|terminal|term|reference|ref|txn|transaction|no)\s*#?\s*\d+\b", " ", value)
    value = re.sub(r"#\s*\d+\b", " ", value)
    tokens = normalize(fold_latin_accents(value)).split()
    # A terminal long numeric or mixed alphanumeric token is treated as
    # reference-shaped; short unmarked numeric identity remains intact.
    if tokens and (
        (tokens[-1].isdigit() and len(tokens[-1]) >= 6)
        or (len(tokens[-1]) >= 8 and sum(c.isdigit() for c in tokens[-1]) >= 2
            and any(c.isalpha() for c in tokens[-1]))
    ):
        tokens.pop()
    location_tokens = normalize(location).split()
    if location_tokens and len(tokens) > len(location_tokens) and tokens[-len(location_tokens):] == location_tokens:
        tokens = tokens[:-len(location_tokens)]
    while tokens:
        if len(tokens) >= 2 and tokens[-2:] in (["auto", "load"], ["auto", "reload"]):
            tokens = tokens[:-2]
        elif tokens[-1] in QUALIFIERS:
            tokens.pop()
        else:
            break
    return " ".join(tokens)


def edit_insert_delete(a, b):
    """True only for one insertion/deletion, never a one-letter substitution."""
    if len(a) > len(b):
        a, b = b, a
    if len(b) - len(a) != 1:
        return False
    i = j = skips = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            i += 1
            j += 1
        else:
            skips += 1
            j += 1
            if skips > 1:
                return False
    return True


def similarity(a, b):
    if not a or not b:
        return 0.0
    return difflib.SequenceMatcher(None, a, b).ratio()


def create_db(db):
    db.executescript("""
      PRAGMA foreign_keys=ON;
      CREATE TABLE merchants(id INTEGER PRIMARY KEY, anchor TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PROVISIONAL');
      CREATE TABLE descriptions(id INTEGER PRIMARY KEY, original TEXT NOT NULL,
        normalized TEXT NOT NULL, merchant_id INTEGER NOT NULL REFERENCES merchants(id),
        method TEXT NOT NULL, score REAL NOT NULL);
      CREATE INDEX descriptions_normalized ON descriptions(normalized);
    """)


def assign(db, text, threshold=DEFAULT_THRESHOLD, location=""):
    key = normalize(text)
    core = merchant_core(text, location)
    processor_only = bool(re.search(r"\b[^\W_]+\s*\*\s*(?:payment|purchase)?\s*$", text, re.I))
    row = db.execute("SELECT merchant_id FROM descriptions WHERE normalized=? ORDER BY id LIMIT 1", (key,)).fetchone()
    if row:
        db.execute("INSERT INTO descriptions(original,normalized,merchant_id,method,score) VALUES(?,?,?,?,?)",
                   (text, key, row[0], "exact", 1.0))
        return "exact", 1.0, row[0]
    if not core or (processor_only and len(core.split()) == 1):
        db.execute("INSERT INTO merchants(anchor) VALUES(?)", (key,))
        mid = db.execute("SELECT last_insert_rowid()").fetchone()[0]
        db.execute("INSERT INTO descriptions(original,normalized,merchant_id,method,score) VALUES(?,?,?,?,?)",
                   (text, key, mid, "new-provisional", 0.0))
        return "new", 0.0, mid
    # Exact canonical-core equality never discards meaningful numeric tokens.
    canonical_core = core
    candidates = []
    # Compare immutable canonical cores, not aliases, to prevent drift.
    for merchant_id, anchor in db.execute("SELECT id,anchor FROM merchants ORDER BY id"):
        anchor_core = anchor
        ct, at = core.split(), anchor_core.split()
        score = similarity(core, anchor_core)
        evidence = "fuzzy"
        # Exact one-word and multiword canonical cores are valid evidence;
        # different alphabetic tails are never accepted merely for a prefix.
        if core == anchor_core:
            score = 1.0
            evidence = "core"
        elif tuple(re.findall(r"\d+", core)) != tuple(re.findall(r"\d+", anchor_core)):
            # Numeric identity tokens must agree exactly for fuzzy matching.
            # Explicitly extracted branch/reference metadata is already gone.
            score = 0.0
        # Otherwise only one insertion/deletion in one token can be fuzzy.
        elif len(ct) != len(at) or not ct:
            score = 0.0
        else:
            changed = [(x, y) for x, y in zip(ct, at) if x != y]
            if len(changed) != 1 or not edit_insert_delete(*changed[0]):
                score = 0.0
        candidates.append((score, merchant_id, anchor, evidence))
    candidates.sort(key=lambda x: (-x[0], x[2], x[1]))
    if candidates:
        best = candidates[0]
        gap = best[0] - (candidates[1][0] if len(candidates) > 1 else 0)
        if best[0] >= threshold and gap >= GAP:
            db.execute("INSERT INTO descriptions(original,normalized,merchant_id,method,score) VALUES(?,?,?,?,?)",
                       (text, key, best[1], best[3], best[0]))
            return best[3], best[0], best[1]
        if best[0] >= threshold - .07 and gap < GAP:
            db.execute("INSERT INTO merchants(anchor) VALUES(?)", (canonical_core,))
            mid = db.execute("SELECT last_insert_rowid()").fetchone()[0]
            db.execute("INSERT INTO descriptions(original,normalized,merchant_id,method,score) VALUES(?,?,?,?,?)",
                       (text, key, mid, "ambiguous-provisional", best[0]))
            return "ambiguous", best[0], mid
    db.execute("INSERT INTO merchants(anchor) VALUES(?)", (canonical_core,))
    mid = db.execute("SELECT last_insert_rowid()").fetchone()[0]
    db.execute("INSERT INTO descriptions(original,normalized,merchant_id,method,score) VALUES(?,?,?,?,?)",
               (text, key, mid, "new-provisional", 0.0))
    return "new", 0.0, mid


def fixtures():
    # Seed/query pairs, expected outcomes, intentionally public fictional cases.
    return [
        ("T&T Supermarket #038", "T&T Supermarket #032", "MATCH"),
        ("Northstar Cafe, Toronto", "Northstar Café Toronto", "MATCH"),
        ("ＡＢＣ　マート　#００１２", "ABC マート #0099", "MATCH"),
        ("7-Eleven Store #1234", "7 Eleven Store #4321", "MATCH"),
        ("Bright Bean Coffee", "Bright Bean Coffe", "MATCH"),
        ("Tim Hortons Store #1234", "Tim Hortons Location #9876", "MATCH"),
        ("PRESTO Autoload ABC123456789", "PRESTO Autoload XYZ987654321", "MATCH"),
        ("Staples Store #1234", "Staples Store #9876", "MATCH"),
        ("Shoppers Drug Mart #1234", "Shoppers Drug Mart #9876", "MATCH"),
        ("Petro Canada Store #1234", "Petro Canada Store #9876", "MATCH"),
        ("PAYPAL *River Books", "PAYPAL *Maple Foods", "NOMATCH"),
        ("Alpha Coffee", "Alpha Toffee", "NOMATCH"),
        ("FictionalLongBrand 123", "FictionalLongBrand 124", "NOMATCH"),
        ("7-Eleven", "11-Eleven", "NOMATCH"),
        ("Market Harbor Books", "Market Maple Foods", "NOMATCH"),
        ("North Star Books", "North Star Motors", "NOMATCH"),
        ("Cedar Grove Pharmacy", "Cedar Grove Hardware", "NOMATCH"),
        ("Fictional Auto Parts", "Fictional Parts", "NOMATCH"),
        ("Studio 1984", "Studio 1985", "NOMATCH"),
        ("Studio 123", "Studio 1234", "NOMATCH"),
        ("7-Eleven", "17-Eleven", "NOMATCH"),
        ("ガーデン書店", "カーデン書店", "NOMATCH"),
        ("PRESTO PAYMENT", "PRESTO AUTORELOAD", "MATCH"),
        ("STAPLES #0123", "STAPLES #0456", "MATCH"),
        ("STAPLES STORE #0123", "STAPLES STORE #0456", "MATCH"),
    ]


def self_test():
    results = []
    for threshold in (.85, .90, .95):
        false_merges = misses = 0
        outcomes = {"MATCH": 0, "NOMATCH": 0}
        for seed, query, expected in fixtures():
            db = sqlite3.connect(":memory:")
            create_db(db)
            owner = assign(db, seed, threshold)[2]
            _, _, actual_id = assign(db, query, threshold)
            same_merchant = actual_id == owner
            outcomes[expected] += 1
            if expected == "MATCH" and not same_merchant:
                misses += 1
            if expected == "NOMATCH" and same_merchant:
                false_merges += 1
            db.close()
        # Explicitly exercise the ambiguity margin with two independent anchors.
        ambiguity_db = sqlite3.connect(":memory:")
        create_db(ambiguity_db)
        ambiguity_db.executemany("INSERT INTO merchants(anchor) VALUES(?)",
                                 [("fictional harbor book",), ("fictional harbor bookss",)])
        reference_ids = {row[0] for row in ambiguity_db.execute("SELECT id FROM merchants")}
        ambiguous_kind, _, ambiguous_id = assign(ambiguity_db, "Fictional Harbor Books", threshold)
        ambiguity_guard = ambiguous_id not in reference_ids and ambiguous_kind == "ambiguous"
        # A fuzzy alias must not become the next comparison anchor.
        chain_db = sqlite3.connect(":memory:")
        create_db(chain_db)
        anchor_id = assign(chain_db, "Orchid Books", threshold)[2]
        alias_id = assign(chain_db, "Orchid Book", threshold)[2]
        chain_query = assign(chain_db, "Orchid Boon", threshold)[2]
        anchor_guard = alias_id == anchor_id and chain_query != anchor_id
        qualifier_db = sqlite3.connect(":memory:")
        create_db(qualifier_db)
        qualifier_forms = (
            "PRESTO", "PRESTO AUTOLOAD", "PRESTO AUTO LOAD",
            "PRESTO AUTORELOAD", "PRESTO AUTO RELOAD", "PRESTO RELOAD",
            "PRESTO PAYMENT",
        )
        qualifier_ids = [assign(qualifier_db, form, threshold)[2] for form in qualifier_forms]
        qualifier_guard = len(set(qualifier_ids)) == 1
        results.append((threshold, outcomes, false_merges, misses, ambiguity_guard, anchor_guard, qualifier_guard))
        ambiguity_db.close()
        chain_db.close()
        qualifier_db.close()
    return results


def load_csv(path):
    path = Path(path).resolve()
    if path.stat().st_size > MAX_BYTES:
        raise ValueError("CSV exceeds the 2 MB limit.")
    rows = []
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        fields = {name.casefold(): name for name in (reader.fieldnames or [])}
        if len(fields) != len(reader.fieldnames or []):
            raise ValueError("CSV headers are duplicated.")
        if "description" not in fields or "country" not in fields:
            raise ValueError("CSV needs description and country columns.")
        for row in reader:
            if len(rows) >= MAX_ROWS:
                raise ValueError("CSV exceeds the 10,000 row limit.")
            text = row.get(fields["description"], "")
            country = (row.get(fields["country"]) or "").strip().upper()
            if not text or len(text) > MAX_TEXT or country not in ("CA", "JP"):
                raise ValueError("CSV has invalid description or country fields.")
            location = row.get(fields.get("location", ""), "") if "location" in fields else ""
            rows.append((text, country, location))
    return path, rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument("--demo", action="store_true", help="show fictional cases")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--db", type=Path, help="new private SQLite output; never overwritten")
    args = parser.parse_args()
    if args.self_test:
        failed = False
        for threshold, outcomes, false_merges, misses, ambiguity_guard, anchor_guard, qualifier_guard in self_test():
            print(f"synthetic threshold={threshold:.2f} cases={outcomes} false_merges={false_merges} misses={misses} ambiguity_guard={ambiguity_guard} fixed_anchor_guard={anchor_guard} qualifier_catalog_guard={qualifier_guard}")
            failed |= false_merges > 0 or misses > 0 or not ambiguity_guard or not anchor_guard or not qualifier_guard
        return 1 if failed else 0
    if args.demo:
        for seed, query, expected in fixtures():
            demo_db = sqlite3.connect(":memory:")
            create_db(demo_db)
            seed_id = assign(demo_db, seed)[2]
            kind, score, query_id = assign(demo_db, query)
            print(f"fictional seed={seed!r} query={query!r} method={kind} score={score:.3f} same_identity={query_id == seed_id} expected={expected}")
            demo_db.close()
        return 0
    if not args.input:
        parser.error("provide --input or --self-test/--demo")
    source = args.input.resolve()
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    source, rows = load_csv(args.input)
    outpath = args.db.resolve() if args.db else None
    if outpath and (outpath.exists() or outpath == source):
        raise ValueError("Database output must be a new path distinct from input.")
    if outpath:
        outpath.parent.mkdir(parents=True, exist_ok=True)
    if outpath:
        fd = os.open(outpath, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600)
        os.close(fd)
    db = sqlite3.connect(":memory:" if not outpath else str(outpath))
    create_db(db)
    counts = {}
    started = time.monotonic()
    raw_distinct = len({text for text, _, _ in rows})
    assigned_ids = []
    for text, country, location in rows:
        # Country is carried as evidence in the report, not used to force identity.
        kind, _, merchant_id = assign(db, text, location=location)
        counts[kind] = counts.get(kind, 0) + 1
        assigned_ids.append(merchant_id)
    groups = db.execute("SELECT count(*) FROM merchants").fetchone()[0]
    distinct = db.execute("SELECT count(DISTINCT normalized) FROM descriptions").fetchone()[0]
    elapsed = time.monotonic() - started
    db.commit()
    if outpath:
        db.close()
        db = sqlite3.connect(outpath.as_uri() + "?mode=ro", uri=True)
    persisted = (db.execute("SELECT count(*) FROM merchants").fetchone()[0],
                 db.execute("SELECT count(*) FROM descriptions").fetchone()[0])
    if persisted != (groups, len(rows)):
        raise RuntimeError("Scratch database verification failed.")
    unchanged = source_hash == hashlib.sha256(source.read_bytes()).hexdigest()
    if not unchanged:
        raise ValueError("Source changed during matching; results were not reported.")
    print(f"rows={len(rows)} raw_distinct={raw_distinct} normalized_distinct={distinct} provisional_groups={groups}")
    print(f"method_counts={counts} (exact=normalized-key hit; core=canonical-core equality; fuzzy=restricted edit match) threshold={DEFAULT_THRESHOLD:.2f} elapsed_seconds={elapsed:.3f}")
    print(f"verified_merchants={persisted[0]} verified_descriptions={persisted[1]} source_unchanged={unchanged}")
    family_filters = {
        "Tim Hortons": ("tim hortons", "timhorton"),
        "PRESTO": ("presto",),
        "Staples": ("staples",),
        "Shoppers": ("shoppers",),
        "Petro Canada": ("petro canada", "petrocanada"),
    }
    for label, terms in family_filters.items():
        indexes = [i for i, (text, _, _) in enumerate(rows)
                   if any(term in text.casefold() for term in terms)]
        print(f"analysis_only_family={label!r} rows={len(indexes)} raw_distinct={len({rows[i][0] for i in indexes})} provisional_groups={len({assigned_ids[i] for i in indexes})}")
    print("Identity clusters are provisional; evidence scores are not calibrated confidence. Categories are not propagated.")
    db.close()
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, sqlite3.Error):
        print("POC failed; input details were not printed.", file=sys.stderr)
        raise SystemExit(2)
