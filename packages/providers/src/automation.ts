/** Server-only CDP broker. Neither the command line nor connection settings are model inputs. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import dns from "node:dns/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ipaddr from "ipaddr.js";
import type { Page } from "playwright";
import { key, ProviderError } from "./store.js";
import { discoveredSearch, filterMetadata, publicFallbackSearch, requestedFilter, requestedSearchSites, requestedSearchUrl, requestedTerm, requestedUrls, sameSearch, searchMetadata, searchPagination, sensitive } from "./browser-search.js";

type Invoke = (...args: string[]) => Promise<string>;
/** Attach only to the session Bindu started. Keep AWS credentials and CLI diagnostics out of logs. */
export async function withAgentBrowser<T>(connection: {url: string; headers: Record<string, string>}, test: (invoke: Invoke) => Promise<T>) {
  const { url, headers } = connection;
  const directory = await mkdtemp(join(tmpdir(), "bindu-"));
  const run = promisify(execFile);
  const cli = fileURLToPath(new URL("../node_modules/.bin/agent-browser", import.meta.url));
  // Keep the Unix socket below macOS's 103-byte path limit.
  const env = {
    PATH: process.env.PATH,
    HOME: directory,
    AGENT_BROWSER_SOCKET_DIR: directory,
    AGENT_BROWSER_SESSION: randomUUID().slice(0, 8),
    AGENT_BROWSER_CDP: url,
    AGENT_BROWSER_CDP_HEADERS: JSON.stringify(headers),
    AGENT_BROWSER_IDLE_TIMEOUT_MS: "30000",
  };
  async function invoke(...args: string[]) {
    const result = await run(cli, args, { cwd: directory, env, timeout: 20000 })
      .catch((error: NodeJS.ErrnoException) => {
        throw new Error(`Browser command failed (code ${error.code})`);
      });
    return result.stdout;
  }
  try { return await test(invoke); }
  finally {
    await invoke("close").catch(() => console.error("CLI cleanup deferred to idle timeout"));
    await rm(directory, { recursive: true, force: true });
  }
}

export const browserActions = ["open", "search", "snapshot", "click", "fill", "enter", "scroll", "screenshot", "handoff"] as const;
export type BrowserAction = { action: typeof browserActions[number]; url?: string; ref?: string; text?: string };
export type BrowserReview = { stamp: string; summary: string; preview: string };
export type BrowserPage = { digest: string; searchUrl?: string; controls: Record<string, string>; verification?: boolean };
export type BrowserObservation = { text: string; page?: BrowserPage; image?: string };
export type BrowserRequest = {
  command: BrowserAction;
  prompt: string;
  page?: BrowserPage;
  permit?: string;
  active: () => boolean;
  visual?: boolean;
  sources?: readonly string[];
  research?: boolean;
};

function reject(message: string): never {
  throw new ProviderError(400, message);
}

/** Reject local destinations and literal addresses, including noncanonical IP encodings. */
function destinationUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname) || isIP(url.hostname) ||
      /\.(localhost|local|internal|home|lan|arpa|invalid|test)$/.test(url.hostname) ||
      /[\x00-\x20\\]/.test(value) || value.length > 2048) reject("Use a public HTTPS URL without credentials.");
  if ([...url.searchParams.keys()].some(name => /token|password|auth|signature|credential|secret|api.?key/i.test(name))) {
    reject("Use handoff for private sign-in links.");
  }
  return url;
}

export async function publicPage(value: string) {
  const url = destinationUrl(value);
  const addresses = await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some(({address}) => ipaddr.process(address).range() !== "unicast")) {
    reject("Private network destinations are unavailable.");
  }
  return url;
}

const clean = (value: string) => value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ");

/** Strip editable values and their nested text from the accessibility tree. */
export function pageText(tree: string, prompt?: string) {
  let hidden = Infinity;
  const lines: string[] = [];
  for (const line of tree.split("\n")) {
    const indent = line.search(/\S/);
    if (indent < 0 || indent > hidden) continue;
    hidden = Infinity;
    if (/^\s*- (textbox|searchbox|combobox|spinbutton|textarea)\b/.test(line)) {
      hidden = indent;
      lines.push(line.replace(/(\[ref=e\d+\]).*$/, "$1").replace(/^([^[]+)\:.*$/, "$1"));
    } else if (!sensitive.test(line) && !/^\s*- (generic|image)$/.test(line)) {
      lines.push(line.replace(/ hint="img:[^"]*"/g,""));
    }
  }
  const text = lines.join("\n");
  if (!prompt || text.length <= 12000) return text.slice(0,12000);
  // Long lists of unrelated options can consume the whole observation before
  // the first product. Keep checked options, the requested choices and headings.
  let skip = Infinity;
  return lines.filter(line => {
    const indent = line.search(/\S/);
    if (indent > skip) return false;
    skip = Infinity;
    const option = /^- (?:checkbox|radio) "([^"]+)" \[[^\]]*\bchecked=false\b/.exec(line.trim());
    if (option && !requestedFilter(prompt,option[1])) {
      skip = indent;
      return false;
    }
    return !/^- (?:listitem(?: \[level=\d+\])?|LabelText|paragraph|list|group)$/.test(line.trim());
  }).join("\n").slice(0,12000);
}

// A link can perform a write even on GET. Inspect both its label and the actual
// destination, and fail closed for encoded separators or opaque query parameters.
const consequential = /\b(?:accept|activate|add|agree|apply|approve|archive|authorize|book now|buy|cancel|cart|check ?out|clear|commit|confirm|connect|create|deactivate|decline|delete|destroy|disable|disconnect|donate|download|edit|enable|enroll|execute|follow|invite|join|leave|log ?in|log ?out|order|pay|payment|post|publish|purchase|register|reject|remove|report|reserve|reset|revoke|save|send|share|sign ?(?:up|in|out)|start trial|subscribe|submit|transfer|un ?follow|un ?subscribe|update|upload|vote)\b/i;
function changesState(value: string) {
  return consequential.test(value.normalize("NFKC").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[^a-zA-Z]+/g, " "));
}

function browsingUrl(url: URL) {
  if (url.hash || /%2f|%5c|%25/i.test(url.pathname)) return false;
  try {
    if (changesState(decodeURIComponent(url.pathname))) return false;
  } catch { return false; }
  return [...url.searchParams].every(([name,value]) =>
    /^(page|p|offset|limit|start|per_page)$/i.test(name) && /^\d{1,7}$/.test(value));
}

/** Only follow a known browsing route on the current origin. Open the URL
 * directly to avoid executing a page-supplied click handler or form action. */
function browsingLink(current: URL, target: URL, name: string) {
  if (target.origin !== current.origin || !browsingUrl(target) || changesState(name)) return false;
  return /^(?:(?:next|prev(?:ious)?|first|last)(?: page)?|page \d+|\d+|home|back|more|read more|view details|learn more)$/i.test(name.replace(/[←→‹›«»]/g,"").trim())
    || /^\/(?:about|articles?|blogs?|catalog(?:ue)?|categor(?:y|ies)|collections?|contact|docs?|documentation|faq|guides?|help|learn|news|page|pricing|products?|reference|resources?|search|support|tags?|wiki)(?:\/|$)/i.test(target.pathname);
}

type Snapshot = { snapshot: string; refs?: Record<string, { role: string; name?: string }> };
const verificationControl = /\b(?:(?:re|h)?captcha|verify (?:that )?you(?: are|'re)? (?:a )?human|i(?: am|'m) not a robot|press (?:&|and) hold (?:to )?verify)\b/i;
const verificationHeading = /(?:^|\n)\s*- (?:heading|alert|status|paragraph|StaticText) "(?:please )?(?:verify (?:that )?you(?: are|'re) (?:a )?human|checking (?:if |whether )?(?:your browser|you are human)|human verification(?: required)?)[.!… ]*"(?:\s|$)/i;
const verificationMessage = "Human verification required. Stop interacting with this site. Use handoff if the user needs to complete verification, or report the block.";
const viewButton = /^(?:open search|show search|next page|previous page|show more|load more|show less|expand|collapse|zoom in|zoom out|open menu|close menu|show filters|hide filters)$/i;
const searchField = /^(?:search|filter)(?: .*)?$/i;

const facet = /^(?:(?:filter by|shop by) )?(?:filters?|brands?|manufacturers?|(?:customer |average )?ratings?|reviews?|prices?|colou?rs?|sizes?|discounts?)$/i;

/** A filter must be in a results context. A matching checkbox on an account
 * or consent form does not qualify merely because it mentions a requested term. */
function resultsPage(url: URL, prompt: string, tree: string) {
  if (!requestedUrls(prompt).some(site => site.origin === url.origin)) return false;
  const base = new URL(url);
  base.search = "";
  if (!browsingUrl(base) || /\b(?:account|settings|profile|billing|preferences|consent)\b/i.test(url.pathname)) return false;
  if ([...url.searchParams.keys()].some(name => changesState(name) || /action|return|redirect|callback/i.test(name))) return false;
  return /\b(?:filters?|refine|sort by|results)\b/i.test(tree) && /(?:[$₹€£¥]|USD|INR)\s*\d/i.test(tree);
}

/** Match one requested facet on a real same-origin link. Keep all existing
 * parameters and never carry through additional page-provided actions. */
function filterLink(current: URL, link: URL, name: string, prompt: string) {
  if (current.origin !== link.origin || current.pathname !== link.pathname || link.hash ||
      changesState(name) || !requestedFilter(prompt, name)) return false;
  const extra = new URLSearchParams(link.search);
  for (const [param,value] of current.searchParams) {
    if (extra.getAll(param).length !== 1 || extra.get(param) !== value) return false;
    extra.delete(param);
  }
  const [[field,value] = []] = [...extra];
  return extra.size === 1 && !!field && !!value && /^(?:brand|manufacturer|rating|color|colour|size)s?$/i.test(field)
    && !changesState(value) && (requestedTerm(prompt,value) || (/^rating/i.test(field) && /^[1-5]$/.test(value)
      && requestedFilter(prompt,value+" stars")));
}

/** Derive a filter's scope from the accessible section, heading and indentation. */
function viewControls(url: URL, data: Snapshot, prompt: string) {
  const results = resultsPage(url, prompt, data.snapshot);
  const controls: Record<string, string> = {};
  const headings: Record<string, string> = {};
  const filters = new Set<string>();
  const lines = data.snapshot.split("\n");
  let scope: number | undefined;
  let excluded = Infinity;
  for (let i=0; results && i<lines.length; i++) {
    const line = lines[i];
    const indent = line.search(/\S/);
    if (indent < 0) continue;
    if (indent > excluded) continue;
    excluded = Infinity;
    if (/^- (?:form|dialog|alertdialog|contentinfo)\b/.test(line.trim())) {
      excluded = indent;
      scope = undefined;
      continue;
    }
    // Navigation can contain a filter sidebar. Require a new facet inside it.
    if (scope !== undefined && (indent < scope || /^- navigation\b/.test(line.trim()))) scope = undefined;
    const section = /^- (?:heading|group|region|complementary|StaticText|button) "([^"]+)"/.exec(line.trim());
    const toggle = /^- button "(?:toggle|expand|collapse) ([^"]+)"/i.exec(line.trim());
    if (toggle) {
      // The option list can be a sibling of the toggle, outside its nested text.
      scope = facet.test(toggle[1]) ? indent : undefined;
      if (scope !== undefined && lines[i+1]?.search(/\S/) > indent &&
          lines[i+1].trim() === '- StaticText "' + toggle[1] + '"') i++;
      continue;
    }
    if (section && facet.test(section[1])) {
      scope = indent;
    } else if (/^- (?:heading|region|complementary|group) "/.test(line.trim())) {
      scope = undefined;
    }
    const container = /^- generic \[ref=(e\d+)\] clickable\b/.exec(line.trim());
    if (container && lines[i+1]?.search(/\S/) > indent) {
      const label = /^- StaticText "([^"]+)"$/.exec(lines[i+1].trim())?.[1];
      const target = data.refs?.[container[1]];
      if (target?.role === "generic" && !target.name && label && facet.test(label)) {
        headings[container[1]] = label;
        scope = indent;
        // The nested label belongs to the heading. Its siblings share the parent's scope.
        i++;
        continue;
      }
    }
    const option = /^- (checkbox|radio) "([^"]+)" \[([^\]]+)\]/.exec(line.trim());
    if (!option || scope === undefined) continue;
    const [,role,name,attributes] = option;
    const id = /\bref=(e\d+)\b/.exec(attributes)?.[1];
    const target = id && data.refs?.[id];
    if (id && target && target.role === role && target.name === name && /\bchecked=false\b/.test(attributes)
        && !/\bdisabled\b/.test(attributes) && requestedFilter(prompt,name) && !changesState(name)) filters.add(id);
  }
  const groups = new Map<string,string[]>();
  for (const [id, target] of Object.entries(data.refs ?? {})) {
    const name = target.name || headings[id];
    if (!name || sensitive.test(name) || name.length > 120) continue;
    const input = ["textbox","searchbox","combobox"].includes(target.role) && searchField.test(name);
    const dismiss = /^(?:close|dismiss) (?:dialog|pop-?up|modal)$/i.test(name)
      || (/^[✕×]$/.test(name) && lines.some((line,i) => line.trim() === '- button "' + name + '" [ref=' + id + ']'
        && /^- (?:StaticText|heading) "(?:log ?in|sign ?in)"$/i.test(lines[i+1]?.trim() ?? "")));
    const button = target.role === "button" && (viewButton.test(name) || (results && facet.test(name))
      || (dismiss && /\b(?:dialog|log ?in|sign ?in)\b/i.test(data.snapshot)));
    if (!input && !button && !headings[id] && !filters.has(id)) continue;
    const identity = key(JSON.stringify([url.href, target.role, name]));
    const ids = groups.get(identity) ?? [];
    ids.push(id);
    groups.set(identity, ids);
  }
  for (const [identity, ids] of groups) {
    if (ids.length === 1 && Object.keys(controls).length < 64) controls[ids[0]] = identity;
  }
  return { controls, headings, results, filters };
}

async function inspect(invoke: Invoke, prompt: string) {
  const url = await publicPage((await invoke("get", "url")).trim());
  const data = JSON.parse(await invoke("snapshot", "--json")).data as Snapshot;
  if ((await invoke("get", "url")).trim() !== url.href) reject("Page changed. Take a fresh snapshot.");
  const { controls, headings, results, filters } = viewControls(url, data, prompt);
  const verification = verificationHeading.test(data.snapshot) ||
    (/(?:^|\.)google\.com$/.test(url.hostname) && /^\/sorry(?:\/|$)/.test(url.pathname)) ||
    Object.values(data.refs ?? {}).some(target =>
    ["button","checkbox","iframe"].includes(target.role) && verificationControl.test(target.name ?? ""));
  const page: BrowserPage = { digest:key(JSON.stringify([url.href, data.snapshot, data.refs])), controls: verification ? {} : controls };
  if (verification) page.verification = true;
  const text = verification ? verificationMessage :
    JSON.stringify({ origin: url.origin, untrustedPage: pageText(data.snapshot, results ? prompt : undefined) });
  return { page, text, data, url, headings, results, filters };
}

/** Require the referenced control itself to be an enabled, non-submitting
 * option. Ambiguous or unavailable DOM evidence keeps the approval gate. */
async function routineFilter(invoke: Invoke, selector: string, role: string) {
  try {
    const href = (await invoke("get","attr",selector,"href")).trim();
    if (href && href !== "null") return false;
    const type = (await invoke("get","attr",selector,"type")).trim().toLowerCase();
    if (type !== role && (!["","null","button"].includes(type) ||
        (await invoke("get","attr",selector,"role")).trim() !== role ||
        (await invoke("get","attr",selector,"aria-checked")).trim() !== "false")) return false;
    const box = JSON.parse(await invoke("get","box",selector,"--json")).data;
    const options = JSON.parse(await invoke("eval",filterMetadata,"--json")).data?.result;
    if (!Array.isArray(options) || options.length > 512) return false;
    const matches = options.filter(option => ["x","y","width","height"].every(field =>
      Number.isFinite(box[field]) && box[field] === option?.[field]));
    return matches.length === 1 && matches[0].role === role;
  } catch {
    return false;
  }
}

/** A model image is separate from a user screenshot. Restrict it to the
 * verified public search URL, mask editable content, and fail closed on redirects. */
export async function searchImage(page: Page, expected: string) {
  const initial = page.url();
  if (key(initial) !== expected || !/^https:/.test(initial)) return;
  const privateFields = page.locator('input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"],[role=dialog],dialog[open]');
  if (await privateFields.count()) return;
  const bytes = await page.screenshot({
    type:"jpeg", quality:60, timeout:4000, scale:"css",
    mask:[page.locator('input,textarea,select,[contenteditable],[role=textbox],[role=combobox],iframe,object,embed,canvas,video')],
  });
  if (bytes.length <= 240_000 && !await privateFields.count() && page.url() === initial) return bytes.toString("base64");
}

/** Only resolve an omitted site to a single user-supplied URL. Never use a
 * page-provided link as a search destination. */
async function searchSite(invoke: Invoke, request: BrowserRequest) {
  if (request.command.url) return destinationUrl(request.command.url);
  const sites = requestedSearchSites(request.prompt);
  const current = request.page && URL.parse((await invoke("get","url")).trim());
  const matches = current ? sites.filter(site => current.origin === site.origin) : sites;
  if (matches.length !== 1) reject("Specify the exact HTTPS website from the request as url for search.");
  return destinationUrl(matches[0].href);
}

/** Approval binds the run's exact action to a fresh observation of the same session. */
export async function operate(invoke: Invoke, session: string, request: BrowserRequest): Promise<BrowserObservation | BrowserReview> {
  const { command, prompt, permit, active } = request;
  const { action, ref, text } = command;
  if (!active()) reject("Run stopped.");
  if (request.page?.verification && !permit && ["open","search","scroll"].includes(action)) {
    return {page:request.page,text:verificationMessage};
  }
  function review(summary: string, preview: string, page?: string) {
    const stamp = key(JSON.stringify([session, action, command.url, ref, text, page]));
    if (permit === undefined) return { summary, preview, stamp };
    if (stamp !== permit) reject("Approval expired because the page changed. No action taken.");
  }
  let args: string[];
  let route: URL | undefined;
  let searchUrl: string | undefined;
  if (!permit && (action === "scroll" || action === "snapshot" || action === "click")) searchUrl = request.page?.searchUrl;
  if (action === "search") {
    if (permit || !text || !requestedTerm(prompt,text)) reject("Use a short literal search term supplied by the user.");
    if (request.research && !command.url) route = publicFallbackSearch(prompt,text);
    if (!route) {
      const site = await searchSite(invoke,request);
      if (!browsingUrl(site) || !requestedSearchSites(prompt).some(token => token.href === site.href)) {
        reject("Use a website supplied by the user.");
      }
      await publicPage(site.href);
      if (!active()) reject("Run stopped.");
      await invoke("open", site.href);
      const home = await inspect(invoke,prompt);
      if (home.page.verification) return {page:home.page,text:home.text};
      const current = home.url;
      if (current.origin === site.origin && browsingUrl(current) && active()) {
        const metadata = JSON.parse(await invoke("eval", searchMetadata, "--json").catch(() => "{}")).data?.result;
        route = discoveredSearch(current, metadata, text);
      }
      if (!route || changesState(route.pathname) || /%/.test(route.pathname) ||
          (await invoke("get","url")).trim() !== current.href) {
        return {page:home.page, text:"No verified search route. Use visible controls if appropriate. " + home.text};
      }
    }
    await publicPage(route.href);
    args = ["open", route.href];
  } else if (action === "open") {
    const url = destinationUrl(command.url ?? "");
    const explicit = requestedSearchSites(prompt).some(token => token.href === url.href);
    const indexed = request.sources?.some(source => URL.parse(source)?.href === url.href);
    const verifiedSearch = requestedSearchUrl(prompt,url);
    if (request.page?.verification) reject("Approval expired because the page changed. No action taken.");
    if (!permit && request.research && !explicit && !indexed && !verifiedSearch) {
      const targets = [...requestedSearchSites(prompt).map(site=>site.href), ...request.sources ?? []].slice(0,5);
      reject("Use an exact URL from the user request or web_search results for this lookup." +
        (targets.length ? " Try: " + JSON.stringify(targets) : " Use browser search with a short literal phrase from the user and omit url."));
    }
    if (permit || (!verifiedSearch && (!(explicit || indexed) || !browsingUrl(url)))) {
      const pending = review("Open a website in your saved browser?", url.href);
      if (pending) return pending;
    }
    await publicPage(url.href);
    if (verifiedSearch) route = url;
    args = ["open", url.href];
  } else if (action === "scroll") {
    args = ["scroll", "down", "600"];
  } else {
    const { page, data, url, text: snapshot, headings, results, filters } = await inspect(invoke, prompt);
    if (page.verification) {
      if (permit) reject("Approval expired because the page changed. No action taken.");
      return {page,text:snapshot};
    }
    if (action === "snapshot") return {
      page:{...page, searchUrl:searchUrl === key(url.href) ? searchUrl : undefined}, text:snapshot,
    };
    if (!ref || !/^@?e[0-9]{1,6}$/.test(ref)) reject("Use a reference from the latest snapshot.");
    let id = ref.replace(/^@/, "");
    const stale = page.digest !== request.page?.digest;
    function refreshed() {
      return { page, text:"Page changed. No action taken. Use these fresh references. " + snapshot };
    }
    if (stale) {
      if (permit) reject("Approval expired because the page changed. No action taken.");
      const identity = request.page?.controls?.[id];
      const fresh = identity && Object.keys(page.controls).find(candidate => page.controls[candidate] === identity);
      if (!fresh) return refreshed();
      id = fresh;
    }
    const target = data.refs?.[id];
    if (!target) reject("Use a reference from the latest snapshot.");
    const name = clean(target.name || headings[id] || "");
    if (!name || name.length > 200 || sensitive.test(name)) reject("Ask for handoff to use this control.");
    if (verificationControl.test(name)) reject(verificationMessage);
    if (/(?:buy now|pay now|place order|confirm purchase|transfer funds|send money)/i.test(name)) {
      reject("Ask for handoff to complete the payment manually.");
    }
    const label = target.role + " “" + name + "”";
    const selector = "@" + id;
    let routine = false;
    if (action === "fill" || action === "enter") {
      const type = (await invoke("get", "attr", selector, "type")).trim();
      const autocomplete = (await invoke("get", "attr", selector, "autocomplete")).trim();
      if (/password|file|hidden/i.test(type) || /password|one-time-code|cc-|webauthn/i.test(autocomplete)) {
        reject("Use handoff for sign-in or payment details.");
      }
      // Search inputs can send keystrokes to the site. Allow only literal,
      // short terms found in the request, outside URLs and sensitive prompts.
      routine = action === "fill" && !!text && searchField.test(name) && requestedTerm(prompt, text)
        && (type === "search" || (target.role === "searchbox" && /^(?:text|null)?$/.test(type)));
    }
    let destination = "";
    if (action === "click") {
      if (page.controls[id] && filters.has(id) && (target.role === "checkbox" || target.role === "radio")) {
        routine = await routineFilter(invoke,selector,target.role);
      } else if (target.role === "link") {
        const href = (await invoke("get","attr",selector,"href")).trim();
        const link = URL.parse(href, url);
        if (!link || !href || href === "null") reject("Use handoff for this link.");
        destination = destinationUrl(link.href).href;
        const nextPage = searchUrl === key(url.href) && searchPagination(url,link,name);
        if (nextPage) searchUrl = key(link.href);
        // Results on a verified public search route can point to external
        // sites. Navigate to the clean HTTPS href without running its handler.
        const searchResult = searchUrl === key(url.href) && link.origin !== url.origin &&
          browsingUrl(link) && !changesState(name);
        routine = nextPage || searchResult || browsingLink(url,link,name) || (results && filterLink(url,link,name,prompt));
      } else if (page.controls[id] && (headings[id] || target.role === "button") && (browsingUrl(url) || results)) {
        const type = (await invoke("get", "attr", selector, "type")).trim().toLowerCase();
        const href = (await invoke("get", "attr", selector, "href")).trim();
        // The full DOM text must match the heading. Never infer a form button's type.
        const safeType = headings[id] ? (!type || type === "null") &&
          (await invoke("get", "text", selector)).trim() === name : type === "button";
        routine = safeType && (!href || href === "null");
      }
      args = routine && destination ? ["open", destination] : ["click", selector];
    } else if (action === "fill" && ["textbox","searchbox","combobox"].includes(target.role) &&
        text && text.length <= 500 && !text.startsWith("-") && text === clean(text) && !sensitive.test(text)) {
      args = ["fill", selector, text];
    } else if (action === "enter" && ["textbox","searchbox","combobox"].includes(target.role)) {
      args = ["press", "Enter"];
      if (!stale && !permit && searchField.test(name)) {
        const term = (await invoke("get","value",selector)).trim();
        const field = (await invoke("get","attr",selector,"name")).trim();
        if (requestedTerm(prompt,term) && requestedSearchSites(prompt).some(site => site.origin === url.origin)) {
          const metadata = JSON.parse(await invoke("eval",searchMetadata,"--json").catch(() => "{}")).data?.result;
          route = discoveredSearch(url,metadata,term);
          if (route && route.searchParams.get(field) === term && !changesState(route.pathname)) {
            routine = true;
            destination = route.href;
            args = ["open", destination];
          }
        }
      }
    } else reject("Unsupported input. Use browser handoff for private fields.");
    if (stale && !routine) return refreshed();
    // Always validate an existing permit, even if a changed destination now looks routine.
    const pending = routine && permit === undefined ? undefined : review(
      action === "click" ? "Click this control?" : action === "fill" ? "Enter this text?" : "Press Enter in this field?",
      url.origin + "\n" + label + (destination ? "\nDestination: " + destination : "") + (action === "fill" ? "\nText: " + text : "") + "\nThis may submit information or change your account.", key(page.digest + destination));
    if (pending) return pending;
    if (destination) await publicPage(destination);
    if (action === "enter" && !routine) {
      if (!active()) reject("Run stopped.");
      await invoke("focus", selector);
    }
  }
  if (!active()) reject("Run stopped.");
  await invoke(...args);
  if (action === "fill" && (await invoke("get", "value", args[1])).trimEnd() !== text) {
    throw new Error("The field did not retain the requested text.");
  }
  const { page, text: snapshot, url } = await inspect(invoke, prompt);
  if (!page.verification && ((route && sameSearch(route,url)) || searchUrl === key(url.href))) page.searchUrl = key(url.href);
  return { page, text: action === "fill" ? "Field value verified. " + snapshot : snapshot };
}
