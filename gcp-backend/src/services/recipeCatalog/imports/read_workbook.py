"""Read workbook cells without coercing the source XML numeric literals.

Local catalog ingestion only: standard library, no costing or source writes.
"""
import json
import posixpath
import sys
from zipfile import ZipFile
import xml.etree.ElementTree as ET

NS = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
REL_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def read(path):
    with ZipFile(path) as archive:
        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            strings = [
                "".join(t.text or "" for t in node.findall(".//s:t", NS))
                for node in ET.fromstring(archive.read("xl/sharedStrings.xml")).findall("s:si", NS)
            ]
        relationships = {
            node.attrib["Id"]: node.attrib["Target"]
            for node in ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        }
        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        sheets = []
        for sheet in workbook.findall("s:sheets/s:sheet", NS):
            target = relationships[sheet.attrib[REL_ID]]
            target = target.lstrip("/") if target.startswith("/") else posixpath.normpath("xl/" + target)
            document = ET.fromstring(archive.read(target))
            rows = []
            for row in document.findall("s:sheetData/s:row", NS):
                values = {}
                for cell in row.findall("s:c", NS):
                    # A definition export with formulas needs deliberate review,
                    # rather than silently accepting a stale cached formula result.
                    if cell.find("s:f", NS) is not None:
                        raise ValueError("Formula cell is not supported: " + cell.attrib["r"])
                    value = cell.findtext("s:v", None, NS)
                    if cell.attrib.get("t") == "s" and value is not None:
                        value = strings[int(value)]
                    elif cell.attrib.get("t") == "inlineStr":
                        value = "".join(t.text or "" for t in cell.findall(".//s:t", NS))
                    if value is not None:
                        column = "".join(c for c in cell.attrib["r"] if c.isalpha())
                        values[column] = value
                if values:
                    rows.append({"row": int(row.attrib["r"]), "cells": values})
            sheets.append({"name": sheet.attrib["name"], "rows": rows})
        return {"sheets": sheets}


if __name__ == "__main__":
    print(json.dumps(read(sys.argv[1]), ensure_ascii=False))
