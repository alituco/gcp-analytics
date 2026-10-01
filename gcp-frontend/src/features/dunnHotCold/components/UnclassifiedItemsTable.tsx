import { useState } from "react";

import type { UnclassifiedItem } from "../api/types";
import { formatMeasure } from "../utils/metrics";
import {
  UNCLASSIFIED_HEADERS,
  unclassifiedTableClipboard,
} from "../utils/unclassifiedExport";
import styles from "./DunnHotColdDashboard.module.css";

export function UnclassifiedItemsTable({
  items,
}: {
  items: UnclassifiedItem[];
}) {
  const [copyStatus, setCopyStatus] = useState("");
  const copy = async () => {
    const content = unclassifiedTableClipboard(items);
    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/plain": new Blob([content.text], { type: "text/plain" }),
              "text/html": new Blob([content.html], { type: "text/html" }),
            }),
          ]);
        } catch {
          await navigator.clipboard.writeText(content.text);
        }
      } else {
        await navigator.clipboard.writeText(content.text);
      }
      setCopyStatus(
        `Copied ${items.length} items. Paste into a spreadsheet or email.`,
      );
    } catch {
      setCopyStatus(
        "Copy unavailable. Select the table below and copy it manually.",
      );
    }
  };

  return (
    <>
      <div className={styles.copyTableControls}>
        <span>{items.length} items · includes IDs, quantity and net sales</span>
        <button type="button" onClick={() => void copy()}>
          <i className="ri-file-copy-line" aria-hidden="true" /> Copy table
        </button>
      </div>
      <p className={styles.copyStatus} role="status">
        {copyStatus}
      </p>
      <div className={styles.unclassifiedTableScroll}>
        <table className={styles.unclassifiedTable}>
          <caption>
            Unclassified POS items for operations to review and map
          </caption>
          <thead>
            <tr>
              {UNCLASSIFIED_HEADERS.map((heading) => (
                <th scope="col" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={`${item.itemId}:${item.itemName}`}>
                <td>{item.itemId || "—"}</td>
                <td>{item.itemName}</td>
                <td>{formatMeasure(item.quantity, "quantity")}</td>
                <td>
                  {new Intl.NumberFormat("en-US", {
                    style: "currency",
                    currency: "USD",
                  }).format(item.netSales)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
