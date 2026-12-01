import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Fixture storage keys never include raw account identifiers or request paths. */
export function key(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export class ProviderError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** Minimal private fixture storage; atomic renames prevent partial profile writes. */
export class FixtureStore {
  constructor(private readonly directory: string) {}

  async read<T>(namespace: string, id: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(join(this.directory, namespace, key(id)), "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async write<T>(namespace: string, id: string, data: T): Promise<void> {
    const dir = join(this.directory, namespace);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const path = join(dir, key(id));
    const temp = path + "." + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(data), { mode: 0o600 });
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true }).catch(() => {});
    }
  }
}
