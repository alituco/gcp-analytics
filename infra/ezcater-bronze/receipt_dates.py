"""Compact change detection for immutable ezCater receipt partitions."""
from datetime import date, timedelta, timezone
import hashlib
import json

MAX_INCREMENTAL_DATES = 14
FULL_CHECK_DAYS = 7


def inventory(s3, bucket, brand, cutoff):
    """List metadata only. S3 returns general-purpose bucket keys in sorted order."""
    hashes = {}
    deferred = set()
    for folder in ("", "order_details/"):
        prefix = f"raw/landing/ezcater/{brand}/{folder}received_date="
        request = dict(Bucket=bucket, Prefix=prefix)
        while True:
            page = s3.list_objects_v2(**request)
            for item in page.get("Contents", ()):
                key = item["Key"]
                day, separator, _ = key.removeprefix(prefix).partition("/")
                if not separator or date.fromisoformat(day).isoformat() != day:
                    raise ValueError("Unrecognized receipt partition")
                modified = item["LastModified"].astimezone(timezone.utc)
                # An object present when listed may be excluded by the capture
                # cutoff. Process this date again even if its hash is unchanged.
                if modified >= cutoff.replace(microsecond=0):
                    deferred.add(day)
                if day not in hashes:
                    hashes[day] = hashlib.sha256()
                metadata = [key, item["ETag"], item["Size"], modified.isoformat()]
                hashes[day].update(json.dumps(metadata).encode())
            if not page.get("IsTruncated"):
                break
            request["ContinuationToken"] = page["NextContinuationToken"]
    return {"dates": {d: h.hexdigest() for d, h in hashes.items()}, "deferred": sorted(deferred)}


def plan(previous, current, today):
    """Return None for a full run, or the frozen set of receipt dates to scan."""
    if not previous or not previous.get("last_full") or not previous.get("dates"):
        return None
    elapsed = (today - date.fromisoformat(previous["last_full"])).days
    if elapsed < 0 or elapsed >= FULL_CHECK_DAYS:
        return None
    old, new = previous["dates"], current["dates"]
    changed = {d for d in old.keys() | new.keys() if old.get(d) != new.get(d)}
    changed.update(previous["deferred"])
    changed.update([today.isoformat(), (today - timedelta(days=1)).isoformat()])
    # Reject an invalid persisted scope before saving a running job, so a
    # malformed old state can recover with the original full-history SQL.
    if any(date.fromisoformat(day).isoformat() != day for day in changed):
        return None
    return sorted(changed) if len(changed) <= MAX_INCREMENTAL_DATES else None
