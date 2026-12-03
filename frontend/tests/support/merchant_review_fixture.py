"""Create fictional prepared labels/index using production builder, never private data."""
import csv
import json
from pathlib import Path
import sys

from money.merchant_index import create_index


def prepare(directory, config):
    directory = Path(directory)
    fields = [
        "evidence_id", "country", "description", "location", "source_file",
        "source_row", "merchant_id", "merchant_group_id", "label_status",
        "category", "category_status",
    ]
    with (directory / "review.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        for index, item in enumerate(config["rows"]):
            writer.writerow({
                **dict.fromkeys(fields, ""),
                "evidence_id": f"fictional-{index + 1}",
                "source_file": "fictional-prepared.csv",
                "source_row": str(index + 2),
                "label_status": "pending", "category_status": "pending", **item,
            })
    if config.get("index") is not None:
        merchants = []
        for index, item in enumerate(config["index"]):
            merchants.append({
                "source_id": f"fictional-{index}", "feature_version": 1,
                "canonical_name": item["name"],
                "names_json": json.dumps(item.get("names", {"primary": item["name"]})),
                "brand_json": "{}", "brand_wikidata": "", "country": item["country"],
                "address_freeform": item.get("address", ""),
                "locality": item.get("locality", ""), "region": "", "postcode": "",
                "basic_category": item.get("business", ""), "taxonomy_json": "{}",
                "confidence": None, "operating_status": "", "sources_json": "[]",
            })
        create_index(directory / "index.sqlite", merchants,
                     {"overture_release": "fictional-frontend-fixture"})


if __name__ == "__main__":
    prepare(sys.argv[1], json.loads(sys.argv[2]))
