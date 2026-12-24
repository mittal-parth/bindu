/** Test the browser command boundary without a browser, network, or credentials. */
import assert from "node:assert/strict";
import test from "node:test";
import dns from "node:dns/promises";
import { chromium } from "playwright";
import { discoveredSearch, filterMetadata, searchMetadata, searchSites, requestedTerm, sameSearch, searchPagination } from "./browser-search.js";
import { key } from "./store.js";
import { operate, pageText, publicPage, searchImage, type BrowserAction } from "./automation.js";

test("navigation blocks private addresses, credentials and special protocols", async t => {
  t.mock.method(dns, "lookup", async () => [{address:"8.8.8.8"}, {address:"::ffff:127.0.0.1"}]);
  for (const url of ["file:///etc", "javascript:alert(1)", "data:text/html,x", "http://example.com/",
    "https://user:pass@example.com", "https://127.1", "https://0x7f000001/", "https://[::1]",
    "https://metadata.local", "https://example.com:1234", "https://mixed.example.com/"]) {
    await assert.rejects(publicPage(url), {status:400});
  }
});

test("snapshots omit field values, child text and private labels and have a size limit", () => {
  const page = pageText('- textbox "Email" [ref=e2]: private@site\n  - StaticText "private@site"\n- StaticText "API key: 123"\n- button "Go" [ref=e3]');
  assert.equal(page,'- textbox "Email" [ref=e2]\n- button "Go" [ref=e3]');
  assert.ok(pageText("x".repeat(20_000)).length <= 12000);
});

test("a browser approval is specific to the session, target, page and text", async t => {
  t.mock.method(dns, "lookup", async () => [{address:"8.8.8.8"}]);
  const calls: string[][] = [];
  let name = "City";
  let destination = "/checkout";
  let fieldType = "text";
  const invoke = async (...args: string[]) => {
    if (args[0] === "snapshot") return JSON.stringify({ data:{snapshot:"form",refs:{
      e1:{role:"textbox",name}, e2:{role:"link",name:"Next"}, e3:{role:"button",name:"Pay now"},
    }}});
    if (args[1] === "url") return "https://example.org/";
    if (args[1] === "attr") return args[3] === "href" ? destination : fieldType;
    if (args[1] === "value") return "Mumbai";
    calls.push(args);
    return "";
  };
  const base = {prompt:"Go to https://example.org/", active:()=>true};
  const observation = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
  assert.ok("page" in observation);
  const request = {...base,page:observation.page,command:{action:"fill",ref:"@e1",text:"Mumbai"} as BrowserAction};
  const decision = await operate(invoke,"s",request);
  assert.ok("stamp" in decision);
  assert.match(decision.preview,/example.org[\s\S]*City[\s\S]*Mumbai/);
  const approved = {...request,permit:decision.stamp};
  await assert.rejects(operate(invoke,"other",approved));
  await assert.rejects(operate(invoke,"s",{...approved,active:()=>false}));
  for (const text of ["London", "--cdp", "abc\nxyz"]) {
    await assert.rejects(operate(invoke,"s",{...approved,command:{...request.command,text}}));
  }
  for (const ref of ["body","e3","e1 --json","e1\n"]) {
    await assert.rejects(operate(invoke,"s",{...request,command:{action:"click",ref}}));
  }
  const link = {...request, command:{action:"click" as const,ref:"e2"}};
  const review = await operate(invoke,"s",link);
  assert.ok("stamp" in review);
  destination = "/page/2/";
  await assert.rejects(operate(invoke,"s",{...link,permit:review.stamp}));
  name = "Password";
  await assert.rejects(operate(invoke,"s",approved));
  name = "City";
  fieldType = "password";
  await assert.rejects(operate(invoke,"s",approved), /handoff/);
  fieldType = "text";
  await assert.rejects(operate(invoke,"s",{...base,command:{action:"open",url:"https://example.org/?token=abc"}}), /handoff/);
  const other = await operate(invoke,"s",{...base,command:{action:"open",url:"https://other.org/"}});
  assert.ok("stamp" in other);
  assert.deepEqual(calls,[]);
  await operate(invoke,"s",approved);
  assert.deepEqual(calls,[["fill","@e1","Mumbai"]]);
});

test("routine navigation runs autonomously while consequential or ambiguous controls wait", async t => {
  t.mock.method(dns, "lookup", async () => [{address:"8.8.8.8"}]);
  const actions: string[][] = [];
  const base = {prompt:"Find blue chairs on https://example.org/", active:()=>true};
  async function perform(role: string, name: string, attribute: string, action: BrowserAction["action"] = "click", text?: string) {
    actions.length = 0;
    const invoke = async (...args: string[]) => {
      if (args[0] === "snapshot") return JSON.stringify({data:{snapshot:"items",refs:{e1:{name,role}}}});
      if (args[1] === "url") return "https://example.org/";
      if (args[1] === "attr") return args[3] === "autocomplete" || (args[3] === "href" && role === "button") ? "" : attribute;
      if (args[1] === "value") return text ?? "";
      actions.push(args);
      return "";
    };
    const observation = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
    assert.ok("page" in observation);
    return operate(invoke,"s",{...base,page:observation.page,command:{action,ref:"e1",text}});
  }
  for (const [name, href] of [["Next →","/page/2/"],["2","?page=2"],["Blue chairs","/products/blue-chairs"],
    ["Pricing","/pricing"],["Contact information","/contact"],["Support","/support"],["Library reference","/reference/library"]]) {
    assert.ok("page" in await perform("link",name,href));
    assert.deepEqual(actions,[["open", new URL(href,"https://example.org/").href]]);
  }
  assert.ok("page" in await perform("button","Show more","button"));
  assert.deepEqual(actions,[["click","@e1"]]);
  assert.ok("page" in await perform("searchbox","Search","search","fill","blue chairs"));
  assert.deepEqual(actions,[["fill","@e1","blue chairs"]]);
  for (const [role, name, attr] of [
    ["button","Show more","submit"], ["button","Load more",""], ["button","Submit","button"],
    ["button","Send","button"], ["button","Continue","button"], ["button","Delete","button"],
    ["link","Next","/destroy/1"], ["link","Next","/checkOut"], ["link","Next","/checkout"], ["link","Next","/products/%64elete"],
    ["link","Next","/page/2/?action=pay"], ["link","Next","https://other.org/page/2/"],
    ["link","Confirm","/docs/guide"], ["link","Add to cart","/products/1"], ["link","Next","/sign_out"],
  ]) {
    assert.ok("stamp" in await perform(role,name,attr),name+" "+attr);
    assert.deepEqual(actions,[]);
  }
  await assert.rejects(perform("button","Place order","button"),/handoff/);
  assert.ok("stamp" in await perform("searchbox","Search","search","fill","private page data"));
  assert.ok("stamp" in await perform("searchbox","Search","search","fill","example"));
  assert.ok("stamp" in await perform("searchbox","Search","submit","fill","blue chairs"));
  assert.ok("stamp" in await perform("searchbox","Search","search","enter"));
  assert.deepEqual(actions,[]);
});

test("a named Google search and Enter on a verified GET search need no approval", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  let url = "https://www.google.com/";
  let route = "/search";
  let value = "ceramic mugs";
  const mutations: string[][] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return url;
    if (args[1] === "value") return value;
    if (args[1] === "attr") return args[3] === "name" ? "q" : args[3] === "type" ? "search" : "";
    if (args[0] === "snapshot") return JSON.stringify({data:{snapshot:'- searchbox "Search" [ref=e1]',refs:{e1:{role:"searchbox",name:"Search"}}}});
    if (args[0] === "eval") return JSON.stringify({data:{result:[{action:route,field:"q"}]}});
    mutations.push(args);
    if (args[0] === "open") url = args[1];
    return "";
  };
  const base = {prompt:"Use the browser to search Google for ceramic mugs.",active:()=>true};
  const search = await operate(invoke,"s",{...base,command:{action:"search",text:value}});
  assert.ok("page" in search);
  assert.deepEqual(mutations,[["open","https://www.google.com/"],["open","https://www.google.com/search?q=ceramic+mugs"]]);
  mutations.length = 0;
  url = "https://www.google.com/";
  const home = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
  assert.ok("page" in home);
  const enter = {...base,page:home.page,command:{action:"enter",ref:"e1"} as const};
  assert.ok("page" in await operate(invoke,"s",enter));
  assert.deepEqual(mutations,[["open","https://www.google.com/search?q=ceramic+mugs"]]);
  mutations.length = 0;
  const direct = {...base,command:{action:"open",url:"https://www.google.com/search?q=ceramic+mugs"} as const};
  assert.ok("page" in await operate(invoke,"s",direct));
  assert.deepEqual(mutations,[["open",direct.command.url]]);
  mutations.length = 0;
  url = "https://www.google.com/";
  for (const unsafe of ["/checkout","https://other.org/search","/search?submit=1"]) {
    route = unsafe;
    assert.ok("stamp" in await operate(invoke,"s",enter));
  }
  route = "/search";
  value = "private query";
  assert.ok("stamp" in await operate(invoke,"s",enter));
  assert.deepEqual(mutations,[]);
});

test("only exact indexed public destinations open autonomously after fallback", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const opened: string[] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return opened.at(-1) ?? "https://example.org/";
    if (args[0] === "snapshot") return JSON.stringify({data:{snapshot:"Article"}});
    opened.push(args[1]);
    return "";
  };
  const sources = ["https://docs.example.org/reference/library","https://docs.example.org/checkout","https://docs.example.org/?action=pay"];
  const open = (url: string) => operate(invoke,"s",{prompt:"Look up the library",sources,active:()=>true,command:{action:"open",url}});
  assert.ok("page" in await open(sources[0]));
  for (const url of [sources[1],sources[2],sources[0]+"/new","https://other.org/"]) {
    assert.ok("stamp" in await open(url),url);
  }
  assert.deepEqual(opened,[sources[0]]);
});

test("public fallback can search with a literal user term when there is no site URL", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const opened: string[] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return opened.at(-1) ?? "https://www.google.com/";
    if (args[0] === "snapshot") return JSON.stringify({data:{snapshot:"Results"}});
    assert.equal(args[0],"open");
    opened.push(args[1]);
    return "";
  };
  const base = {prompt:"Find the official SQLite documentation link.",active:()=>true};
  const command = {action:"search",text:"SQLite documentation"} as const;
  await assert.rejects(operate(invoke,"s",{...base,command}));
  await assert.rejects(operate(invoke,"s",{...base,command:{...command,text:"private page data"},research:true}));
  await assert.rejects(operate(invoke,"s",{...base,command:{...command,url:"https://other.org/"},research:true}));
  assert.deepEqual(opened,[]);
  const result = await operate(invoke,"s",{...base,command,research:true});
  const url = "https://www.google.com/search?q=SQLite+documentation";
  assert.ok("page" in result && result.page?.searchUrl === key(url));
  assert.deepEqual(opened,[url]);
});

test("human verification stops page actions and leaves a fresh snapshot for hand-back", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  let snapshot = '- heading "Verify you are human" [ref=e1]\n- link "Next" [ref=e2]';
  const actions: string[] = [];
  const url = "https://example.org/";
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return url;
    if (args[0] === "snapshot") return JSON.stringify({data:{snapshot,refs:{e2:{role:"link",name:"Next"}}}});
    actions.push(args.join(" "));
    return "";
  };
  const base = {prompt:"Search https://example.org/ for chairs",active:()=>true};
  const first = await operate(invoke,"s",{...base,command:{action:"search",text:"chairs"}});
  assert.ok("page" in first && first.page?.verification);
  assert.doesNotMatch(first.text,/ref=e/);
  for (const action of ["open","search","scroll","click","fill","enter"] as const) {
    const result = await operate(invoke,"s",{...base,page:first.page,command:{action,ref:"e2",url,text:"chairs"}});
    assert.ok("text" in result && /handoff/.test(result.text));
  }
  assert.deepEqual(actions,["open "+url]);
  snapshot = '- heading "Product results"\n- link "Next" [ref=e2]';
  const returned = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
  assert.ok("page" in returned && !returned.page?.verification);
  assert.match(returned.text,/Product results/);
});

test("a stale view reference follows a unique match, never a replacement, duplicate or submit", async t => {
  t.mock.method(dns, "lookup", async () => [{address:"8.8.8.8"}]);
  const clicked: string[] = [];
  let url = "https://example.org/";
  let type = "button";
  const more = {role:"button",name:"Show more"};
  let refs: Record<string,typeof more> = {e1:more};
  const invoke = async (...args: string[]) => {
    if (args[0] === "snapshot") return JSON.stringify({data:{snapshot:"page",refs}});
    if (args[1] === "url") return url;
    if (args[1] === "attr") return args[3] === "type" ? type : "";
    clicked.push(args.join(" "));
    return "";
  };
  const base = {active:()=>true, prompt:"Show me more"};
  const first = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
  assert.ok("page" in first);
  const click = () => operate(invoke,"s",{...base,page:first.page,command:{action:"click",ref:"e1"}});
  refs = {e1:{role:"button",name:"Submit"},e2:more};
  await click();
  assert.deepEqual(clicked,["click @e2"]);
  type = "submit";
  const changed = await click();
  assert.ok("text" in changed && changed.text.includes("No action taken"));
  type = "button";
  refs.e3 = more;
  await click();
  delete refs.e3;
  url += "another";
  await click();
  assert.deepEqual(clicked,["click @e2"]);
});

test("a login popup can be dismissed after a refresh only with the same button context", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const base = {active:()=>true,prompt:"Visit https://shop.example.org/"};
  let ref = "e3", context = "Login";
  const calls: string[][] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return "https://shop.example.org/";
    if (args[0] === "snapshot") return JSON.stringify({data:{
      snapshot:'- generic\n  - button "✕" [ref='+ref+']\n  - StaticText "' + context + '"',
      refs:{[ref]:{role:"button",name:"✕"}}
    }});
    if (args[1] === "attr") return args[3] === "type" ? "button" : "";
    calls.push(args);
    return "";
  };
  const snap = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
  assert.ok("page" in snap);
  const click = () => operate(invoke,"s",{...base,page:snap.page,command:{action:"click",ref:"e3"}});
  ref = "e4";
  assert.ok("page" in await click());
  context = "Cancel booking";
  const result = await click();
  assert.ok("text" in result && result.text.includes("No action taken"));
  assert.deepEqual(calls,[["click","@e4"]]);
});

test("discover search forms and structured data in Chromium without submitting a form or copying hidden fields", async () => {
  const browser = await chromium.launch({executablePath:process.env.BINDU_CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    const home = new URL("https://shop.example.org/");
    async function discover(markup: string) {
      await page.setContent('<base href="'+home.href+'">'+markup);
      const metadata = await page.evaluate(searchMetadata);
      assert.doesNotMatch(JSON.stringify(metadata), /private-value/);
      return discoveredSearch(home,metadata,"blue chairs")?.href;
    }
    const form = '<form action="/find"><input name="query" type="search"><input name="csrf" type="hidden" value="private-value"></form>';
    assert.equal(await discover(form),home+"find?query=blue+chairs");
    assert.equal(await discover(form+form),home+"find?query=blue+chairs");
    assert.equal(await discover('<form action="/search"><textarea name="q" aria-label="Search"></textarea></form>'),home+"search?q=blue+chairs");
    for (const unsafe of [
      form.replace("<form","<form method=post"),form.replace("/find","https://other.example.org/find"),
      form.replace("/find","/find?submit=true"),form.replace("/find","/checkout"),form.replace("query","redirect"),
      form.replace("<form",'<form role="search"').replace("</form>",'<input type=password></form>'),
      form + form.replace("/find","/search")
    ]) assert.equal(await discover(unsafe),undefined);
    assert.equal(await discover('<script type="application/ld+json">'+JSON.stringify({
      "@type":"WebSite",potentialAction:{"@type":"SearchAction",target:{urlTemplate:home+"catalog?term={product}"}}
    })+'</script>'),home+"catalog?term=blue+chairs");
  } finally { await browser.close(); }
});

test("the browser only searches a user-provided page for literal terms using a fixed metadata reader", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const url = "https://catalog.example.org/";
  const base = {active:()=>true,prompt:"Find blue chairs on "+url};
  let route = "/search";
  const opened: string[] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return opened.at(-1) ?? url;
    if (args[0] === "snapshot") return JSON.stringify({data:{snapshot:"store"}});
    if (args[0] === "eval") {
      assert.deepEqual(args,["eval",searchMetadata,"--json"]);
      return JSON.stringify({data:{result:[{action:route,field:"q"}]}});
    }
    assert.equal(args[0],"open");
    opened.push(args[1]);
    return "";
  };
  const command = {action:"search",url,text:"blue chairs"} as const;
  for (const unsafe of [{text:"private"},{text:"chairs&pay"},{url:url+"delete"},{url:"https://other.example.org/"}]) {
    await assert.rejects(operate(invoke,"s",{...base,command:{...command,...unsafe}}));
  }
  assert.deepEqual(opened,[]);
  await operate(invoke,"s",{...base,command});
  assert.deepEqual(opened,[url,url+"search?q=blue+chairs"]);
  route = "https://other.example.org/search";
  const result = await operate(invoke,"s",{...base,command});
  assert.ok("text" in result && result.text.includes("No verified search route"));
  assert.equal(opened.length,3);
  const guess = await operate(invoke,"s",{...base,command:{action:"open",url:url+"find?q=blue+chairs"}});
  assert.ok("stamp" in guess);
});

test("filters require an observed results context and user-requested options", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const base = {active:()=>true,prompt:"Find blue chairs from Acme with 3 stars or higher on https://store.example.org/"};
  let url = "https://store.example.org/find?q=chairs";
  let href = "?q=chairs&brand=Acme";
  let context = '- heading "Brand"';
  const calls: string[][] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return url;
    if (args[0] === "snapshot") return JSON.stringify({data:{
      snapshot:['- heading "Filters"',context,'  - checkbox "Acme (10)" [checked=false, ref=e1]',
        '  - checkbox "Another" [checked=false, ref=e2]','- generic [ref=e3] clickable [onclick]',
        '  - StaticText "Customer ratings"','  - checkbox "3 stars & up" [checked=false, ref=e4]',
        '  - checkbox "5 stars" [checked=false, ref=e5]','- link "Acme" [ref=e6]','- StaticText "$42"'].join("\n"),
      refs:{e1:{role:"checkbox",name:"Acme (10)"},e2:{role:"checkbox",name:"Another"},e3:{role:"generic"},
        e4:{role:"checkbox",name:"3 stars & up"},e5:{role:"checkbox",name:"5 stars"},e6:{role:"link",name:"Acme"}}
    }});
    if (args[1] === "attr") return args[2]==="@e6" ? href : args[3]==="type" && args[2]!=="@e3" ? "checkbox" : "";
    if (args[1] === "text") return "Customer ratings";
    const bounds = {x:12,y:40,width:30,height:25};
    if (args[1] === "box") return JSON.stringify({data:bounds});
    if (args[0] === "eval") {
      assert.deepEqual(args,["eval",filterMetadata,"--json"]);
      return JSON.stringify({data:{result:[{role:"checkbox",...bounds}]}});
    }
    calls.push(args);
    return "";
  };
  async function click(ref:string) {
    const snap = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
    assert.ok("page" in snap);
    return operate(invoke,"s",{...base,page:snap.page,command:{action:"click",ref}});
  }
  for (const ref of ["e1","e3","e4","e6"]) assert.ok("page" in await click(ref));
  assert.deepEqual(calls,[["click","@e1"],["click","@e3"],["click","@e4"],["open",url+"&brand=Acme"]]);
  calls.length = 0;
  for (const ref of ["e2","e5"]) assert.ok("stamp" in await click(ref));
  for (href of ["?q=chairs&brand=Acme&delete=1","?q=chairs&brand=Other","https://store.example.org/checkout"]) {
    assert.ok("stamp" in await click("e6"));
  }
  context = '- form "Subscribe"';
  assert.ok("stamp" in await click("e1"));
  url = "https://store.example.org/account";
  assert.ok("stamp" in await click("e4"));
  assert.deepEqual(calls,[]);
});

test("nested filter options require a unique live control and stay out of unrelated sections", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const url = "https://catalog.example.org/";
  const base = {active:()=>true,prompt:"Filter results for blue on "+url};
  const bounds = {x:8,y:10,width:100,height:20};
  const option = {...bounds,role:"radio"};
  let metadata: unknown = [option];
  let heading = '- generic [ref=e1] clickable [onclick]';
  let section = '- group';
  let attributes = "ref=e2, checked=false";
  let name = "Blue";
  let clicks = 0;
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return url;
    if (args[0] === "snapshot") return JSON.stringify({data:{
      snapshot:['- heading "Results"','- navigation','  '+heading,'    - StaticText "Colour"',
        '  '+section,'    - radio "' + name + '" [' + attributes + ']','- StaticText "£22"'].join("\n"),
      refs:{e1:{role:"generic"},e2:{role:"radio",name}}
    }});
    if (args[1] === "attr") return args[3] === "role" ? "radio" : args[3] === "aria-checked" ? "false" : "";
    if (args[1] === "box") return JSON.stringify({data:bounds});
    if (args[0] === "eval") return JSON.stringify({data:{result:metadata}});
    assert.deepEqual(args,["click","@e2"]);
    clicks++;
    return "";
  };
  async function click() {
    const snap = await operate(invoke,"s",{...base,command:{action:"snapshot"}});
    assert.ok("page" in snap);
    return operate(invoke,"s",{...base,page:snap.page,command:{action:"click",ref:"e2"}});
  }
  assert.ok("page" in await click());
  heading = '- button "toggle Colour" [ref=e1]';
  section = '- generic';
  assert.ok("page" in await click());
  for (metadata of [null, [], [option,{...option,role:null}], [{...option,x:1}], [{...option,role:"checkbox"}]]) {
    assert.ok("stamp" in await click());
  }
  metadata = [option];
  for (section of ['- form "Consent"','- dialog "Preferences"','- group "Subscriptions"','- heading "Notifications"']) {
    assert.ok("stamp" in await click());
  }
  section = '- group';
  for (attributes of ["checked=true, ref=e2","disabled, checked=false, ref=e2","ref=e2"]) {
    assert.ok("stamp" in await click());
  }
  name = "Verify you are human";
  await assert.rejects(click(),/Human verification/);
  assert.equal(clicks,2);
});

test("Chromium distinguishes unchecked filters from form, navigation and consent controls", async () => {
  const browser = await chromium.launch({executablePath:process.env.BINDU_CHROMIUM_PATH});
  try {
    const page = await browser.newPage();
    const custom = '<div role="checkbox" aria-checked="false">Blue</div>';
    await page.setContent([
      '<input type="checkbox">',custom,'<button type="button" role="radio" aria-checked="false">Large</button>',
      '<input type="checkbox" checked>','<input type="radio" disabled>',
      '<div role="checkbox">Unknown</div>','<div role="checkbox" aria-checked="true">Selected</div>',
      '<button role="radio" aria-checked="false">Submit</button>',
      '<form method="post">'+custom+'</form>','<a href="/save">'+custom+'</a>',
      '<div role="dialog">'+custom+'</div>','<div aria-disabled="true">'+custom+'</div>'
    ].join(""));
    const options = await page.evaluate(filterMetadata) as {role:string|null}[];
    assert.equal(options.length,12);
    assert.deepEqual(options.map(o=>o.role).filter(Boolean),["checkbox","checkbox","radio"]);

    const wrapped = (inputs:string) => custom.replace("Blue","<label>"+inputs+"Blue</label>");
    const check = '<input type="checkbox">';
    await page.setContent([wrapped(check),wrapped(check+check),wrapped('<input type="radio">'),
      wrapped('<input type="checkbox" checked>'),wrapped('<input type="checkbox" disabled>'),
      wrapped('<input type="checkbox" form="prefs">'),wrapped(check+'<a href="/save">Save</a>'),
      '<form id="prefs"></form>'].join(""));
    const composite = await page.evaluate(filterMetadata) as {role:string|null;width:number}[];
    assert.deepEqual(composite.filter(o=>o.width>50).map(o=>o.role),["checkbox",null,null,null,null,null,null]);
  } finally { await browser.close(); }
});

test("large result trees keep requested and selected filters and omit unrelated option subtrees", () => {
  const tree = [
    '- heading "Brand"', '  - checkbox "Green" [checked=true, ref=e1]',
    ...Array.from({length:400},(_,i)=>'  - checkbox "Other" [checked=false, ref=e'+(10+i)+']\n    - StaticText "Extra"'),
    '  - checkbox "Blue" [checked=false, ref=e2]','- StaticText "Item $40"'
  ].join("\n");
  const text = pageText(tree,"Filter for blue");
  assert.match(text,/Green/);
  assert.match(text,/Blue/);
  assert.match(text,/Item \$40/);
  assert.doesNotMatch(text,/Other|Extra/);
  assert.ok(text.length<=12000);
});

test("search uses only explicit sites and literal model identifiers", async t => {
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const first = "https://one.example.org/";
  const second = "https://two.example.org/";
  const prompt = "Check both shops "+first+" "+second+" for processor 7600X.";
  assert.deepEqual(searchSites(prompt,"7600X"),[first,second]);
  for (const text of ["7600","600X","7600X extra","7600X&send","two"]) assert.deepEqual(searchSites(prompt,text),[]);
  for (const unsafe of [prompt.replace("both","these"),prompt+" password",prompt+ " "+first,
    prompt.replace(second,second+"profile"),prompt.replace(first,"https://alice@one.example.org/")]) {
    assert.deepEqual(searchSites(unsafe,"7600X"),[]);
  }
  assert.equal(requestedTerm("Look up 123456","123456"),false);
  const command = {action:"search",text:"7600X"} as const;
  const base = {command,prompt,active:()=>true};
  let current = first+"search?q=old";
  const opened:string[]=[];
  const invoke = async (...args:string[]) => {
    if (args[1]==="url") return current;
    if (args[0]==="eval") return JSON.stringify({data:{result:[{action:"/search",field:"q"}]}});
    if (args[0]==="snapshot") return JSON.stringify({data:{snapshot:"results"}});
    assert.equal(args[0],"open");
    current=args[1];
    opened.push(current);
    return "";
  };
  await assert.rejects(operate(invoke,"s",base),/exact HTTPS website/);
  const result = await operate(invoke,"s",{...base,page:{digest:"d",controls:{}}});
  assert.ok("page" in result && result.page?.searchUrl === key(first+"search?q=7600X"));
  current=second+"account";
  const changed=await operate(invoke,"s",{...base,page:result.page,command:{action:"snapshot"}});
  assert.ok("page" in changed && !changed.page?.searchUrl);
  assert.deepEqual(opened,[first,first+"search?q=7600X"]);
});

test("model images mask fields and frames and reject private or changed pages",async()=>{
  const browser=await chromium.launch({executablePath:process.env.BINDU_CHROMIUM_PATH});
  try {
    const page=await browser.newPage();
    const url="https://catalog.example.org/search?q=hat";
    await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:
      '<p>Hat</p><input value="first"><iframe srcdoc="first"></iframe><div contenteditable>first</div>'}));
    await page.goto(url);
    const image=await searchImage(page,key(url));
    assert.ok(image && image.startsWith("/9j/"));
    await page.locator("input").fill("second");
    await page.locator("[contenteditable]").fill("second");
    await page.locator("iframe").evaluate(frame=>frame.setAttribute("srcdoc","second"));
    await page.locator("body").click({position:{x:1,y:1}});
    assert.equal(await searchImage(page,key(url)),image);
    assert.equal(await searchImage(page,key(url+"2")),undefined);
    for (const html of ['<input type="password">','<input autocomplete="one-time-code">','<input autocomplete="cc-number">','<div role="dialog"></div>']) {
      await page.setContent(html);
      assert.equal(await searchImage(page,key(url)),undefined);
    }
  } finally { await browser.close(); }
});

test("only equivalent search redirects can supply images or qualify for safe pagination",()=>{
  const origin="https://catalog.example.org";
  const route=new URL("/search/?q=blue+chairs",origin);
  const actual=new URL("/search?q=blue%20chairs&page_size=20&page_no=1&page_type=list",origin);
  assert.ok(sameSearch(route,actual));
  assert.ok(sameSearch(route,new URL("/search?q=blue+chairs&pageType=number&page=2",origin)));
  assert.ok(sameSearch(route,route));
  for (const url of ["/checkout?q=blue+chairs","/search?q=blue+chairs&next=/pay","/search?q=blue+chairs#private",
    "/search?q=Other","/search?q=blue+chairs&q=Other","/search?q=blue+chairs&page_type=account",
    "/search?q=blue+chairs&page_size=all","https://other.example.org/search?q=blue+chairs"]) {
    assert.equal(sameSearch(route,new URL(url,origin)),false);
  }
  const next=new URL(actual);
  next.searchParams.set("page_no","2");
  assert.ok(searchPagination(actual,next,"Next"));
  assert.ok(searchPagination(route,new URL("/search/page/2/?q=blue+chairs",origin),"Page 2"));
  for (const url of ["/search/page/2/?q=green","/search/page/2/?q=blue+chairs&confirm=1",
    "/search/page/2/?q=blue+chairs&q=other","/search?q=blue+chairs&offset=all","/search/page/2/delete?q=blue+chairs",
    "https://other.example.org/search/page/2/?q=blue+chairs","/search/page/2/"]) {
    assert.equal(searchPagination(route,new URL(url,origin),"Next"),false);
  }
  assert.equal(searchPagination(actual,next,"Submit"),false);
});

test("numbered search links need the exact verified page and open without click handlers",async t=>{
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  let url="https://catalog.example.org/?s=table";
  const destination="https://catalog.example.org/page/2/?s=table";
  const invoke=async (...args:string[])=>{
    if (args[1]==="url") return url;
    if (args[0]==="snapshot") return JSON.stringify({data:{snapshot:'- link "Page 2" [ref=e1]',refs:{e1:{role:"link",name:"Page 2"}}}});
    if (args[1]==="attr") return destination;
    assert.deepEqual(args,["open",destination]);
    url=destination;
    return "";
  };
  const base={prompt:"Look up table on https://catalog.example.org/",active:()=>true};
  const snap=await operate(invoke,"s",{...base,command:{action:"snapshot"}});
  assert.ok("page" in snap && snap.page);
  const command={action:"click",ref:"e1"} as const;
  assert.ok("stamp" in await operate(invoke,"s",{...base,command,page:snap.page}));
  const result=await operate(invoke,"s",{...base,command,page:{...snap.page,searchUrl:key(url)}});
  assert.ok("page" in result && result.page?.searchUrl===key(destination));
  assert.equal(url,destination);
});

test("only clean external links from a verified search route open without review", async t=>{
  t.mock.method(dns,"lookup",async()=>[{address:"8.8.8.8"}]);
  const results = "https://www.google.com/search?q=SQLite+documentation";
  let url = results;
  let destination = "https://sqlite.org/docs.html";
  const opened: string[] = [];
  const invoke = async (...args:string[]) => {
    if (args[1] === "url") return url;
    if (args[1] === "attr") return destination;
    if (args[0] === "snapshot") return JSON.stringify({data:{
      snapshot:'- link "SQLite Documentation" [ref=e1]',refs:{e1:{role:"link",name:"SQLite Documentation"}},
    }});
    assert.equal(args[0],"open");
    opened.push(args[1]);
    url = args[1];
    return "";
  };
  const base = {prompt:"Search Google for SQLite documentation",active:()=>true};
  const first = await operate(invoke,"s",{...base,command:{action:"open",url:results}});
  assert.ok("page" in first && first.page?.searchUrl);
  const click = {...base,page:first.page,command:{action:"click",ref:"e1"} as const};
  for (const unsafe of ["https://sqlite.org/checkout","https://sqlite.org/?action=delete"]) {
    destination = unsafe;
    assert.ok("stamp" in await operate(invoke,"s",click));
  }
  destination = "https://sqlite.org/docs.html";
  assert.ok("page" in await operate(invoke,"s",click));
  assert.deepEqual(opened,[results,destination]);
});
