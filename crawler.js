import dns from "node:dns/promises";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const VERSION = "1.0.0";
const USER_AGENT = "AT6-Site-Crawl/1.0";

const DEFAULTS = {
    depth: 2,
    limit: 30,
    delay: 2000,
    timeout: 15000,
    maxBytes: 1024 * 1024
};

function banner() {
    console.log(`
 __  __ ____   ____   ____   ____   ___   _   _  ____  _____
 \\ \\/ // ___| / ___| | ___| / ___| / _ \\ | \\ | |/ ___|| ____|
  \\  / \\___ \\| |     |___ \\| |    | | | ||  \\| | |    |  _|
  /  \\  ___) | |___   ___) | |___ | |_| || |\\  | |___ | |___
 /_/\\_\\|____/ \\____| |____/ \\____/ \\___/ |_| \\_|\\____||_____|

                   AT6 SYSTEMS
                    SITE-CRAWL

                   VERSION ${VERSION}
`);
}

function parseArgs(args) {
    const options = { ...DEFAULTS, url: null };

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];

        if (arg === "--depth") options.depth = Number(args[++i]);
        else if (arg === "--limit") options.limit = Number(args[++i]);
        else if (arg === "--delay") options.delay = Number(args[++i]) * 1000;
        else if (arg === "--timeout") options.timeout = Number(args[++i]) * 1000;
        else if (arg === "--max-bytes") options.maxBytes = Number(args[++i]);
        else if (arg === "--help" || arg === "-h") {
            console.log(`
Usage:
  node site-crawl.mjs <URL> [options]

Options:
  --depth N       Maximum link depth (default: 2)
  --limit N       Maximum pages (default: 30)
  --delay N       Delay between requests, seconds (default: 2)
  --timeout N     Request timeout, seconds (default: 15)
  --max-bytes N   Maximum HTML response size (default: 1048576)
  --help          Show this help
`);
            process.exit(0);
        } else if (!arg.startsWith("--") && !options.url) {
            options.url = arg;
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    if (!options.url) throw new Error("A starting URL is required.");

    for (const key of ["depth", "limit", "delay", "timeout", "maxBytes"]) {
        if (!Number.isFinite(options[key]) || options[key] < 0) {
            throw new Error(`Invalid value for ${key}.`);
        }
    }

    if (options.limit < 1 || options.timeout < 1 || options.maxBytes < 1) {
        throw new Error("Limit, timeout, and max-bytes must be positive.");
    }

    return options;
}

function normalizeUrl(value) {
    try {
        const url = new URL(value);

        if (!["http:", "https:"].includes(url.protocol)) return null;
        if (url.username || url.password) return null;
        if (url.port && !["80", "443"].includes(url.port)) return null;

        url.hash = "";
        url.hostname = url.hostname.toLowerCase();

        return url;
    } catch {
        return null;
    }
}

function inScope(host, root) {
    host = host.toLowerCase().replace(/\.$/, "");
    root = root.toLowerCase().replace(/\.$/, "");

    return host === root || host.endsWith(`.${root}`);
}

function isPublicAddress(address) {
    const version = net.isIP(address);

    if (version === 4) {
        const p = address.split(".").map(Number);
        const [a, b] = p;

        if (a === 0 || a === 10 || a === 127) return false;
        if (a === 100 && b >= 64 && b <= 127) return false;
        if (a === 169 && b === 254) return false;
        if (a === 172 && b >= 16 && b <= 31) return false;
        if (a === 192 && b === 0) return false;
        if (a === 192 && b === 168) return false;
        if (a >= 224) return false;

        return true;
    }

    if (version === 6) {
        const ip = address.toLowerCase();

        // Only permit global-unicast IPv6 addresses.
        if (!ip.startsWith("2") && !ip.startsWith("3")) return false;
        if (ip.startsWith("2001:db8:")) return false;
        if (ip.startsWith("2001:")) return false;
        if (ip.startsWith("2002:")) return false;

        return true;
    }

    return false;
}

async function checkDns(host) {
    try {
        const addresses = await dns.lookup(host, {
            all: true,
            verbatim: true
        });

        return addresses.length > 0 &&
            addresses.every(item => isPublicAddress(item.address));
    } catch {
        return false;
    }
}

async function safeFetch(input, root, timeout) {
    let current = normalizeUrl(input);

    if (!current) throw new Error("Invalid URL.");

    for (let redirects = 0; redirects <= 5; redirects++) {
        if (!inScope(current.hostname, root)) {
            throw new Error("Redirect outside allowed domain scope.");
        }

        if (!(await checkDns(current.hostname))) {
            throw new Error("DNS failed or returned a non-public address.");
        }

        const response = await fetch(current, {
            method: "GET",
            redirect: "manual",
            signal: AbortSignal.timeout(timeout),
            headers: {
                "User-Agent": USER_AGENT,
                "Accept": "text/html"
            }
        });

        if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers.get("location");
            await response.body?.cancel();

            if (!location) throw new Error("Redirect without a location.");

            const next = normalizeUrl(new URL(location, current).href);

            if (!next || !inScope(next.hostname, root)) {
                throw new Error("Redirect outside allowed scope.");
            }

            current = next;
            continue;
        }

        return { response, finalUrl: current.href };
    }

    throw new Error("Too many redirects.");
}

async function readLimited(response, maxBytes) {
    if (!response.body) return "";

    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            total += value.byteLength;

            if (total > maxBytes) {
                await reader.cancel();
                throw new Error("Response exceeded maximum size.");
            }

            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const buffer = Buffer.concat(chunks.map(chunk => Buffer.from(chunk)));
    return buffer.toString("utf8");
}

function parseLinks(html, baseUrl) {
    const links = new Set();

    // Extract ordinary anchor href attributes.
    const regex = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

    for (const match of html.matchAll(regex)) {
        const raw = match[1] ?? match[2] ?? match[3];

        try {
            const url = normalizeUrl(new URL(raw, baseUrl).href);
            if (url) links.add(url.href);
        } catch {
            // Ignore malformed links.
        }
    }

    return [...links];
}

function isInfrastructureUrl(url) {
    const parsed = new URL(url);

    if (parsed.pathname.startsWith("/cdn-cgi/")) return true;

    const params = [...parsed.searchParams.keys()].map(
        key => key.toLowerCase()
    );

    return params.some(key =>
        ["cf_chl", "challenge", "captcha"].includes(key)
    );
}

function detectChallenge(url, html) {
    if (isInfrastructureUrl(url)) return "Cloudflare infrastructure URL";

    const sample = html.slice(0, 30000).toLowerCase();

    const indicators = [
        "just a moment...",
        "checking your browser",
        "verify you are human",
        "cf-challenge",
        "challenge-platform",
        "attention required! | cloudflare"
    ];

    if (indicators.some(text => sample.includes(text))) {
        return "Possible anti-bot challenge";
    }

    return null;
}

function parseRobots(text) {
    const rules = [];
    let applies = false;

    for (const raw of text.split(/\r?\n/)) {
        const line = raw.split("#")[0].trim();
        if (!line.includes(":")) continue;

        const colon = line.indexOf(":");
        const key = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();

        if (key === "user-agent") {
            applies = value === "*" || value.toLowerCase() === USER_AGENT.toLowerCase();
        } else if (applies && (key === "allow" || key === "disallow")) {
            if (value) rules.push({ type: key, value });
        }
    }

    return rules;
}

function robotsAllowed(rules, url) {
    const path = new URL(url).pathname + new URL(url).search;

    let selected = null;

    for (const rule of rules) {
        if (path.startsWith(rule.value)) {
            if (!selected || rule.value.length > selected.value.length) {
                selected = rule;
            }
        }
    }

    return !selected || selected.type === "allow";
}

const robotsCache = new Map();

async function checkRobots(url, root, timeout) {
    const parsed = new URL(url);
    const key = parsed.origin;

    if (!robotsCache.has(key)) {
        let rules = [];

        try {
            const result = await safeFetch(
                `${key}/robots.txt`, root, timeout
            );

            if (result.response.status === 404) {
                rules = [];
            } else if (result.response.ok) {
                const content = await readLimited(result.response, 65536);
                rules = parseRobots(content);
            } else {
                throw new Error("Robots request failed.");
            }
        } catch {
            // Fail closed when robots.txt cannot be checked.
            rules = [{ type: "disallow", value: "/" }];
        }

        robotsCache.set(key, rules);
    }

    return robotsAllowed(robotsCache.get(key), url);
}

async function crawl(start, options) {
    const startUrl = normalizeUrl(start);

    if (!startUrl) throw new Error("Invalid starting URL.");

    const root = startUrl.hostname;
    const queue = [{ url: startUrl.href, depth: 0 }];
    const visited = new Set();
    const discoveredHosts = new Set([root]);
    const results = [];
    const skipped = [];

    console.log(`TARGET : ${root}`);
    console.log(`DEPTH  : ${options.depth}`);
    console.log(`LIMIT  : ${options.limit}`);
    console.log(`DELAY  : ${options.delay / 1000}s`);
    console.log(`SCOPE  : ${root} and its subdomains`);
    console.log("=".repeat(65));

    while (queue.length && visited.size < options.limit) {
        const item = queue.shift();
        const url = normalizeUrl(item.url);

        if (!url || visited.has(url.href)) continue;
        if (!inScope(url.hostname, root)) continue;

        if (isInfrastructureUrl(url.href)) {
            skipped.push({ url: url.href, reason: "Infrastructure URL" });
            console.log("[SKIP ] Infrastructure URL:", url.pathname);
            continue;
        }

        if (!(await checkDns(url.hostname))) {
            skipped.push({ url: url.href, reason: "DNS failed or non-public address" });
            console.log("[SKIP ] DNS unavailable:", url.hostname);
            continue;
        }

        if (!(await checkRobots(url.href, root, options.timeout))) {
            skipped.push({ url: url.href, reason: "Disallowed by robots.txt" });
            console.log("[SKIP ] robots.txt:", url.href);
            continue;
        }

        visited.add(url.href);
        discoveredHosts.add(url.hostname);

        console.log("[SCAN ]", url.href);

        try {
            const { response, finalUrl } = await safeFetch(
                url.href, root, options.timeout
            );

            const contentType = response.headers.get("content-type") || "";
            const record = {
                url: url.href,
                finalUrl,
                host: url.hostname,
                depth: item.depth,
                status: response.status,
                contentType,
                linksFound: 0,
                classification: "Page"
            };

            if (finalUrl !== url.href) {
                record.redirected = true;
            }

            if (!contentType.toLowerCase().includes("text/html")) {
                record.classification = "Non-HTML response";
                await response.body?.cancel();
                results.push(record);
                console.log("[INFO ] Non-HTML:", response.status);
                await sleep(options.delay);
                continue;
            }

            const html = await readLimited(response, options.maxBytes);
            const challenge = detectChallenge(finalUrl, html);

            if (challenge) {
                record.classification = "Challenge / infrastructure";
                record.note = challenge;
                results.push(record);
                console.log("[WARN ]", challenge);
                await sleep(options.delay);
                continue;
            }

            const links = parseLinks(html, finalUrl);

            for (const link of links) {
                const target = normalizeUrl(link);
                if (!target || !inScope(target.hostname, root)) continue;

                discoveredHosts.add(target.hostname);
                record.linksFound++;

                if (item.depth < options.depth &&
                    !visited.has(target.href) &&
                    !isInfrastructureUrl(target.href)) {
                    queue.push({
                        url: target.href,
                        depth: item.depth + 1
                    });
                }
            }

            results.push(record);
            console.log("[OK   ]", response.status, "|", record.linksFound, "in-scope links");

        } catch (error) {
            results.push({
                url: url.href,
                host: url.hostname,
                depth: item.depth,
                classification: "Request failed",
                error: error.message
            });

            console.log("[WARN ]", error.message);
        }

        await sleep(options.delay);
    }

    return {
        scanner: "AT6 SITE-CRAWL",
        version: VERSION,
        target: root,
        timestamp: new Date().toISOString(),
        limits: {
            depth: options.depth,
            pages: options.limit,
            delaySeconds: options.delay / 1000,
            timeoutSeconds: options.timeout / 1000,
            maxBytes: options.maxBytes
        },
        pagesVisited: visited.size,
        hostsDiscovered: [...discoveredHosts].sort(),
        results,
        skipped
    };
}

function saveReports(report) {
    const timestamp = new Date()
        .toISOString()
        .replace(/[:.]/g, "-");

    const jsonFile = path.resolve(`at6-crawl-${timestamp}.json`);
    const txtFile = path.resolve(`at6-crawl-${timestamp}.txt`);

    fs.writeFileSync(jsonFile, JSON.stringify(report, null, 2));

    const lines = [
        "AT6 SYSTEMS - SITE-CRAWL",
        "=".repeat(55),
        `Target: ${report.target}`,
        `Timestamp: ${report.timestamp}`,
        `Pages visited: ${report.pagesVisited}`,
        `Hosts discovered: ${report.hostsDiscovered.length}`,
        "",
        "DISCOVERED HOSTS",
        ...report.hostsDiscovered.map(host => `- ${host}`),
        "",
        "PAGE RESULTS",
        ...report.results.map(result =>
            `${result.status ?? "ERROR"} | ${result.url} | ${result.classification}`
        ),
        "",
        "SKIPPED URLS",
        ...report.skipped.map(item => `${item.reason} | ${item.url}`)
    ];

    fs.writeFileSync(txtFile, lines.join("\n"));

    console.log("\n" + "=".repeat(65));
    console.log("CRAWL COMPLETE");
    console.log("Pages visited :", report.pagesVisited);
    console.log("Hosts found   :", report.hostsDiscovered.length);
    console.log("JSON report   :", jsonFile);
    console.log("TXT report    :", txtFile);
    console.log("=".repeat(65));
}

async function main() {
    banner();

    try {
        const options = parseArgs(process.argv.slice(2));
        const report = await crawl(options.url, options);
        saveReports(report);
    } catch (error) {
        console.error("\n[ERROR]", error.message);
        process.exitCode = 1;
    }
}

main();
