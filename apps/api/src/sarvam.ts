import { createModels, createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

export type Meter = { check(): void; record(input: number, output: number): void };

export const flash = {provider:"sarvam", modelId:"glm5.3-flash"};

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
  if (onProviderEvent || meter) {
    const original = provider.streamSimple.bind(provider);
    provider.streamSimple = (model, context, options) => {
      meter?.check();
      const stream = original(model, context, {
        ...options,
        onProviderStreamEvent: async (data, streamModel) => {
          onProviderEvent?.();
          await options?.onProviderStreamEvent?.(data,streamModel);
        },
      });
      // Observe the terminal response once, independent of Pi replay or UI subscriptions.
      if (meter) void stream.result().then(({usage}) => {
        meter.record(usage.input + usage.cacheRead + usage.cacheWrite, usage.output);
      });
      return stream;
    };
  }
  models.setProvider(provider);
  return models;
}
