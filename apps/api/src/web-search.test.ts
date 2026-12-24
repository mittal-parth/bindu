import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { AssistantEntry, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, test, vi } from "vitest";
import { browserSearchAccess, webSearchExtension } from "./web-search.js";
import { browserExtension, type BrowserHooks } from "./browser.js";

test("Pi stores bounded Tavily results and can cite them after reopening SQLite", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bindu-web-search-"));
  const path = join(directory, "transcript.sqlite");
  const url = "https://example.com/source";
  const citation = "[Public source](" + url + ")";
  const source = { title: "Public source", url, content: "x".repeat(1_000), score: 0.9 };
  const fetchSearch = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    answer: "Generated answer",
    results: [
      { ...source, url: "javascript:void(0)" },
      { ...source, raw_content: "Full page" },
      ...Array.from({ length: 5 }, () => source),
    ],
  }));
  vi.stubGlobal("fetch", fetchSearch);
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(webSearchExtension("fixture-key"));

  async function turn(prompt: string) {
    const harness = await Harness.open(await openNodeSqliteStorage(path), { models, registry }, context);
    try {
      const model = faux.getModel();
      const root = await harness.root(context, { agent: { model: { provider: model.provider, modelId: model.id } } });
      const submission = await root.submit({ type: "input", content: prompt }, context);
      const settled = await submission.wait(context);
      if (settled.status !== "done" || settled.type !== "input") throw new Error("Search turn did not settle");
      return await root.commit(tx => tx.entry(AssistantEntry, settled.answer), context);
    } finally {
      await harness.close(context);
    }
  }

  const citeStoredResult: Parameters<typeof faux.setResponses>[0][number] = transcript => {
    const result = transcript.messages.find(message => message.role === "toolResult");
    const output = result?.content[0];
    expect(result?.isError).toBe(false);
    expect(output?.type === "text" && JSON.parse(output.text)).toEqual(
      [{ title: source.title, url, excerpt: "x".repeat(800) }],
    );
    return fauxAssistantMessage(citation);
  };

  try {
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall("web_search", { query: "  public search query  " }), { stopReason: "toolUse" }),
      citeStoredResult,
      citeStoredResult,
    ]);
    expect((await turn("Search the public web"))?.model?.[0].content).toEqual([{ type: "text", text: citation }]);
    expect((await turn("Repeat the source link"))?.model?.[0].content).toEqual([{ type: "text", text: citation }]);
    expect(fetchSearch).toHaveBeenCalledExactlyOnceWith("https://api.tavily.com/search", expect.objectContaining({
      method: "POST",
      headers: { Authorization: "Bearer fixture-key", "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "public search query",
        search_depth: "basic",
        max_results: 5,
        auto_parameters: false,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: expect.any(AbortSignal),
    }));
  } finally {
    vi.unstubAllGlobals();
    await rm(directory, { recursive: true, force: true });
  }
});

test.each([
  { name: "public answer", searches: 1, browser: false },
  { name: "refined research", searches: 2, browser: true },
  { name: "duplicate query", searches: 2, browser: false, duplicate: true },
  { name: "provider outage", searches: 1, browser: true, outage: true },
  { name: "explicit browser task", searches: 0, browser: true, explicit: true },
  { name: "browser before research", searches: 0, browser: false },
])("the durable tool routes $name using this turn's completed searches", async ({searches,browser,duplicate,outage,explicit}) => {
  const storage = await openNodeSqliteStorage(":memory:");
  const url = "https://example.org/source";
  const fetchSearch = vi.fn(async () => outage
    ? new Response(null,{status:503})
    : Response.json({results:[{title:"Source",url,content:"Public information"}]}));
  vi.stubGlobal("fetch",fetchSearch);
  const step = vi.fn().mockResolvedValue("Observed");
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  const prompt = explicit ? "Use the browser to look at this page." : "Find current facts on example.org.";
  let base = 0;
  registry.install(webSearchExtension("fixture-key"));
  registry.install(browserExtension({started:()=>false,step} as unknown as BrowserHooks,
    ctx => browserSearchAccess(storage,base,prompt,ctx)));
  const harness = await Harness.open(storage,{models,registry},context);
  const model = faux.getModel();
  const root = await harness.root(context,{agent:{model:{provider:model.provider,modelId:model.id}}});
  const ask = (query: string) => fauxAssistantMessage(fauxToolCall("web_search",{query}),{stopReason:"toolUse"});
  async function submit() {
    const sub = await root.submit({type:"input",content:prompt},context);
    const result = await sub.wait(context);
    expect(result.status).toBe("done");
  }
  try {
    // Earlier successful searches must never satisfy this turn's browser gate.
    if (!explicit && !outage) {
      faux.setResponses([ask("old query one"),ask("old query two"),fauxAssistantMessage("Earlier answer")]);
      await submit();
      const watch = await root.watch(context);
      base = Math.max(...watch.value.entries.map(entry => Number(entry.id)));
      await watch.stop();
      fetchSearch.mockClear();
    }
    faux.setResponses([
      ...Array.from({length:searches},(_,i) => ask(!i ? "current query" : duplicate ? " Current   Query " : "refined query")),
      fauxAssistantMessage(fauxToolCall("browser",{action:"open",url}),{stopReason:"toolUse"}),
      fauxAssistantMessage("Done"),
    ]);
    await submit();
    expect(fetchSearch).toHaveBeenCalledTimes(outage ? 3 : searches);
    if (browser) expect(step).toHaveBeenCalledExactlyOnceWith({action:"open",url},undefined,{
      allowed:true,research:!explicit,sources:searches && !outage ? [url] : [],
    });
    else expect(step).not.toHaveBeenCalled();
  } finally {
    await harness.close(context);
    vi.unstubAllGlobals();
  }
});

test("search recovers after two transient failures and respects cancellation", async () => {
  const fetchSearch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(new Response(null,{status:429,headers:{"Retry-After":"0"}}))
    .mockResolvedValue(Response.json({results:[]}));
  vi.stubGlobal("fetch",fetchSearch);
  const tool = webSearchExtension("fixture-key").tools![0];
  const api = {} as Parameters<typeof tool.execute>[1];
  try {
    expect(await tool.execute({query:"public query",domains:["Example.org","example.org"]},api,context)).toMatchObject({output:[{text:"[]"}]});
    expect(fetchSearch).toHaveBeenCalledTimes(3);
    for (const call of fetchSearch.mock.calls) {
      expect(JSON.parse(String(call[1]?.body))).toMatchObject({include_domains:["example.org"]});
    }
    await expect(tool.execute({query:"public query",domains:["example.org/private"]},api,context)).rejects.toThrow("public hostnames");
    const controller = new AbortController();
    controller.abort();
    await expect(tool.execute({query:"public query"},api,{...context,abortSignal:controller.signal})).rejects.toThrow("cancelled");
    expect(fetchSearch).toHaveBeenCalledTimes(3);
  } finally { vi.unstubAllGlobals(); }
});
