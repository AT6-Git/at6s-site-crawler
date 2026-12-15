# AT6 SITE-CRAWL

A lightweight recursive website crawler built with Node.js.

## Requirements

- Node.js 20+
- No external dependencies

## Features

- Recursive same-domain crawling
- Cross-subdomain link discovery
- DNS resolution checks
- Robots.txt compliance
- Redirect tracking
- Cloudflare challenge detection
- Duplicate URL prevention
- JSON and TXT reports
- Configurable crawl limits

## Usage

```bash
node site-crawl.mjs https://at6.nekoweb.org
```

### Options

| Option | Default | Description |
|---|---:|---|
| --depth | 2 | Maximum link depth |
| --limit | 30 | Maximum pages |
| --delay | 2 | Delay between requests (seconds) |
| --timeout | 15 | Request timeout (seconds) |
| --max-bytes | 1048576 | Maximum HTML response size |

Example:

```bash
node site-crawl.mjs https://at6.nekoweb.org --depth 3 --limit 50 --delay 2
```

## Reports

Each crawl generates JSON and TXT reports in the current directory.

## Scope and safety

Only crawl websites you own or have permission to inspect.

The crawler:
- Restricts requests and redirects to the supplied domain and its subdomains.
- Checks DNS addresses before requests.
- Respects robots.txt.
- Does not submit forms or attempt authentication.
- Does not download linked files.
- Does not bypass anti-bot challenges.

DNS validation is a precaution, not a complete defence against DNS rebinding.

## License

MIT

MIT License

`Copyright (c) 2026 AT6

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`
