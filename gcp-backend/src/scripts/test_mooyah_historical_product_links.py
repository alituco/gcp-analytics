"""Historical identities preserve old mappings and never export purchase prices."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path
import tempfile
import unittest

import mooyah_historical_product_links as product_links


class HistoricalProductLinksTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        for filename, contents in {
            "old.csv": "sku,name\n0377384,Apple juice\n",
            "historical.csv": "sku,name\n000123,Apple juice\n",
            str(product_links.MODULE): "# product integration\n",
            str(product_links.HELPER): "# historical identity checks\n",
        }.items():
            path = self.root / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(contents)
        self.base = {
            "brandKey": "mooyah",
            "sourceFiles": [self.source("old.csv")],
            "links": [{
                "ingredientSourceId": "1053", "supplier": "Sysco", "sku": "0377384",
                "name": "Apple Juice", "pack": "32 EA", "mappingStatus": "source_match",
                "sourceRefs": ["old.csv:row:2"], "scope": "Original mapping remains original",
                "operationsApproval": "Pending",
            }],
        }
        self.candidate = {
            "ingredientSourceId": "1053", "supplier": "Ben E. Keith", "sku": "000123",
            "name": "JUICE APPLE 6.75 OZ", "pack": "32 x 6.75 OZ",
            "storeIds": ["141"], "sourceRefs": ["historical.csv:CSV:2"],
            "mappingStatus": "accepted", "operationsApproval": "Pending",
            "acceptedAt": "2026-10-16", "identityStatus": "accepted_historical_crosswalk",
            "matchIds": ["exact-identity-and-pack-1"],
            "totalPurchases": "123.45",  # Never copied into identity output.
        }

    def source(self, filename):
        return {"filename": filename,
                "sha256": hashlib.sha256((self.root / filename).read_bytes()).hexdigest()}

    def historical(self, *rows):
        return {"sourceFiles": [self.source("historical.csv")], "acceptedLinks": list(rows)}

    def test_preserves_all_original_values_and_supplier_sku_zeros(self):
        before = deepcopy(self.base)
        historical = self.historical(self.candidate)
        original_historical = deepcopy(historical)
        output = product_links.extend_product_links(self.base, historical, self.root)
        self.assertEqual(self.base, before)
        self.assertEqual(historical, original_historical)
        self.assertEqual(output["links"][0], before["links"][0])
        self.assertEqual(output["sourceFiles"][0], before["sourceFiles"][0])
        new = output["links"][1]
        self.assertEqual(new["supplier"], "Ben E. Keith")
        self.assertEqual(new["sku"], "000123")
        self.assertEqual(new["storeIds"], ["141"])
        self.assertEqual(new["acceptedAt"], "2026-10-16")
        self.assertEqual(new["operationsApproval"], "Pending")
        self.assertNotIn("totalPurchases", json.dumps(output))
        self.assertNotIn("123.45", json.dumps(output))
        self.assertEqual(set(output), {"brandKey", "sourceFiles", "links"})

    def test_existing_link_is_not_upgraded_or_widened(self):
        duplicate = {**self.candidate, "supplier": "Sysco", "sku": "0377384",
                     "name": "New wording", "pack": "999 EA", "storeIds": ["999"]}
        output = product_links.extend_product_links(self.base, self.historical(duplicate), self.root)
        self.assertEqual(output["links"], self.base["links"])
        audit = product_links.build_audit(self.base, self.historical(duplicate), self.root)
        self.assertEqual(audit["historicalLinksAdded"], 0)
        self.assertEqual(audit["existingLinksLeftUnchanged"], 1)

    def test_groups_same_identity_by_store_and_has_one_metadata_per_product(self):
        second_store = {**self.candidate, "storeIds": ["113", "141"], "name": "Apple juice supplier wording"}
        second_ingredient = {**self.candidate, "ingredientSourceId": "9999", "name": "Different description"}
        output = product_links.extend_product_links(
            self.base, self.historical(self.candidate, second_store, second_ingredient), self.root)
        self.assertEqual(len(output["links"]), 3)
        new = output["links"][1:]
        self.assertEqual(new[0]["storeIds"], ["113", "141"])
        self.assertEqual(new[0]["name"], new[1]["name"])
        self.assertEqual(new[0]["pack"], new[1]["pack"])

    def test_new_link_to_existing_product_reuses_original_metadata(self):
        same_product = {**self.candidate, "ingredientSourceId": "9999", "supplier": "Sysco",
                        "sku": "0377384", "name": "Different description", "pack": "32 x 6.75 OZ"}
        output = product_links.extend_product_links(self.base, self.historical(same_product), self.root)
        self.assertEqual(output["links"][1]["name"], self.base["links"][0]["name"])
        self.assertEqual(output["links"][1]["pack"], self.base["links"][0]["pack"])

    def test_new_product_conflicting_packs_fail_closed(self):
        other = {**self.candidate, "ingredientSourceId": "9999", "pack": "12 x 8 OZ"}
        with self.assertRaisesRegex(ValueError, "Conflicting historical product packs"):
            product_links.extend_product_links(self.base, self.historical(self.candidate, other), self.root)

    def test_requires_positive_identity_acceptance_and_store_scope(self):
        for changes in ({"mappingStatus": "needs_review"}, {"operationsApproval": "Approved"},
                        {"storeIds": []}, {"storeIds": [141]}, {"sourceRefs": []}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                product_links.extend_product_links(self.base, self.historical({**self.candidate, **changes}), self.root)

    def test_all_references_and_implementation_sources_are_hashed(self):
        output = product_links.extend_product_links(self.base, self.historical(self.candidate), self.root)
        files = {row["filename"]: row["sha256"] for row in output["sourceFiles"]}
        self.assertEqual(set(files), {"old.csv", "historical.csv", str(product_links.MODULE), str(product_links.HELPER)})
        for row in output["links"]:
            for ref in row["sourceRefs"]:
                self.assertIn(str(product_links.source_path(ref, self.root)), files)
        self.assertEqual(output, product_links.extend_product_links(output, self.historical(self.candidate), self.root))

    def test_tampered_baseline_or_historical_sources_are_rejected(self):
        for filename in ("old.csv", "historical.csv"):
            with self.subTest(filename=filename):
                historical = self.historical(self.candidate)
                path = self.root / filename
                original = path.read_text()
                path.write_text("changed")
                with self.assertRaisesRegex(ValueError, "Source hash changed"):
                    product_links.extend_product_links(self.base, historical, self.root)
                path.write_text(original)

    def test_missing_and_outside_source_references_are_rejected(self):
        for ref in ("missing.csv:CSV:2", "../outside.csv:row:2", "/tmp/source.csv:row:2"):
            with self.subTest(ref=ref), self.assertRaises(ValueError):
                product_links.extend_product_links(
                    self.base, self.historical({**self.candidate, "sourceRefs": [ref]}), self.root)


if __name__ == "__main__":
    unittest.main()
