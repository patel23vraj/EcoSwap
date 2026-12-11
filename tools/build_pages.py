"""Build docs/index.html: the dashboard as one self-contained file for GitHub Pages.

The page has no server behind it, so it runs the browser engine (web/engine.js).
Run after changing anything in web/:   python tools/build_pages.py
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
OUT = ROOT / "docs" / "index.html"


def main() -> None:
    html = (WEB / "index.html").read_text(encoding="utf-8")
    css = (WEB / "styles.css").read_text(encoding="utf-8")
    html = html.replace('<link rel="stylesheet" href="static/styles.css">', f"<style>\n{css}\n</style>")
    for name in ("engine.js", "app.js"):
        js = (WEB / name).read_text(encoding="utf-8").replace("</script", "<\\/script")
        html = html.replace(f'<script src="static/{name}"></script>', f"<script>\n{js}\n</script>")
    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    print(f"Wrote {OUT.relative_to(ROOT)} ({len(html) // 1024} KB)")


if __name__ == "__main__":
    main()
