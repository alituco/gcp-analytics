"""Apply route-specific limits to the production dashboard proxy."""

from glob import glob
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


DOMAIN = "dashboard360.cloud"
UPLOAD_ROUTES = [f"/api/admin/itrade/{action}" for action in ("preview", "import")]
BEGIN = "# BEGIN Dashboard360 iTrade uploads"
END = "# END Dashboard360 iTrade uploads"
EXPORT_ROUTE = "/api/dunn/item-sales/export"
EXPORT_BEGIN = "# BEGIN Dashboard360 Dunn item sales export"
EXPORT_END = "# END Dashboard360 Dunn item sales export"
# Preserve original directive text and locations, ignoring braces inside quotes/comments.
TOKENS = re.compile(r'''\#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|\$\{[^}]+\}|[^\s{};\#"'\\])+|[{};]''')


def directives(text):
    """Yield (directive, value tokens, start, end, block body) at this scope."""
    words = []
    depth = 0
    for token in TOKENS.finditer(text):
        word = token.group()
        if word.startswith("#"):
            continue
        if word == "{":
            if depth == 0:
                body_start = token.end()
            depth += 1
        elif word == "}":
            depth -= 1
            if depth == 0:
                yield words[0], words[1:], start, token.end(), text[body_start:token.start()]
                words = []
        elif depth == 0:
            if word == ";":
                yield words[0], words[1:], start, token.end(), None
                words = []
            else:
                if not words:
                    start = token.start()
                words.append(word.strip("\"'"))


def proxy_location(entries, route, directive, value):
    candidates = []
    for key, args, _, _, body in entries:
        if key != "location":
            continue
        path = args[-1]
        if args[0] in ("~", "~*"):
            if re.search(path, route, re.I if args[0] == "~*" else 0):
                raise ValueError(f"Existing regex location matches {route}; review before editing")
        elif path.startswith("/") and route.startswith(path):
            if args[0] == "=":
                if path == route:
                    raise ValueError(f"Existing exact location for {route}; review before editing")
            else:
                candidates.append((len(path), path, body))
    if not candidates:
        raise ValueError(f"Could not identify the existing proxy location for {route}")
    _, prefix, body = max(candidates)
    entries = list(directives(body))
    proxies = [row for row in entries if row[0] == "proxy_pass"]
    if len(proxies) != 1 or any(row[0] == "location" for row in entries):
        raise ValueError(f"Expected one direct proxy_pass in location {prefix}")
    # An exact location has a different URI prefix. Preserve the path mapping of
    # ordinary static proxy_pass targets, including those ending in a slash.
    _, params, start, end, _ = proxies[0]
    upstream = re.fullmatch(r"(https?://[^/$;\s]+)(/[^$?;\s]*)?", params[0])
    if not upstream:
        raise ValueError(f"Unsupported proxy_pass in {prefix}; review before editing")
    replacement = []
    if upstream[2] is not None:
        replacement.append((start, end, f"proxy_pass {upstream[1]}{upstream[2]}{route[len(prefix):]};"))
    replacement.extend((a, b, "") for k, _, a, b, _ in entries if k == directive)
    for a, b, substitute in sorted(replacement, reverse=True):
        body = body[:a] + substitute + body[b:]
    return f"    location = {route} {{\n        {directive} {value};\n        {body.strip()}\n    }}"


def configure(text, confdir=None):
    # Regenerate from the live forwarding configuration on every deployment.
    for begin, end in ((BEGIN, END), (EXPORT_BEGIN, EXPORT_END)):
        text = re.sub(rf"(?ms)\n    {begin}\n.*?^    {end}\n", "", text)

    def expanded(entries):
        for entry in entries:
            if entry[0] == "include":
                if confdir is None:
                    raise ValueError("Nginx configuration directory required for an include")
                for name in sorted(glob(str(confdir / entry[1][0]))):
                    yield from expanded(directives(Path(name).read_text()))
            else:
                yield entry

    def rewrite(source):
        count = 0
        updates = []
        for key, _, _, end, body in directives(source):
            if key == "http" and body is not None:
                rewritten, inside = rewrite(body)
                if inside:
                    updates.append((end - 1 - len(body), end - 1, rewritten))
                    count += inside
                continue
            if key != "server" or body is None:
                continue
            # The owning server_name stays in this file. Expand server-level
            # includes when selecting the location to preserve existing routing.
            local = list(directives(body))
            if not any(k == "server_name" and DOMAIN in args for k, args, *_ in local):
                continue
            entries = list(expanded(local))
            if not any(k == "listen" and "ssl" in args for k, args, *_ in entries):
                continue
            uploads = "\n".join(
                proxy_location(entries, route, "client_max_body_size", "128m")
                for route in UPLOAD_ROUTES
            )
            export = proxy_location(entries, EXPORT_ROUTE, "proxy_read_timeout", "250s")
            block = (f"\n    {BEGIN}\n{uploads}\n    {END}\n"
                     f"\n    {EXPORT_BEGIN}\n{export}\n    {EXPORT_END}\n")
            updates.append((end - 1, end - 1, block))
            count += 1
        for a, b, value in reversed(updates):
            source = source[:a] + value + source[b:]
        return source, count

    return rewrite(text)


def replace(path, text):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        temp.write(text)
    try:
        shutil.copystat(path, temp.name)
        stat = path.stat()
        os.chown(temp.name, stat.st_uid, stat.st_gid)
        os.replace(temp.name, path)
    finally:
        Path(temp.name).unlink(missing_ok=True)


def main():
    config = subprocess.check_output(["nginx", "-T"], text=True)
    names = re.findall(r"^# configuration file (.+):$", config, re.M)
    if not names:
        raise ValueError("Could not identify active Nginx configuration files")
    confdir = Path(names[0]).parent
    files = {Path(p).resolve() for p in names}
    sites = []
    for path in sorted(files):
        before = path.read_text()
        if DOMAIN not in before:
            continue
        after, count = configure(before, confdir)
        if count:
            sites.append((path, before, after))
    if len(sites) != 1:
        raise ValueError(f"Expected one active HTTPS vhost configuration for {DOMAIN}, found {len(sites)}")
    path, before, after = sites[0]
    if before == after:
        print("Dashboard proxy route limits already configured")
        return
    replace(path, after)
    try:
        subprocess.run(["nginx", "-t"], check=True)
        subprocess.run(["systemctl", "reload", "nginx"], check=True)
    except BaseException:
        replace(path, before)
        subprocess.run(["nginx", "-t"], check=True)
        subprocess.run(["systemctl", "reload", "nginx"], check=True)
        raise
    print("Applied iTrade upload limits and the Dunn item sales export timeout")


if __name__ == "__main__":
    main()
