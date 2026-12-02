#!/usr/bin/env python3
"""Emit fictional public-method responses from isolated temporary workspaces."""
import csv
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[3]))

from money.categorization_jobs import CategorizationJobs
from money.ledger import Ledger
from money.merchant_index import create_index
from money.merchant_review import MerchantReview
from money.paypal import HEADERS


class FictionalAdapter:
    model = "fictional-fixture-adapter"

    def decide(self, evidence, *, decision):
        if decision == "type":
            return {
                "choice": "income"
                if evidence.get("amount_direction") == "inflow"
                else "expense"
            }
        return {
            "scores": {
                category: (4 if category == "Dining" else 0)
                for category in (
                    "Dining", "Home", "Health", "Entertainment", "Groceries",
                    "Transportation", "Shopping", "Utilities", "Other",
                    "insufficient",
                )
            }
        }


def wait_job(jobs, job_id):
    for _ in range(500):
        result = jobs.job(job_id)
        if result["status"] != "running":
            return result
        time.sleep(0.01)
    raise RuntimeError("fictional fixture job timed out")


def index_row(source_id, name, country="CA"):
    return {
        "source_id": source_id,
        "feature_version": 1,
        "canonical_name": name,
        "names_json": json.dumps({"primary": name}),
        "brand_json": "{}",
        "brand_wikidata": "",
        "country": country,
        "address_freeform": "",
        "locality": "Fictional City",
        "region": "",
        "postcode": "",
        "basic_category": "food",
        "taxonomy_json": "{}",
        "confidence": 0.8,
        "operating_status": "open",
        "sources_json": "[]",
    }


def main():
    base = Path("/tmp/opencode")
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="money-app-contract-", dir=base) as tmp:
        root = Path(tmp)
        ledger_path = root / "ledger.sqlite"
        ledger = Ledger(ledger_path)
        csv_text = (
            "Date,Description,Amount\n"
            "2026-02-03,Fictional Fable Cafe,-12.34\n"
            "2026-02-04,Fictional Salary,2500.00\n"
        )
        preview = ledger.preview(csv_text, "Fictional account", {})
        ledger.commit(preview["token"], [0, 1])
        paypal_source = csv_rows([
            [
                "02/05/2026", "10:00:00", "PST", "Fictional Fable Cafe",
                "Express Checkout Payment", "Completed", "CAD", "-12.34",
                "0", "-12.34", "", "", "", "fictional-paypal-purchase", "",
            ],
            [
                "02/05/2026", "10:00:00", "PST", "Fictional Fable Cafe",
                "Bank Deposit to PP Account", "Pending", "CAD", "12.34",
                "0", "12.34", "", "", "", "fictional-paypal-funding", "",
            ],
        ])
        paypal_account = ledger.create_account(
            "Fictional PayPal", "f" * 32, "paypal"
        )["account"]
        paypal_preview = ledger.preview(
            paypal_source,
            mapping={"adapter": "paypal", "date_format": "%m/%d/%Y"},
            account_id=paypal_account["id"],
        )
        created_merchant = ledger.create_merchant("Fictional Merchant", "CA")
        merchant_rule = ledger.save_merchant_rule(
            scope="exact_description",
            value="Fictional Rule Purchase",
            category="Dining",
        )
        resolved_rule = ledger.resolve_merchant_rule(
            "Fictional Rule Purchase", account="Fictional account"
        )

        sample_path = root / "samples.csv"
        sample_path.write_text(
            "evidence_id,description,location,country,source_type,amount_direction\n"
            "fictional-sample-1,Fictional Sample Cafe,Fictional City,CA,cafe,outflow\n",
            encoding="utf-8",
        )
        adapter = FictionalAdapter()
        jobs = CategorizationJobs(
            ledger_path, adapter, sample_labels_path=sample_path
        )
        started = jobs.start("ledger", 100)
        wait_job(jobs, started["id"])
        ledger_groups = jobs.groups("ledger", "all")
        ledger_group = next(
            group for group in ledger_groups["groups"]
            if group["proposed_category"] == "Dining"
        )
        approval = jobs.approve(
            "ledger",
            [{
                "group_id": ledger_group["id"],
                "revision": ledger_group["revision"],
                "kind": "expense",
                "category": "Dining",
            }],
            learn=True,
        )
        rules = jobs.rules("ledger")
        rule = rules["rules"][0]
        rule_preview = jobs.preview_rule(
            "ledger", rule["id"], rule["revision"], "update_category",
            category="Groceries",
        )
        rule_update = jobs.change_rule(
            "ledger", rule["id"], rule["revision"], "update_category",
            rule_preview["preview_token"], category="Groceries",
        )
        transaction = next(
            row for row in ledger.transactions() if row["kind"] == "income"
        )
        update = ledger.update(
            transaction["id"],
            {
                "kind": "income",
                "category": "Other",
                "irregular": False,
                "group_name": "",
            },
            expected={
                "kind": transaction["kind"],
                "category": transaction["category"],
                "irregular": bool(transaction["irregular"]),
                "group_name": transaction["group_name"],
            },
        )
        transactions = ledger.transactions()
        report = ledger.report("2026-02")
        summary = ledger.summary("2026-02")
        sample_info = jobs.info()
        sample_started = jobs.start("samples", 100)
        wait_job(jobs, sample_started["id"])
        sample_groups = jobs.groups("samples", "all")
        sample_hash = hashlib.sha256(sample_path.read_bytes()).hexdigest()
        jobs.close()

        labels_path = root / "merchant-labels.csv"
        fields = [
            "evidence_id", "country", "description", "location", "source_file",
            "source_row", "merchant_id", "merchant_group_id", "label_status",
            "category", "category_status",
        ]
        with labels_path.open("w", newline="", encoding="utf-8") as file:
            writer = csv.DictWriter(file, fieldnames=fields)
            writer.writeheader()
            writer.writerow({
                "evidence_id": "fictional-merchant-evidence",
                "country": "CA",
                "description": "Fable Cafe",
                "location": "Fictional City",
                "source_file": "fictional-source.csv",
                "source_row": "2",
                "merchant_id": "",
                "merchant_group_id": "",
                "label_status": "pending",
                "category": "",
                "category_status": "pending",
            })
        index_path = root / "merchant-index.sqlite"
        create_index(index_path, [
            index_row("fictional-fable-cafe", "Fable Cafe"),
            index_row("fictional-kumo", "Kumo Cafe", "JP"),
        ],
                     {"overture_release": "fictional-fixture-index"})
        review = MerchantReview(root / "review.sqlite", labels_path, index_path)
        merchant_info = review.info()
        merchant_info["setup"]["configured"] = True
        merchant_group_page = review.groups(status="pending")
        merchant_group = merchant_group_page["groups"][0]
        merchant_options = review.options(merchant_group["id"])
        merchant_decision = review.decide(
            merchant_group["id"],
            merchant_options["revision"],
            "confirm_candidate",
            candidate_id=merchant_options["candidates"][0]["id"],
            snapshot=merchant_options["snapshot"],
        )
        exported = review.export_csv()
        review.close()
        no_index_review = MerchantReview(root / "review-no-index.sqlite", labels_path)
        no_index_info = no_index_review.info()
        no_index_info["setup"]["configured"] = True
        no_index_group = no_index_review.groups(status="pending")["groups"][0]
        no_index_options = no_index_review.options(no_index_group["id"])
        no_index_review.close()

        unconfigured = {
            "setup": {"configured": False},
            "index_status": {"available": False},
        }
        output = {
            "ledger": {
                "transactions": transactions,
                "report": report,
                "summary": summary,
                "update": update,
                "preview": preview,
                "paypal_preview": paypal_preview,
                "commit": {"imported": 2},
                "user_merchants": [created_merchant],
                "merchant_rule": merchant_rule,
                "merchant_resolution": resolved_rule,
            },
            "categorization": {
                "info": sample_info,
                "ledger_groups": ledger_groups,
                "sample_groups": sample_groups,
                "approval": approval,
                "rules": rules,
                "rule_preview": rule_preview,
                "rule_update": rule_update,
                "job": jobs.job(started["id"]) if False else {
                    "id": started["id"], "source": "ledger", "status": "complete",
                    "total": 1, "completed": 1, "proposed": 1, "exceptions": 0,
                    "error": "",
                },
                "started": started,
                "sample_hash": sample_hash,
            },
            "merchant_review": {
                "info": merchant_info,
                "unconfigured": unconfigured,
                "missing_index_info": no_index_info,
                "missing_index_options": no_index_options,
                "groups": merchant_group_page,
                "options": merchant_options,
                "decision": merchant_decision,
                "export": exported,
            },
        }
        ledger.db.close()
        print(json.dumps(output, ensure_ascii=False, separators=(",", ":")))


def csv_rows(rows):
    with tempfile.SpooledTemporaryFile(mode="w+", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(HEADERS)
        writer.writerows(rows)
        file.seek(0)
        return file.read()


if __name__ == "__main__":
    main()
