import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dictate } from "./dictation.js";

beforeEach(() => {
  vi.stubEnv("BINDU_MODEL_PROVIDER", "sarvam");
  vi.stubEnv("SARVAM_API_KEY", "fixture");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("only finished clips count, using provider duration even without token counts", async () => {
  const clip = new File(["audio"], "clip.webm", {type:"audio/webm"});
  const response = {text:" Hello ", usage:{audio_duration_s:2.575}, degraded:null};
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json(response))
    .mockResolvedValueOnce(Response.json({...response, degraded:"timeout"}))
    .mockResolvedValueOnce(new Response("private provider details", {status:500})));
  expect(await dictate(clip)).toEqual({text:"Hello", seconds:2.575});
  expect(await dictate(clip)).toEqual({text:"Hello", seconds:0});
  await expect(dictate(clip)).rejects.toMatchObject({status:502, message:"Couldn’t transcribe audio. Try again."});
});

test.each([
  ["Hindi", "hi-IN", "Namaste, aaj mausam bahut achha hai."],
  ["Tamil", "ta-IN", "Vanakkam, indru vaanilai migavum nandraaga irukkiradhu."],
  ["Bengali", "bn-IN", "Nomoshkar, apni kemon achhen?"],
  ["Telugu", "te-IN", "Namaste, ee roju vatavaranam chala bagundi."],
])("requests automatic detection and keeps Latin-script %s text", async (_language, code, text) => {
  const clip = new File(["audio"], "clip.webm", {type:"audio/webm"});
  const fetchClip = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
    text, language_code:code, usage:{audio_duration_s:2}, degraded:null,
  }));
  vi.stubGlobal("fetch", fetchClip);

  expect(await dictate(clip)).toEqual({text, seconds:2});
  const body = fetchClip.mock.calls[0]?.[1]?.body as FormData;
  expect(body.get("mode")).toBe("translit");
  expect(body.has("language_code")).toBe(false);
});
