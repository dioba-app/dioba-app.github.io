# dioba.app website

Plain HTML, CSS and JavaScript. No build step.

- `index.html`: homepage
- `calculator/`: the free rev-share calculator (`engine.js` does the math)
- `privacy.html`, `terms.html`
- `blog/`: the blog, **built** from the Markdown posts in `blog-src/posts/` by `python3 tools/blog.py build`. Don't edit `blog/` by hand. `python3 tools/blog.py new <slug>` starts a post; `node tests/blog.test.js` checks the rules (sources, length, short quotes).
- `assets/site.js`: **your form links and email. Edit only this file to change them.**
- `assets/tokens.css`: colors, fonts and shared styles. See `DESIGN.md` for the design rules.
- `assets/fonts/`: self-hosted fonts (SIL Open Font License)
- `tests/engine.test.js`: run `node tests/engine.test.js` to check the calculator math
- `server/`: the API behind sign-ups, the admin page and Sync licences. See `server/README.md`. Tests: `python3 tests/api_test.py`
- `reserve.html`, `sheet.html`, `thanks.html`: the sign-up forms
- `app/`: Dioba Sync web app, server prototype (Steam sales into SQLite, encrypted keys, daily timer). See `app/README.md`. Tests: `node tests/app_sync.test.js`
- `sync/`: the earlier Google Sheet version of Dioba Sync (superseded), the Google Sheet with Steam sync. See `sync/README.md`. Tests: `node tests/sync.test.js` and `node tests/sync.sheet.test.js`

Test locally: `python3 -m http.server` in this folder, then open http://localhost:8000.
After editing on GitHub, run `sudo dioba-update-site` on the server.
