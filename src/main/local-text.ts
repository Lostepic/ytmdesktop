import { constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";

const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// Validate and read the same open file, even when an editor replaces the path during a save.
export async function readLocalText(path: string, maxBytes: number): Promise<string | null> {
  let file: FileHandle | undefined;
  try {
    file = await open(path, readFlags);
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.size > BigInt(maxBytes)) return null;
    if (!constants.O_NOFOLLOW) {
      // Windows lacks O_NOFOLLOW. Reject links and mismatched identities before reading.
      const entry = await lstat(path, { bigint: true });
      if (!entry.isFile() || entry.dev !== info.dev || entry.ino !== info.ino) return null;
    }

    // Read one extra byte to detect growth, without ever following a growing file.
    const size = Number(info.size);
    const buffer = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return offset === size ? buffer.toString("utf8", 0, size) : null;
  } catch {
    return null;
  } finally {
    await file?.close();
  }
}
