import { expect, test, vi } from "vitest";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { appTools } from "./app-tools.js";
import type { AgentCoreBrowserService, ConnectionService } from "@bindu/providers";
import { browserChanged, browserHooks, decideBrowser, finishBrowser, parkBrowser } from "./browser.js";
import { enqueue, newOwnerState, setStatus } from "./state.js";

function pending() {
  const state = newOwnerState();
  state.bots.push({id:"a", name:"A", createdAt:"", instructions:""});
  const run = enqueue(state,"a","Open site");
  const session = {id:"session",runId:run.id,status:"automating"} as const;
  state.browsing = {[run.id]:{session,page:{digest:"prior",controls:{}},signals:{}}};
  parkBrowser(state,run,{task:"t",review:{stamp:"exact",preview:"site",summary:"Click?"}});
  return {state,run,session,id:state.approvals[0].id};
}

test("denial survives restart, blocks execution and cannot be replayed as approval",async () => {
  const {state,run,id} = pending();
  expect(decideBrowser(state,run,"another",true)).toBeNull();
  expect(decideBrowser(state,run,id,false)?.status).toBe("denied");
  const copy = structuredClone(state);
  const resumed = copy.runs[0];
  expect(decideBrowser(copy,resumed,id,true)).toBeNull();
  setStatus(copy,resumed,"running");
  const automate = vi.fn();
  const hooks = browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",copy,resumed,async()=>{});
  expect(await hooks.step({action:"click",ref:"e1"},hooks.signal("t"))).toMatch(/declined/);
  await hooks.step({action:"open",url:"https://example.org"});
  expect(automate).not.toHaveBeenCalled();
});

test("manual control invalidates the card and resumes only with a fresh snapshot",async()=>{
  const {state,run,id,session} = pending();
  expect(browserChanged(state,run,{...session,id:"other",status:"taken-over"})).toBe(false);
  expect(state.approvals[0].status).toBe("pending");
  expect(browserChanged(state,run,{...session,status:"taken-over"})).toBe(false);
  expect(state.approvals[0].status).toBe("stale");
  expect(decideBrowser(state,run,id,true)).toBeNull();
  const automate = vi.fn().mockResolvedValue({page:"fresh",text:"fresh"});
  const hooks = browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",state,run,async()=>{});
  expect(browserChanged(state,run,session)).toBe(true);
  expect(browserChanged(state,run,session)).toBe(false);
  expect(run.status).toBe("queued");
  setStatus(state,run,"running");
  await hooks.step({action:"click",ref:"e1"},hooks.signal("t"));
  expect(automate).toHaveBeenCalledWith("owner",run.id,session.id,expect.objectContaining({command:{action:"snapshot"},permit:undefined}));
});

test("writes save the interruption marker before dispatch and never retry a lost response",async()=>{
  const {state,run,id} = pending();
  expect(decideBrowser(state,run,id,true)?.status).toBe("approved");
  setStatus(state,run,"running");
  const saved: boolean[] = [];
  const automate = vi.fn().mockRejectedValue(new Error("transport lost"));
  const hooks = browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",state,run,async()=>{
    saved.push(!!state.browsing?.[run.id]?.executing);
    expect(automate).not.toHaveBeenCalled();
  });
  for(let i=0;i<2;i++) expect(await hooks.step({action:"click",ref:"e1"},hooks.signal("t"))).toMatch(/uncertain/);
  expect(saved).toEqual([true]);
  expect(automate).toHaveBeenCalledTimes(1);
});

test("cancellation retires the approval and ignores a late decision",async()=>{
  const {state,run,id} = pending();
  setStatus(state,run,"cancelled");
  await finishBrowser(state,run,"owner");
  expect(state.approvals[0].status).toBe("stale");
  expect(decideBrowser(state,run,id,true)).toBeNull();
  expect(state.browsing?.[run.id]).toBeUndefined();
});

test("an expired decision cannot approve a pending click",()=>{
  const {state,run,id} = pending();
  state.browsing![run.id].waiting!.expires = Date.now()-1;
  expect(decideBrowser(state,run,id,true)).toBeNull();
  expect(state.browsing![run.id].signals).toEqual({});
});

test("an unsuccessful action cannot prompt indefinitely, even with a snapshot between retries",async()=>{
  const {state,run,session} = pending();
  state.browsing![run.id] = {session,signals:{}};
  setStatus(state,run,"running");
  const automate = vi.fn().mockResolvedValue({text:"unchanged",page:{digest:"same",controls:{}}});
  const hooks = browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",state,run,async()=>{});
  for (const suffix of ["one","two","three","four"]) {
    await hooks.step({action:"open",url:"https://example.org/search?query=chair&facet="+suffix});
    await hooks.step({action:"snapshot"});
  }
  expect(await hooks.step({action:"open",url:"https://example.org/search?query=chair&facet=five"})).toMatch(/Repeated/);
  expect(automate).toHaveBeenCalledTimes(8);
  expect(await hooks.step({action:"open",url:"https://example.org/catalog"})).toBe("unchanged");
});

test("transient reads retry within a bound, while actions with uncertain effects refresh first", async () => {
  const {state,run,session} = pending();
  state.browsing![run.id] = {session,signals:{}};
  setStatus(state,run,"running");
  const automate = vi.fn()
    .mockRejectedValueOnce(new Error("transport lost"))
    .mockRejectedValueOnce(new Error("transport lost"))
    .mockResolvedValueOnce({text:"observed",page:{digest:"fresh",controls:{}}})
    .mockRejectedValueOnce(new Error("response lost"))
    .mockResolvedValueOnce({text:"refreshed",page:{digest:"next",controls:{}}});
  const hooks = browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",state,run,async()=>{});
  expect(await hooks.step({action:"open",url:"https://example.org/"})).toBe("observed");
  expect(automate).toHaveBeenCalledTimes(3);
  expect(await hooks.step({action:"click",ref:"e1"})).toMatch(/fresh snapshot/);
  expect(automate).toHaveBeenCalledTimes(4);
  expect(state.browsing![run.id].page).toBeUndefined();
  expect(await hooks.step({action:"snapshot"})).toBe("refreshed");
});

test("view controls can be used again after making progress",async()=>{
  const {state,run,session} = pending();
  state.browsing![run.id] = {session,signals:{}};
  setStatus(state,run,"running");
  let page = 0;
  const automate = vi.fn(async()=>({text:"next",page:{digest:String(page++),controls:{e1:"more"}}}));
  const hooks = browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",state,run,async()=>{});
  for (let n=0;n<5;n++) expect(await hooks.step({action:"click",ref:"e1"})).toBe("next");
});

test("browser images stop after four observations and after human control",async()=>{
  const {state,run,session}=pending();
  state.browsing![run.id]={session,signals:{}};
  setStatus(state,run,"running");
  const automate=vi.fn().mockResolvedValue({text:"result",image:"temporary",page:{digest:"new",controls:{}}});
  const hooks=browserHooks({automate} as unknown as AgentCoreBrowserService,"owner",state,run,async()=>{});
  for (let n=0;n<4;n++) expect(await hooks.step({action:"snapshot"})).toEqual({text:"result",image:"temporary"});
  expect(await hooks.step({action:"snapshot"})).toBe("result");
  expect(automate.mock.calls.at(-1)?.[3].visual).toBe(false);
  expect(JSON.stringify(state.browsing)).not.toContain("temporary");
  state.browsing![run.id].images=0;
  browserChanged(state,run,{...session,status:"taken-over"});
  browserChanged(state,run,session);
  expect(await hooks.step({action:"snapshot"})).toBe("result");
  expect(automate.mock.calls.at(-1)?.[3].visual).toBe(false);
});

test("managed app tools check browser state on every call, including after a restart", async () => {
  const {state, run} = pending();
  const hooks = browserHooks({} as AgentCoreBrowserService, "owner", state, run, async () => {});
  const apps = vi.fn().mockResolvedValue([]);
  const service = {catalog: {apps}} as unknown as ConnectionService;
  const tools = appTools(service, "owner", run.id, () => false, () => !hooks.started()).tools!;
  const input = {apps:["calendar"], app:"calendar", tool:"LIST_EVENTS", arguments:"{}"};
  const api = {} as Parameters<typeof tools[number]["execute"]>[1];
  for (const tool of tools) {
    expect(await tool.execute(input, api, context)).toMatchObject({
      isError: true, output: [{text: "Managed apps are disabled during browser work."}],
    });
  }
  expect(apps).not.toHaveBeenCalled();
  delete state.browsing![run.id];
  await tools.find(tool => tool.name === "find_apps")!.execute(input, api, context);
  expect(apps).toHaveBeenCalledOnce();
});
