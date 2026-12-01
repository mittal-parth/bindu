import { createModels, createProvider, type Model } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";

/** Companion's proven endpoint, with Pi-compatible OpenAI completion settings.
 * Resolve credentials per request; never put them in persisted model metadata.
 */
export function sarvamModels(onProviderEvent?: () => void) {
  const models = createModels();
  const model: Model<"openai-completions"> = {
    id:"glm5.3", name:"GLM 5.3", api:"openai-completions", provider:"sarvam",
    baseUrl:"https://api.sarvam.ai/v2", reasoning:false, input:["text"],
    cost:{input:0,output:0,cacheRead:0,cacheWrite:0}, contextWindow:1048576, maxTokens:8192,
    compat:{supportsStore:false,supportsDeveloperRole:false,supportsReasoningEffort:false,maxTokensField:"max_tokens"},
  };
  const provider = createProvider({
    id:"sarvam", name:"Sarvam", models:[model], api:openAICompletionsApi(),
    auth:{apiKey:{name:"Sarvam",resolve:async ({ctx})=>{
      const key=await ctx.env("SARVAM_API_KEY");
      return key ? {auth:{apiKey:key,headers:{"api-subscription-key":key}}} : undefined;
    }}},
  });
  if (onProviderEvent) {
    const original = provider.streamSimple.bind(provider);
    provider.streamSimple = (model, context, options) => original(model, context, {
      ...options,
      onProviderStreamEvent: async (data, streamModel) => {
        onProviderEvent();
        await options?.onProviderStreamEvent?.(data,streamModel);
      },
    });
  }
  models.setProvider(provider);
  return models;
}
