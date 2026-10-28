import csv
import json
from pathlib import Path
import tempfile
import unittest

import report_mooyah_assumption_coverage as report


def snapshot(rid, *, kind="menu", location="141", status="supported", name="Recipe", assumption=False):
    complete = status != "incomplete"
    return {
        "recipeSourceId": rid, "recipeType": kind, "locationId": location,
        "locationName": f"Location {location}", "recipeName": name, "status": status,
        "totalCost": "1.000000" if complete else None, "knownSubtotal": "1.000000",
        "lines": [{"cost": "1.000000" if complete else None, "evidence": {}}],
        "evidence": {"assumptionBased": assumption, "appliedAssumptionIds": ["accepted-estimate"] if assumption else []},
    }


class CoverageReportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.before = self.root / "before.json"
        self.after = self.root / "after.json"
        self.board = self.root / "leaderboard.csv"
        with self.board.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=["Rank", "POS ID", "Item", "Category", "Quantity Sold", "Net Sales ($)"])
            writer.writeheader()
            for rank, rid, name, category in [
                (1, "145", "Little Moo Shake", "Shakes"),
                (2, "424", "Burger Combo", "Combos"),
                (3, "81", "Personal Fries", "Fries"),
                (4, "999", "Missing", "Miscellaneous"),
            ]:
                writer.writerow({"Rank": rank, "POS ID": rid, "Item": name, "Category": category,
                                 "Quantity Sold": "12", "Net Sales ($)": "34.56"})

    def write(self, path, rows):
        path.write_text(json.dumps({"brandKey": "mooyah", "recipes": rows}))

    def test_counts_are_recipe_and_location_availability_not_meal_coverage(self):
        before = [snapshot("145", status="incomplete"), snapshot("424"), snapshot("81"),
                  snapshot("81", location="142", status="draft"), snapshot("2039", kind="prep", status="incomplete")]
        after = [snapshot("145", status="draft", assumption=True), snapshot("424"), snapshot("81"),
                 snapshot("81", location="142", status="draft"), snapshot("2039", kind="prep", status="draft", assumption=True)]
        self.write(self.before, before)
        self.write(self.after, after)
        original = {p: p.read_bytes() for p in [self.before, self.after, self.board]}
        summary = report.create_report(self.before, self.after, self.root / "out", self.board)
        self.assertEqual(summary["before"]["all"]["completeListedInputSnapshots"], 3)
        self.assertEqual(summary["after"]["all"]["completeListedInputSnapshots"], 5)
        self.assertEqual(summary["after"]["menu"]["distinctRecipeDefinitions"], 3)
        self.assertEqual(summary["after"]["menu"]["distinctRecipesByBestAvailability"],
                         {"supported": 2, "draft": 1, "incomplete": 0})
        with (self.root / "out" / report.OUTPUTS[2]).open(encoding="utf-8-sig") as stream:
            board = {row["pos_id"]: row for row in csv.DictReader(stream)}
        self.assertEqual(board["145"]["after_scope_label"], "base-only")
        self.assertEqual(board["424"]["after_scope_label"], "partial")
        self.assertEqual(board["999"]["after_scope_label"], "no-recipe")
        self.assertEqual(board["81"]["after_complete_listed_recipe_location_ids"], "141 | 142")
        self.assertEqual(board["81"]["reported_net_sales_usd"], "34.56")
        self.assertTrue(all(row["full_sold_item_cogs_claim"] == "False" for row in board.values()))
        self.assertFalse(summary["leaderboard"]["restaurant402SameStoreCoverageClaim"])
        self.assertFalse(summary["leaderboard"]["weightedCoveragePercentComputed"])
        self.assertEqual(original, {p: p.read_bytes() for p in original})

    def test_line_assumptions_are_included_and_prep_cannot_match_menu_sales(self):
        row = snapshot("145", kind="prep")
        row["lines"][0]["evidence"] = {"assumptionBased": True, "appliedAssumptionIds": ["line-rule"]}
        self.write(self.before, [row])
        self.write(self.after, [row])
        summary = report.create_report(self.before, self.after, self.root / "out", self.board)
        self.assertEqual(summary["after"]["prep"]["assumptionBasedRecipeSourceIds"], ["145"])
        self.assertEqual(summary["leaderboard"]["afterScopeLabelCounts"], {"no-recipe": 4})

    def test_duplicate_locations_and_inconsistent_complete_costs_fail_closed(self):
        self.write(self.before, [snapshot("81"), snapshot("81")])
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            report.load_artifact(self.before)
        row = snapshot("81")
        row["lines"][0]["cost"] = None
        self.write(self.before, [row])
        with self.assertRaisesRegex(ValueError, "unpriced line"):
            report.load_artifact(self.before)

    def test_existing_report_is_not_overwritten(self):
        self.write(self.before, [snapshot("81")])
        self.write(self.after, [snapshot("81")])
        output = self.root / "out"
        output.mkdir()
        protected = output / report.OUTPUTS[0]
        protected.write_text("keep this")
        with self.assertRaisesRegex(ValueError, "overwrite"):
            report.create_report(self.before, self.after, output, self.board)
        self.assertEqual(protected.read_text(), "keep this")


if __name__ == "__main__":
    unittest.main()
