/** Bridge durable Pi decisions to the owner-scoped browser, without exposing CDP or shell access. */
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import type { Context } from "@earendil-works/chord/context";
import { defineExtension, defineSignal, defineTool } from "@earendil-works/pi-durable";
import { obj, opt, str, oneOf } from "@earendil-works/pi-schema";
import { browserActions, searchSites, ProviderError, type AgentCoreBrowserService, type BrowserAction, type BrowserPage, type BrowserReview } from "@bindu/providers";
import type { Approval, BrowserSession, Run } from "@bindu/contracts";
import { decideApproval, emit, setStatus, type OwnerState } from "./state.js";
import type { browserSearchAccess } from "./web-search.js";

const repeatedActionLimit = 4;
const readAttempts = 3;
type SearchAccess = Awaited<ReturnType<typeof browserSearchAccess>>;

export type BrowserWait = { task: string; review?: BrowserReview };
export type BrowserFlow = {
  session?: BrowserSession;
  page?: BrowserPage;
  attempts?: Record<string, number>;
  waiting?: { task: string; approvalId?: string; stamp?: string; expires: number };
  signals: Record<string, string>;
  images?: number;
  manual?: boolean;
  stopped?: string;
  uncertain?: boolean;
  executing?: boolean;
};

export const browserSignal = defineSignal({ name:"bindu.browser", version:1, schema:obj({result:str()}) });

/** Only a matching card can release a single sleeping Pi task. */
export function decideBrowser(state: OwnerState, run: Run, id: string, approved: boolean) {
  const flow = state.browsing?.[run.id];
  const pending = flow?.waiting;
  if (!flow || !pending?.stamp || pending.approvalId !== id || Date.now() >= pending.expires) return null;
  const approval = decideApproval(state, run.botId, run.id, id, approved);
  if (!approval) return null;
  flow.signals[pending.task] = approved ? pending.stamp : "denied";
  delete flow.waiting;
  setStatus(state, run, "queued");
  return approval;
}

export function parkBrowser(state: OwnerState, run: Run, wait: BrowserWait) {
  const flow = state.browsing![run.id];
  const { task, review } = wait;
  const expires = Date.now() + 5 * 60_000;
  if (review && flow.session?.status === "automating") {
    const approval: Approval = { id:randomUUID(), runId:run.id, status:"pending", summary:review.summary, preview:review.preview };
    state.approvals.push(approval);
    emit(state, run.id, {type:"approval", approval:{...approval}});
    flow.waiting = { task, expires, approvalId:approval.id, stamp:review.stamp };
  } else if (flow.session?.status === "automating") {
    // Hand-back raced the transition from a running tool to a durable wait.
    flow.signals[task] = "returned";
    setStatus(state, run, "queued");
    return;
  } else flow.waiting = { task, expires };
  setStatus(state, run, "waiting");
}

function staleBrowserApproval(state: OwnerState, run: Run) {
  const pending = state.browsing?.[run.id]?.waiting;
  const approval = state.approvals.find(a => a.id === pending?.approvalId && a.runId === run.id);
  if (approval?.status === "pending") {
    approval.status = "stale";
    emit(state, run.id, {type:"approval", approval:{...approval}});
  }
}

/** Human control invalidates old page references and any pending approval. */
export function browserChanged(state: OwnerState, run: Run, session: BrowserSession) {
  const flow = state.browsing?.[run.id];
  if (!flow || flow.session?.id !== session.id) return false;
  flow.session = session;
  flow.manual = true;
  delete flow.page;
  delete flow.attempts;
  const pending = flow.waiting;
  if (run.status !== "waiting" || !pending) return false;
  staleBrowserApproval(state, run);
  delete pending.approvalId;
  delete pending.stamp;
  if (session.status === "taken-over") return false;
  flow.signals[pending.task] = session.status === "automating" ? "returned" : "closed";
  delete flow.waiting;
  setStatus(state, run, "queued");
  return true;
}

export async function finishBrowser(state: OwnerState, run: Run, owner: string, service?: AgentCoreBrowserService) {
  const flow = state.browsing?.[run.id];
  if (!flow) return;
  staleBrowserApproval(state, run);
  const sessionId = flow.session?.status === "automating" ? flow.session.id : undefined;
  delete state.browsing![run.id];
  if (!service || !sessionId) return;
  try {
    const { session, replay } = await service.close(owner, sessionId);
    emit(state, run.id, {type:"browser", session});
    emit(state, run.id, {type:"artifact", artifact:replay});
  } catch (error) {
    console.warn("BrowserCloseFailed",run.id,error instanceof Error ? error.name : "unknown");
    emit(state, run.id, {type:"error", message:"Could not finish the browser session. Check the bot’s screen."});
  }
}

/** Store only a fingerprint between snapshots. Full page content stays out of the event stream. */
export function browserHooks(service: AgentCoreBrowserService, owner: string, state: OwnerState, run: Run, save: () => Promise<void>) {
  const active = () => run.status === "running";
  const current = () => state.browsing?.[run.id];
  return {
    started: () => !!current(),
    sites: (text?:string) => searchSites(run.prompt,text),
    signal: (task: string) => current()?.signals[task],
    async step(command: BrowserAction, permit?: string, search?: SearchAccess): Promise<string | {text:string;image:string} | Omit<BrowserWait, "task">> {
      if (!active()) return "Run stopped.";
      state.browsing ??= {};
      state.browsing[run.id] ??= { signals:{} };
      const flow = state.browsing[run.id];
      if (flow.stopped) return flow.stopped;
      if (permit === "denied" || permit === "closed") {
        return flow.stopped = "Browser request declined or closed. Stop this task.";
      }
      try {
        if (!flow.session) {
          if (command.action !== "open" && command.action !== "search") return "First open or search the requested HTTPS site.";
          flow.session = await service.start(owner, run.id);
          emit(state, run.id, {type:"browser", session:{...flow.session}});
          await save();
        }
        if (!active()) return "Run stopped.";
        const session = flow.session;
        if (session.status === "taken-over") return {};
        if (session.status !== "automating") return flow.stopped = "Browser closed. Stop this task.";
        if (permit === "returned") command = {action:"snapshot"};
        if (command.action === "handoff") {
          flow.manual = true;
          flow.session = await service.takeOver(owner, session.id);
          emit(state, run.id, {type:"browser", session:{...flow.session}});
          delete flow.page;
          delete flow.attempts;
          await save();
          return {};
        }
        if (command.action === "screenshot") {
          const artifact = await service.screenshot(owner, session.id);
          emit(state, run.id, {type:"artifact", artifact});
          await save();
          return "Private screenshot saved in the bot’s screen.";
        }
        // A resumed approval belongs to the original attempt. Bound retries even
        // when the model alternates a failing action with a snapshot.
        if (!permit && !["scroll","snapshot"].includes(command.action)) {
          const id = command.ref?.replace(/^@/, "");
          const target = id && [flow.page?.digest, flow.page?.controls?.[id] ?? id];
          const route = command.url && URL.parse(command.url);
          const intent = command.action === "open" && route && route.search
            ? [route.origin, route.pathname, [...route.searchParams.keys()].sort()]
            : [command.action, command.url, target, command.text];
          const signature = createHash("sha256").update(JSON.stringify(intent)).digest("hex");
          flow.attempts ??= {};
          const attempts = (flow.attempts[signature] ?? 0) + 1;
          flow.attempts[signature] = attempts;
          if (attempts > repeatedActionLimit) return "Repeated browser action stopped. Try a different read-only step or report what remains blocked.";
        }
        if (permit && permit !== "returned") {
          // A crash after this save must never reissue an approved external action.
          flow.executing = true;
          await save();
        }
        const visual = !permit && !flow.manual && (flow.images ?? 0) < 4;
        const request = {command,prompt:run.prompt,page:flow.page,
          permit:permit === "returned" ? undefined : permit,active,visual,sources:search?.sources,research:search?.research};
        const retryRead = !request.permit && ["open","search","snapshot"].includes(command.action);
        const automate = async () => {
          for (let attempt = 1; ; attempt++) {
            if (!active()) throw new ProviderError(409,"Run stopped.");
            try { return await service.automate(owner,run.id,session.id,request); }
            catch (error) {
              if (!retryRead || attempt >= readAttempts || (error instanceof ProviderError && error.status !== 503)) throw error;
              await wait(200 * attempt);
            }
          }
        };
        const result = await automate();
        if ("handoff" in result) return {};
        if ("stamp" in result) return { review:result };
        flow.page = result.page;
        if (result.image && visual && active() && !flow.manual) {
          flow.images = (flow.images ?? 0) + 1;
          return {text:result.text,image:result.image};
        }
        return (permit === "returned" ? "The owner has handed the browser back. Continue from this fresh snapshot. " : "") + result.text;
      } catch (error) {
        console.warn("BrowserActionFailed",run.id,command.action,error instanceof Error ? error.name : "unknown");
        if (error instanceof ProviderError && (!permit || permit === "returned") && error.status !== 503) return error.message;
        if (error instanceof ProviderError && error.message.startsWith("Approval expired")) {
          return flow.stopped = error.message;
        }
        flow.uncertain = !!permit && permit !== "returned";
        if (flow.uncertain) return flow.stopped = "Browser result uncertain. Do not retry. Ask the user to check the site.";
        delete flow.page;
        return "The browser could not verify the result. Take a fresh snapshot before further interaction, or try another relevant read-only page.";
      }
    },
  };
}
export type BrowserHooks = ReturnType<typeof browserHooks>;

export function browserExtension(hooks: BrowserHooks, searchAccess?: (context: Context) => ReturnType<typeof browserSearchAccess>) {
  return defineExtension({name:"bindu-browser",tools:[defineTool({
    name:"browser",
    description:"Use a real website for browser-specific work or a public lookup that web_search could not answer. For a public lookup try web_search and refine it first. open(url) takes an exact URL from the user or search results. search(url,text) searches a user-specified site for a short literal term from the user. For public fallback with no usable URL, use search(text) without url to open a public search engine. search_all(text) searches supplied sites that need browser interaction. Use one action per round. Use snapshot for fresh references, click(ref) for links and controls, fill(ref,text), enter(ref), or scroll. Bindu handles approvals for consequential or ambiguous actions. screenshot saves a private image for the user. handoff pauses for manual sign-in, verification, or other private steps. Never request passwords in chat.",
    parameters:obj({action:oneOf([...browserActions,"search_all"] as const),url:opt(str({maxLength:2048})),ref:opt(str({maxLength:10})),text:opt(str({maxLength:500}))}),
    executionMode:"sequential",
    replay:"unsafe",
    async execute(command, api, ctx) {
      const signal = await api.readSignal(browserSignal,"decision",ctx);
      const access = signal?.kind !== "value" && (!hooks.started() || command.action === "open" || command.action === "search") ? await searchAccess?.(ctx) : undefined;
      if (access && !access.allowed && !hooks.started()) return {
        isError:true, output:[{type:"text",text:"Start with web_search. If its sources are insufficient, try a second distinct public query before opening the browser."}],
      };
      if (command.action === "search_all") {
        const urls = hooks.sites(command.text);
        if (signal?.kind === "value" || !urls.length) {
          return {output:[{type:"text",text:"Use search(url,text) for one supplied site at a time."}]};
        }
        const output: ({type:"text";text:string}|{type:"image";mimeType:"image/jpeg";data:string})[] = [];
        for (const url of urls) {
          const result = await hooks.step({action:"search",url,text:command.text});
          if (typeof result !== "string" && !("image" in result)) {
            await api.details(result,ctx);
            return {kind:"sleep",signals:[browserSignal.key("decision")]};
          }
          const text = typeof result === "string" ? result : result.text;
          // A ref belongs to one observation. Only the final site remains open.
          output.push({type:"text",text:url+"\n"+(url === urls.at(-1) ? text : text.replace(/\bref=e\d+\b/g,""))});
          if (typeof result !== "string") output.push({type:"image",mimeType:"image/jpeg",data:result.image});
          if (typeof result === "string" && !text.includes('"untrustedPage"')) break;
        }
        return {output};
      }
      const result = await hooks.step({...command,action:command.action}, signal?.kind === "value" ? signal.value.result : undefined, access);
      if (typeof result === "string") return {output:[{type:"text",text:result}]};
      if ("image" in result) return {output:[
        {type:"text", text:result.text},
        {type:"image",mimeType:"image/jpeg",data:result.image},
      ]};
      await api.details(result,ctx);
      return {kind:"sleep",signals:[browserSignal.key("decision")]};
    },
  })]});
}
