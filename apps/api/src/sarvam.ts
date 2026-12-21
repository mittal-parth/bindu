import { randomUUID } from "node:crypto";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { UsageReceipt } from "./state.js";
import { createModels, createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

export type Meter = {
  check(): void;
  reconcile: boolean;
  record(receipt: Omit<UsageReceipt, "botId">): void;
};

type MeteredMessage = AssistantMessage & { binduUsage?: {id: string; at: number} };

/** A local ID distinguishes retries even when the provider omits or reuses response IDs. */
export function receiptFor(message: MeteredMessage, fallback: {id:string; at:number}) {
  if (!message.usage) return;
  const {input, cacheRead = 0, cacheWrite = 0, output} = message.usage;
  const totalInput = input + cacheRead + cacheWrite;
  if (![totalInput, output].every(n => Number.isSafeInteger(n) && n >= 0) || !(totalInput + output)) return;
  return {...(message.binduUsage ?? fallback), input:totalInput, output};
}

/** Observe without changing the provider result or rejecting the chat on an accounting error. */
export async function observeUsage(result: Promise<MeteredMessage>, meter: Meter) {
  try {
    const message = await result;
    const stamp = {id:randomUUID(), at:Date.now()};
    message.binduUsage = stamp;
    const receipt = receiptFor(message, stamp);
    if (receipt) meter.record(receipt);
    else if (!["aborted", "error"].includes(message.stopReason)) meter.reconcile = true;
  } catch {
    meter.reconcile = true;
  }
}

export const flash = {provider:"sarvam", modelId:"glm5.3-flash"};

/** Reinforce the default on the current turn, including after tool calls, without changing saved history. */
export function withReplyStyle(messages: Message[]): Message[] {
  const index = messages.map(message => message.role).lastIndexOf("user");
  const user = messages[index];
  if (user?.role !== "user") return messages;
  const reminder = "\n\n[Chat style only: No headings, standalone bold labels or emoji unless explicitly requested. Preserve quoted text and code.]";
  const content = typeof user.content === "string" ? user.content + reminder
    : [...user.content, { type: "text" as const, text: reminder }];
  const styled = messages.slice();
  styled[index] = { ...user, content };
  return styled;
}

/** Companion's proven endpoint, with Pi-compatible OpenAI completion settings.
 * Resolve credentials per request; never put them in persisted model metadata.
 */
export function sarvamModels(onProviderEvent?: () => void, meter?: Meter) {
  const models = createModels();
  const model: Model<"openai-completions"> = {
    id:flash.modelId, name:"GLM 5.3 Flash", api:"openai-completions", provider:"sarvam",
    // Leave reasoning effort unset so Sarvam applies its own default.
    baseUrl:"https://api.sarvam.ai/v2", reasoning:false, input:["text","image"],
    cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:1048576, maxTokens:8192,
    compat:{supportsStore:false,supportsDeveloperRole:false,supportsReasoningEffort:false,maxTokensField:"max_tokens"},
  };
  const provider = createProvider({
    id:"sarvam", name:"Sarvam",
    // Keep the prior model resolvable for already prepared requests during recovery.
    models:[model, {...model, id:"glm5.3", name:"GLM 5.3", input:["text"]}], api:openAICompletionsApi(),
    auth:{apiKey:{name:"Sarvam",resolve:async ({ctx})=>{
      const key=await ctx.env("SARVAM_API_KEY");
      return key ? {auth:{apiKey:key,headers:{"api-subscription-key":key}}} : undefined;
    }}},
  });
  const original = provider.streamSimple.bind(provider);
  provider.streamSimple = (model, context, options) => {
    meter?.check();
    const stream = original(model, { ...context, messages: withReplyStyle(context.messages) }, {
      ...options,
      onProviderStreamEvent: async (data, streamModel) => {
        onProviderEvent?.();
        await options?.onProviderStreamEvent?.(data,streamModel);
      },
    });
    // Observe the terminal response once, independent of Pi replay or UI subscriptions.
    if (meter) void observeUsage(stream.result(), meter);
    return stream;
  };
  models.setProvider(provider);
  return models;
}

/** One standalone flash call outside a bot conversation, such as background memory capture.
 * Returns the reply text and its usage receipt so the caller can charge the weekly allowance.
 */
export async function completeFlash(systemPrompt: string, input: string) {
  const models = sarvamModels();
  const model = models.getModel(flash.provider, flash.modelId)!;
  const message = await models.completeSimple(model, {systemPrompt, messages:[{role:"user", content:input, timestamp:Date.now()}]});
  const receipt = receiptFor(message, {id:randomUUID(), at:Date.now()});
  if (message.stopReason === "error" || message.stopReason === "aborted") throw Object.assign(new Error("Flash call failed"), {receipt});
  const text = message.content.flatMap(block => block.type === "text" ? [block.text] : []).join("");
  return {text, receipt};
}
