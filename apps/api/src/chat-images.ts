import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { chatImageLimits as limits } from "@bindu/contracts";
import { chatImages, ProviderError } from "@bindu/providers";

/** Decode the actual format, apply camera orientation and strip metadata before storage. */
async function prepare(file: File) {
  if (file.size > limits.bytes) throw new ProviderError(413, "Each image must be 5 MB or smaller.");
  try {
    const image = sharp(await file.arrayBuffer(), {limitInputPixels: 50_000_000, failOn:"warning"});
    const {format, pages} = await image.metadata();
    if (!limits.types.includes(file.type) || file.type !== "image/" + format || (pages ?? 1) > 1) throw new Error();
    // Leave room for ten inline base64 images plus the text and tool definitions.
    for (const edge of [1800, 1280, 800, 512]) {
      const bytes = await image.clone().autoOrient().flatten({background:"white"})
        .resize(edge, edge, {fit:"inside", withoutEnlargement:true}).jpeg({quality:85}).toBuffer();
      if (bytes.length <= 450_000) return bytes;
    }
  } catch {
    throw new ProviderError(400, "Use a valid still JPEG, PNG or WebP image up to 50 megapixels.");
  }
  throw new ProviderError(400, "Could not resize image.");
}

/** Limit the multipart stream even if the sender omits Content-Length. */
export async function imageMessage(request: Request, ownerId: string, botId: string) {
  const max = limits.count * limits.bytes + 1024 * 1024;
  const tooLarge = new ProviderError(413, "Send up to 10 images of 5 MB each.");
  if (!request.body || Number(request.headers.get("content-length")) > max) throw tooLarge;
  let size = 0;
  const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.length;
      if (size > max) throw tooLarge;
      controller.enqueue(chunk);
    },
  }));
  const form = await new Response(bounded, {headers:request.headers}).formData()
    .catch(() => {
      if (size > max) throw tooLarge;
      throw new ProviderError(400, "Invalid multipart upload.");
    });
  const prompt = form.get("prompt") ?? "";
  const files = form.getAll("images");
  if (typeof prompt !== "string" || prompt.trim().length > 20_000 || !files.length || files.length > limits.count ||
      form.getAll("prompt").length > 1 || [...form.keys()].some(key => key !== "prompt" && key !== "images")) {
    throw new ProviderError(400, "Send a message with 1 to 10 images.");
  }
  const images = [];
  for (const file of files) {
    if (typeof file === "string") throw new ProviderError(400, "Expected an image file.");
    images.push(await prepare(file));
  }
  const store = chatImages(ownerId, botId);
  const imageIds = await Promise.all(images.map(async bytes => {
    const id = randomUUID();
    await store.write(id, bytes);
    return id;
  }));
  return {prompt:prompt.trim(), imageIds};
}
