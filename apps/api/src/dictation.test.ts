import { afterEach, expect, test, vi } from "vitest";
import { dictate } from "./dictation.js";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

test("only finished clips count, using provider duration even without token counts", async () => {
  vi.stubEnv("BINDU_MODEL_PROVIDER", "sarvam");
  vi.stubEnv("SARVAM_API_KEY", "fixture");
  const clip = new File(["audio"], "clip.webm", {type:"audio/webm"});
  const response = {text:" Hello ", usage:{audio_duration_s:2.575}, degraded:null};
  const fetchClip = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(response))
    .mockResolvedValueOnce(Response.json({...response, degraded:"timeout"}))
    .mockResolvedValueOnce(new Response("private provider details", {status:500}));
  vi.stubGlobal("fetch", fetchClip);
  expect(await dictate(clip)).toEqual({text:"Hello", seconds:2.575});
  const body = fetchClip.mock.calls[0]?.[1]?.body as FormData;
  expect(body.get("mode")).toBe("translit");
  expect(body.has("language_code")).toBe(false);
  expect(await dictate(clip)).toEqual({text:"Hello", seconds:0});
  await expect(dictate(clip)).rejects.toMatchObject({status:502, message:"Couldn’t transcribe audio. Try again."});
});
