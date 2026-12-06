#!/usr/bin/env python3
"""Split a CSV into Canada, Japan, neither, and review files using a local model."""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen


SYSTEM_PROMPT = (
    "You are a careful decision assistant. Use the state and decision schema in the user "
    "message to make the requested decisions. For every field, choose exactly one answer "
    "symbol (e.g. A, B, C, ...) from its listed options and return one valid JSON object "
    "mapping each field name to its chosen symbol. Use the field names and symbols exactly "
    "as given. Do not include explanations, Markdown, or extra text."
)

CHOICES = {"A": "canada", "B": "japan", "C": "neither", "D": "unknown"}
CALIBRATION_TEMPERATURE = 1.9924182353655278
DEFAULT_THRESHOLD = 0.60

AUTO_TEXT_COLUMNS = (
    "transaction_description",
    "description",
    "sub_description",
    "subdescription",
    "merchant",
    "merchant_name",
    "payee",
    "merchant_location",
    "location",
    "city",
    "country",
    "notes",
)

AUTO_LOCATION_COLUMNS = {
    "sub_description",
    "subdescription",
    "merchant_location",
    "location",
    "city",
    "country",
}

DERIVED_COLUMNS = (
    "region_decision",
    "region_status",
    "region_evidence",
    "region_confidence",
    "region_probability_canada",
    "region_probability_japan",
    "region_probability_neither",
    "region_probability_unknown",
    "region_model",
)

class ModelResponseError(RuntimeError):
    """The local model did not provide a complete candidate distribution."""


def normalized_header(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", value.casefold()).strip("_")


def resolve_text_columns(fieldnames: list[str], requested: list[str] | None) -> list[str]:
    by_normalized = {}
    for field in fieldnames:
        key = normalized_header(field)
        if key in by_normalized:
            raise ValueError(f"Column names are ambiguous after normalization: {field!r}.")
        by_normalized[key] = field

    if requested:
        result = []
        for field in requested:
            actual = field if field in fieldnames else by_normalized.get(normalized_header(field))
            if actual is None:
                raise ValueError(
                    f"Text column {field!r} was not found. Available: {', '.join(fieldnames)}"
                )
            if actual not in result:
                result.append(actual)
        return result

    result = [by_normalized[name] for name in AUTO_TEXT_COLUMNS if name in by_normalized]
    if not result:
        raise ValueError(
            "No description or location column was detected. Pass --text-column for each "
            f"column to use. Available: {', '.join(fieldnames)}"
        )
    return result


def validate_endpoint(endpoint: str) -> None:
    parsed = urlparse(endpoint)
    if parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("The decision-model endpoint must be an HTTP loopback address.")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("The decision-model endpoint must not contain credentials or parameters.")


def build_prompt(evidence: dict[str, str]) -> str:
    state = json.dumps(evidence, ensure_ascii=False, indent=2)
    user = f"""Return one answer for every field using the supplied answer symbols.

## State
{state}
## Decision schema
region: Determine where the transaction's purchase took place from all supplied evidence. Classify actual purchase or
    merchant location, not the merchant's origin, brand identity, or country of incorporation.
    Evidence priority: an explicit city, province, country, or other location in a location-like field (including
    Location, Merchant Location, City, Country, or Sub Description) is strong evidence, even when the merchant is
    unfamiliar or its name is romanized. Follow that location unless other supplied location evidence conflicts.
    If equally explicit location fields disagree, choose unknown; do not arbitrarily prefer one conflicting location.
    Japanese place names may be romanized in different systems. For a recognizable place name, spelling variants can
    represent the same sounds, including si/shi, sya/sha, zya/ja, tyo/cho, ti/chi, and tu/tsu. Japanese ward names
    commonly use the suffix -ku (ward), which may be attached or hyphenated, as in Nakano-ku or Nakanoku. Use these
    patterns to interpret a name only when you can identify the underlying city or ward as Japanese. The suffix alone
    is not evidence for Japan; if you cannot identify the underlying place, choose unknown.
    Payment annotations such as "(Apple Pay)", "(Google Pay)", and "(Samsung Pay)" describe payment method, not place.
    Do not let a payment annotation weaken a nearby explicit location. A merchant name alone is not a location: for
    example, "Tokyo Sushi" without a separate location does not establish Japan. A recognizable local chain can count
    only when its identity is genuinely distinctive of a country, not merely because a global brand originated there.
    A = canada: Evidence supports a purchase location in Canada, including cities/provinces such as Toronto or Ontario.
    B = japan: Evidence supports a purchase location in Japan, including cities/prefectures such as Tokyo or Osaka.
    C = neither: Positive evidence places the purchase in a country other than Canada or Japan; lack of evidence for
    Canada or Japan is not evidence for neither.
    D = unknown: Location evidence is absent, ambiguous, or conflicting.

Examples (merchant names are fictional):
    {{"Description": "Kumo Atelier 41", "Sub Description": "Tokyo (Apple Pay)"}} -> B (japan)
    {{"Description": "Northstar Kiosk 8", "Location": "Toronto, Ontario"}} -> A (canada)
    {{"Description": "Atelier Rivage", "Location": "Paris, France"}} -> C (neither)
    {{"Description": "Tokyo Sushi"}} -> D (unknown)
    {{"Description": "Tokyo Sushi", "Location": "Toronto, Ontario"}} -> A (canada)
    {{"Description": "Kumo Atelier 41", "Location": "Tokyo, Japan", "Sub Description": "Toronto, Ontario"}} -> D (unknown)
    {{"Description": "Northstar Laundry 3", "Sub Description": "Nakanoku"}} -> B (japan)
    {{"Description": "Northstar Laundry 3", "Sub Description": "Frogsparku"}} -> D (unknown)
"""
    return (
        f"<|im_start|>system\n{SYSTEM_PROMPT}<|im_end|>\n"
        f"<|im_start|>user\n{user}<|im_end|>\n"
        '<|im_start|>assistant\n<think>\n\n</think>\n\n{\n    "region": "'
    )


def request_probabilities(
    endpoint: str,
    model: str,
    evidence: dict[str, str],
    *,
    timeout: float,
    retries: int,
) -> dict[str, float]:
    payload = json.dumps(
        {
            "model": model,
            "prompt": build_prompt(evidence),
            "max_tokens": 1,
            "temperature": 1,
            "top_k": 0,
            "top_p": 1,
            "min_p": 0,
            "n_probs": 32,
            "post_sampling_probs": False,
            "cache_prompt": False,
            "stream": False,
        }
    ).encode()
    request = Request(endpoint, data=payload, headers={"Content-Type": "application/json"})

    response_body = None
    for attempt in range(retries + 1):
        try:
            with urlopen(request, timeout=timeout) as response:
                response_body = response.read()
            break
        except HTTPError as error:
            if error.code not in {502, 503, 504} or attempt == retries:
                raise RuntimeError(f"Local model request failed with HTTP {error.code}.") from error
        except (TimeoutError, URLError) as error:
            if attempt == retries:
                raise RuntimeError(
                    f"Cannot reach the local decision model at {endpoint}; "
                    "check that llama-swap is running and the endpoint is correct."
                ) from error
        time.sleep(2**attempt)

    try:
        result = json.loads(response_body)
        candidates = result["choices"][0]["logprobs"]["content"][0]["top_logprobs"]
    except (KeyError, IndexError, TypeError, json.JSONDecodeError) as error:
        raise ModelResponseError("Local model response did not contain token probabilities.") from error

    logits = {}
    for item in candidates:
        token = item.get("token")
        logprob = item.get("logprob")
        if token in CHOICES and isinstance(logprob, (int, float)) and math.isfinite(logprob):
            logits[token] = float(logprob)
    if set(logits) != set(CHOICES):
        missing = ", ".join(sorted(set(CHOICES) - set(logits)))
        raise ModelResponseError(f"Local model omitted required answer symbols: {missing}.")

    maximum = max(logits.values())
    weights = {
        symbol: math.exp((value - maximum) / CALIBRATION_TEMPERATURE)
        for symbol, value in logits.items()
    }
    total = sum(weights.values())
    return {CHOICES[symbol]: weight / total for symbol, weight in weights.items()}


def evidence_for(row: dict[str, str], text_columns: list[str]) -> dict[str, str]:
    evidence = {}
    remaining = 4_000
    for column in text_columns:
        value = (row.get(column) or "").strip()
        if not value or remaining <= 0:
            continue
        value = value[: min(1_000, remaining)]
        evidence[column] = value
        remaining -= len(value)
    return evidence


def classify(
    probabilities: dict[str, float], threshold: float
) -> tuple[str, str, float]:
    decision = min(probabilities, key=lambda name: (-probabilities[name], name))
    confidence = probabilities[decision]
    if decision == "unknown":
        return "review", "insufficient_evidence", confidence
    if confidence < threshold:
        return "review", "low_confidence", confidence
    return decision, "accepted", confidence


def cached_probabilities(
    endpoint: str,
    model: str,
    evidence: dict[str, str],
    *,
    timeout: float,
    retries: int,
    cache: dict[str, dict[str, float]],
) -> dict[str, float]:
    cache_key = json.dumps(evidence, ensure_ascii=False, sort_keys=True)
    probabilities = cache.get(cache_key)
    if probabilities is None:
        probabilities = request_probabilities(
            endpoint,
            model,
            evidence,
            timeout=timeout,
            retries=retries,
        )
        cache[cache_key] = probabilities
    return probabilities


def read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open("r", encoding="utf-8-sig", newline="") as source:
        sample = source.read(8_192)
        source.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",\t")
        except csv.Error:
            dialect = csv.excel
        reader = csv.DictReader(source, dialect=dialect)
        if not reader.fieldnames:
            raise ValueError("The input file has no header row.")
        if len(reader.fieldnames) != len(set(reader.fieldnames)):
            raise ValueError("The input file has duplicate column names.")
        rows = list(reader)
    if not rows:
        raise ValueError("The input file has no transaction rows.")
    return list(reader.fieldnames), rows


def write_csv(path: Path, fieldnames: list[str], rows: list[dict[str, str]]) -> None:
    descriptor, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="") as target:
            writer = csv.DictWriter(target, fieldnames=fieldnames, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
            target.flush()
            os.fsync(target.fileno())
        os.replace(temporary_name, path)
    except BaseException:
        try:
            os.unlink(temporary_name)
        except FileNotFoundError:
            pass
        raise


def run(args: argparse.Namespace) -> dict[str, int]:
    validate_endpoint(args.endpoint)
    if not 0 < args.threshold <= 1:
        raise ValueError("--threshold must be greater than zero and at most one.")
    if args.retries < 0:
        raise ValueError("--retries cannot be negative.")

    input_path = args.input.resolve()
    fieldnames, rows = read_csv(input_path)
    text_columns = resolve_text_columns(fieldnames, args.text_column)
    if args.location_column:
        location_columns = resolve_text_columns(fieldnames, args.location_column)
        unselected = [column for column in location_columns if column not in text_columns]
        if unselected:
            raise ValueError(
                "Every --location-column must also be selected by --text-column: "
                + ", ".join(unselected)
            )
    else:
        location_columns = [
            column
            for column in text_columns
            if normalized_header(column) in AUTO_LOCATION_COLUMNS
        ]
    output_dir = (args.output_dir or input_path.parent / f"{input_path.stem}-by-region").resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    destinations = {
        name: output_dir / f"{name}.csv" for name in (*CHOICES.values(), "review")
    }
    destinations.pop("unknown")
    if not args.overwrite:
        existing = [path for path in destinations.values() if path.exists()]
        if existing:
            raise FileExistsError(
                "Output already exists; pass --overwrite to replace: "
                + ", ".join(str(path) for path in existing)
            )
    print(f"Running with arguments: {args}", file=sys.stderr)

    buckets = {name: [] for name in destinations}
    cache: dict[str, dict[str, float]] = {}
    for index, row in enumerate(rows, start=1):
        evidence = evidence_for(row, text_columns)
        if not evidence:
            probabilities = {name: 0.0 for name in CHOICES.values()}
            probabilities["unknown"] = 1.0
            destination, status, confidence = classify(probabilities, args.threshold)
            evidence_source = "none"
        else:
            location_evidence = {
                column: value
                for column, value in evidence.items()
                if column in location_columns
            }
            if location_evidence:
                probabilities = cached_probabilities(
                    args.endpoint,
                    args.model,
                    location_evidence,
                    timeout=args.timeout,
                    retries=args.retries,
                    cache=cache,
                )
                destination, status, confidence = classify(probabilities, args.threshold)
                evidence_source = "location"
                if status != "accepted" and location_evidence != evidence:
                    probabilities = cached_probabilities(
                        args.endpoint,
                        args.model,
                        evidence,
                        timeout=args.timeout,
                        retries=args.retries,
                        cache=cache,
                    )
                    destination, status, confidence = classify(probabilities, args.threshold)
                    evidence_source = "combined"
            else:
                probabilities = cached_probabilities(
                    args.endpoint,
                    args.model,
                    evidence,
                    timeout=args.timeout,
                    retries=args.retries,
                    cache=cache,
                )
                destination, status, confidence = classify(probabilities, args.threshold)
                evidence_source = "combined"
        enriched = dict(row)
        enriched.update(
            {
                "region_decision": destination,
                "region_status": status,
                "region_evidence": evidence_source,
                "region_confidence": f"{confidence:.6f}",
                "region_probability_canada": f"{probabilities['canada']:.6f}",
                "region_probability_japan": f"{probabilities['japan']:.6f}",
                "region_probability_neither": f"{probabilities['neither']:.6f}",
                "region_probability_unknown": f"{probabilities['unknown']:.6f}",
                "region_model": args.model,
            }
        )
        buckets[destination].append(enriched)
        if index % 25 == 0 or index == len(rows):
            print(f"Classified {index}/{len(rows)} transactions.", file=sys.stderr)

    output_fields = fieldnames + [name for name in DERIVED_COLUMNS if name not in fieldnames]
    for name, path in destinations.items():
        write_csv(path, output_fields, buckets[name])
    return {name: len(bucket) for name, bucket in buckets.items()}


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        description="Split transaction CSV rows by country using the local Intern-Decision model."
    )
    result.add_argument("input", type=Path, help="Input CSV or TSV file.")
    result.add_argument(
        "--text-column",
        action="append",
        help="Description/location column to include; repeat for multiple columns.",
    )
    result.add_argument(
        "--location-column",
        action="append",
        help=(
            "Selected column to score first as location evidence; repeat for multiple columns. "
            "By default, common location and Sub Description headers are used."
        ),
    )
    result.add_argument("--output-dir", type=Path, help="Output directory.")
    result.add_argument("--overwrite", action="store_true", help="Replace existing output CSVs.")
    result.add_argument(
        "--endpoint",
        default="http://127.0.0.1:9292/v1/completions",
        help="Loopback llama-swap completions endpoint.",
    )
    result.add_argument("--model", default="intern-decision-4b-q8")
    result.add_argument(
        "--threshold",
        type=float,
        default=DEFAULT_THRESHOLD,
        help=f"Minimum calibrated candidate probability for automatic routing (default: {DEFAULT_THRESHOLD:.2f}).",
    )
    result.add_argument("--timeout", type=float, default=120.0)
    result.add_argument("--retries", type=int, default=2)
    return result


def main(argv: list[str] | None = None) -> int:
    try:
        args = parser().parse_args(argv)
        counts = run(args)
    except (OSError, ValueError, RuntimeError) as error:
        print(f"Error: {error}", file=sys.stderr)
        return 1
    print(
        "Wrote " + ", ".join(f"{name}={count}" for name, count in counts.items()) + ".",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
