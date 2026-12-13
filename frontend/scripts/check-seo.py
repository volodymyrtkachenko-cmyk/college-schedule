"""Check the built Next.js pages, or use --live to check the public site."""
import argparse
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
from urllib.robotparser import RobotFileParser
import subprocess
import xml.etree.ElementTree as ET

SITE = "https://rozklad-dfkr.pp.ua"
BUILD = Path(__file__).resolve().parents[1] / ".next/server/app"
NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = set()
        self.canonical = []
        self.descriptions = []
        self.robots = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "a" and a.get("href"):
            self.links.add(a["href"])
        if tag == "link" and a.get("rel") == "canonical":
            self.canonical.append(a.get("href", ""))
        if tag == "meta":
            if a.get("name") == "description":
                self.descriptions.append(a.get("content", "").strip())
            if a.get("name") in ("robots", "googlebot"):
                self.robots.append(a.get("content", "").lower())


def read(url, live, mime="text/html"):
    if live:
        result = subprocess.run(
            ["curl", "--globoff", "-fsS", "--compressed", "--max-time", "20", "--retry", "1",
             "--write-out", r"\n%{http_code} %{content_type}", url],
            check=True, capture_output=True,
        )
        body, info = result.stdout.decode().rsplit("\n", 1)
        if info.split(";")[0] != "200 " + mime:
            raise ValueError(f"{url} returned {info}")
        return body
    path = unquote(urlsplit(url).path.lstrip("/")) or "index"
    return (BUILD / (path + (".html" if mime == "text/html" else ".body"))).read_text(encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Fetch public URLs sequentially with curl")
    live = parser.parse_args().live
    robots = RobotFileParser()
    robots.parse(read(SITE + "/robots.txt", live, "text/plain").splitlines())
    if SITE + "/sitemap.xml" not in (robots.site_maps() or []):
        raise SystemExit("robots.txt is missing sitemap.xml")
    root = ET.fromstring(read(SITE + "/sitemap.xml", live, "application/xml"))
    if root.tag != NS + "urlset":
        raise SystemExit("Unexpected sitemap root or namespace")
    urls = [entry.findtext(NS + "loc", "") for entry in root.findall(NS + "url")]
    if urls != read(SITE + "/sitemap.txt", live, "text/plain").splitlines() or len(set(urls)) != len(urls):
        raise SystemExit("Sitemaps differ or contain duplicates")
    for prefix in ("/group/", "/teacher/"):
        if not any(url.startswith(SITE + prefix) for url in urls):
            raise SystemExit(f"Missing directory {prefix}")
    errors = []
    graph = {}
    for url in urls:
        parts = urlsplit(url)
        if (not url.startswith(SITE + "/") or parts.query or parts.fragment or any(c.isspace() for c in url) or
                ".." in unquote(parts.path).split("/") or not robots.can_fetch("Googlebot", url)):
            errors.append(f"Unusable URL {url}")
            continue
        page = Page()
        try:
            page.feed(read(url, live))
        except (OSError, ValueError, subprocess.CalledProcessError) as exc:
            errors.append(f"{url} {exc}")
            continue
        if [u.rstrip("/") for u in page.canonical] != [url.rstrip("/")]:
            errors.append(f"{url} canonical {page.canonical}")
        if len(page.descriptions) != 1 or not page.descriptions[0]:
            errors.append(f"{url} missing or duplicate description")
        if any(flag in rule for rule in page.robots for flag in ("noindex", "nosnippet", "none")):
            errors.append(f"{url} robots {page.robots}")
        graph[url] = {urljoin(url, href).split("#")[0] for href in page.links}
    seen = set()
    pending = {SITE + "/"}
    while pending:
        url = pending.pop()
        seen.add(url)
        pending.update((graph.get(url, set()) & graph.keys()) - seen)
    errors.extend(f"No HTML link from home to {u}" for u in sorted(set(urls) - seen))
    print(f"Checked {len(urls)} URLs, {len(seen & graph.keys())} reachable from home, {len(errors)} issues")
    if errors:
        raise SystemExit("\n".join(errors))


if __name__ == "__main__":
    main()
