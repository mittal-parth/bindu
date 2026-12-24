/** Discover read-only searches from the current document without giving the model a script tool. */
export const sensitive = /password|passcode|one.time|verification code|security code|credit card|card number|cvv|\botp\b|\bpin\b|secret|api key/i;
const searchEngines = [
  {name:"google",origin:"https://www.google.com",path:"/search"},
  {name:"bing",origin:"https://www.bing.com",path:"/search"},
  {name:"duckduckgo",origin:"https://duckduckgo.com",path:"/"},
];

export function requestedUrls(prompt: string) {
  return (prompt.match(/https:\/\/[^\s<>"']+/gi) ?? []).map(token => URL.parse(token.replace(/[.,!?]+$/, "")))
    .filter((url): url is URL => !!url && !url.username && !url.password);
}

/** Resolve named search engines only when the user asks to use one. */
export function requestedSearchSites(prompt: string) {
  const sites = requestedUrls(prompt);
  for (const {name,origin} of searchEngines) {
    if (new RegExp("\\b(?:search (?:on |using )?" + name + "|(?:on|using) " + name + " for|go to " + name + ")\\b","i").test(prompt)) {
      if (!sites.some(site => site.origin === origin)) sites.push(new URL(origin));
    }
  }
  return sites;
}

/** Accept a standard search-engine URL only for a literal user query. */
export function requestedSearchUrl(prompt: string, url: URL) {
  const term = url.searchParams.get("q");
  return !!term && !url.hash && url.searchParams.size === 1 && requestedTerm(prompt,term) &&
    searchEngines.some(engine => url.origin === engine.origin && url.pathname === engine.path) &&
    requestedSearchSites(prompt).some(site => site.origin === url.origin);
}

/** A public fallback without a user-specified site starts on a fixed search route. */
export function publicFallbackSearch(prompt: string, term: string) {
  if (requestedSearchSites(prompt).length || !requestedTerm(prompt,term)) return;
  const engine = searchEngines[0];
  const url = new URL(engine.path,engine.origin);
  url.searchParams.set("q",term);
  return url;
}

/** Never source an automatic query from page content, a URL or part of a longer word. */
export function requestedTerm(prompt: string, term: string) {
  if (sensitive.test(prompt) || !/^(?:\p{L}[\p{L}\p{N} -]{1,79}|\d{1,4}\p{L}[\p{L}\p{N}-]{0,19})$/u.test(term) || term.trim() !== term) return false;
  const words = prompt.replace(/https?:\/\/\S+/gi, "");
  return new RegExp("(?<![\\p{L}\\p{N}@._-])" + term + "(?![\\p{L}\\p{N}@_-]|\\.\\w)", "iu").test(words);
}

/** Read only public search metadata. Do not interpolate
 * user or site input. Never collect form values, hidden fields or cookies. */
export const searchMetadata = String.raw`(() => {
  const routes = [];
  for (const input of document.querySelectorAll('form input[name],form textarea[name]')) {
    const form = input.form;
    if (!form || form.method !== 'get' || !['text','search','textarea'].includes(input.type) || input.disabled) continue;
    if (form.querySelector('input[type=password],input[type=file],[formmethod=post]')) continue;
    if (input.type === 'search' || input.getAttribute('role') === 'searchbox' || form.role === 'search'
        || /\bsearch\b/i.test([input.placeholder, input.getAttribute('aria-label'),form.action].join(' '))) {
      routes.push({action:form.action, field:input.name});
    }
  }
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    if (script.textContent.length > 100000) continue;
    try {
      const json = JSON.parse(script.textContent);
      for (const site of [].concat(json['@graph'] || json)) {
        if (site['@type'] !== 'WebSite') continue;
        for (const item of [].concat(site.potentialAction || [])) {
          if (item['@type'] !== 'SearchAction') continue;
          const template = item.target?.urlTemplate || item.target;
          if (typeof template !== 'string') continue;
          const url = new URL(template, location.href);
          const fields = Array.from(url.searchParams);
          if (fields.length !== 1 || !/^\{[\w-]+\}$/.test(fields[0][1])) continue;
          url.search = '';
          routes.push({action:url.href,field:fields[0][0]});
        }
      }
    } catch {}
  }
  return routes.slice(0,16);
})()`;

/** Match the live reference by its bounds without inserting a selector or any
 * user text into the script. Return only geometry and roles, never field values. */
export const filterMetadata = String.raw`(() => {
  function safeRole(node) {
    const native = node instanceof HTMLInputElement;
    const role = native ? node.type : node.getAttribute('role');
    if (native ? node.checked || node.indeterminate || (node.hasAttribute('role') && node.role !== role)
               : !node.matches('div,span,li,button[type=button]') || node.getAttribute('aria-checked') !== 'false') return null;
    const label = node.closest('label');
    if (label && label.control !== node) return null;
    // Some composite controls expose their accessible role on the wrapper.
    // Only accept a single matching native option with its own label.
    const children = node.querySelectorAll('a,button,input,select,textarea,[role],[contenteditable],[href],[formaction]');
    if (children.length) {
      const input = children[0];
      if (children.length !== 1 || !(input instanceof HTMLInputElement) || input.type !== role ||
          input.checked || input.indeterminate || input.form || input.matches(':disabled,[disabled],[aria-disabled=true],[form],[formaction]') ||
          input.hasAttribute('role') || input.closest('label')?.control !== input) return null;
    }
    for (const child of node.querySelectorAll('label')) {
      if (!child.control || child.control !== children[0]) return null;
    }
    if (!['checkbox','radio'].includes(role) || node.form || node.closest(
      'a, [href], [form], [formaction], form, [role=form], dialog, [role=dialog], [role=alertdialog], [role=link], [inert], :disabled, [disabled], [aria-disabled=true], [aria-hidden=true]'
    ) || node.parentElement?.closest('button, [role=button]')) return null;
    return role;
  }
  const options = [];
  for (const node of document.querySelectorAll('input[type=checkbox],input[type=radio],[role=checkbox],[role=radio]')) {
    const {x,y,width,height} = node.getBoundingClientRect();
    if (width <= 0 || height <= 0) continue;
    const hit = document.elementFromPoint(x + width/2, y + height/2);
    options.push({role:hit && !node.contains(hit) ? null : safeRole(node),x,y,width,height});
    if (options.length > 512) return [];
  }
  return options;
})()`;

/** Use one unambiguous search endpoint. Rebuild the GET with just the query. */
export function discoveredSearch(current: URL, metadata: unknown, text: string) {
  if (!Array.isArray(metadata)) return;
  const urls = new Set<string>();
  for (const entry of metadata.slice(0,16)) {
    if (typeof entry?.action !== "string" || typeof entry?.field !== "string") continue;
    const url = URL.parse(entry.action, current);
    if (!url || url.origin !== current.origin || url.username || url.password || url.search || url.hash) continue;
    if (!/^(?:q|s|k|key(?:word)?s?|search(?:_?(?:query|text|term|key))?|query|term|text|find)$/i.test(entry.field)) continue;
    if (!/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:search(?:[-_]?results?)?|find|catalog(?:ue)?|browse|results?|products?|s)(?:\.(?:html?|aspx?|php))?\/?$/i.test(url.pathname)
      && url.pathname !== "/") continue;
    url.searchParams.set(entry.field, text);
    urls.add(url.href);
  }
  if (urls.size === 1) return new URL([...urls][0]);
}

/** Match a requested option by complete label, including common rating thresholds. */
export function requestedFilter(prompt: string, label: string) {
  const value = label.replace(/\s*\([\d,.]+\)\s*$/, "").trim();
  const rating = /^([1-5])\s*(?:★|stars?)\s*(?:&|and|or)?\s*(?:above|up|higher|\+)?$/i.exec(value);
  if (rating) return new RegExp("\\b" + rating[1] + "[- ]*(?:stars?\\b|★)","i").test(prompt);
  return requestedTerm(prompt, value);
}

/** Batch requests can only search a short list of explicit public homepages.
 * Each site still goes through the normal search route and DNS checks. */
export function searchSites(prompt: string, text?: string) {
  if (!text || !requestedTerm(prompt,text) || !/\b(?:all|each|every|both|across)\s+(?:(?:the|of|these|following|provided|two|three|four|five|[2-5])\s+){0,4}(?:stores?|shops?|sites?|websites?|homepages?|urls?)\b/i.test(prompt)) return [];
  const sites = requestedUrls(prompt);
  if (sites.length < 2 || sites.length > 5 || sites.some(site=>site.href !== site.origin+"/")) return [];
  const urls = [...new Set(sites.map(site=>site.href))];
  return urls.length === sites.length ? urls : [];
}

/** A results page may normalize its trailing slash and attach display options.
 * Never loosen the checks on the origin, route, term or other parameters. */
export function sameSearch(route: URL, current: URL) {
  if (current.origin !== route.origin || current.hash || current.username || current.password ||
      current.pathname.replace(/\/$/,"") !== route.pathname.replace(/\/$/,"") ||
      route.searchParams.size !== 1) return false;
  const [[field,term]] = route.searchParams;
  if (current.searchParams.get(field) !== term) return false;
  for (const [name,value] of current.searchParams) {
    if (current.searchParams.getAll(name).length !== 1) return false;
    if (name === field) continue;
    if (/^(?:p|page|page[_-]?(?:size|no|number)|limit|offset|per[_-]?page)$/i.test(name) && /^\d{1,6}$/.test(value)) continue;
    if (/^page[_-]?type$/i.test(name) && /^(?:number|numeric|offset|cursor|listing|search|browse|catalog|products?|results?|grid|list)$/i.test(value)) continue;
    return false;
  }
  return true;
}

/** Follow numbered result pages only when the verified query is unchanged. */
export function searchPagination(current: URL, target: URL, label: string) {
  if (current.origin !== target.origin || target.hash || target.username || target.password ||
      !/^(?:next|previous|prev|page \d{1,5}|\d{1,5})(?: page)?$/i.test(label.trim())) return false;
  const base = current.pathname.replace(/\/page\/\d+\/?$/i,"").replace(/\/$/,"");
  if (target.pathname !== current.pathname && !(target.pathname.startsWith(base+"/") &&
      /^\/page\/[1-9]\d{0,4}\/?$/i.test(target.pathname.slice(base.length)))) return false;
  const keys = new Set([...current.searchParams.keys(),...target.searchParams.keys()]);
  for (const name of keys) {
    const before = current.searchParams.getAll(name);
    const after = target.searchParams.getAll(name);
    if (before.length > 1 || after.length !== 1) return false;
    if (before[0] === after[0]) continue;
    if (!/^(?:p|page|page[_-]?(?:no|number)|offset)$/i.test(name) || !/^\d{1,6}$/.test(after[0])) return false;
  }
  return target.href !== current.href;
}
