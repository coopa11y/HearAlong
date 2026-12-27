import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { crc32, deflateSync, inflateSync } from "node:zlib";

export const avatarBodyLimit = 110 * 1024;
const maxPngBytes = 80 * 1024;
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const size = 128;

function chunk(type: string, data: Buffer): Buffer {
  const bytes = Buffer.allocUnsafe(data.length + 12);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(type, 4, 4, "ascii");
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

const invalid = () => new Error("Invalid profile picture PNG.");

function pngParts(png: Buffer) {
  const data: Buffer[] = [];
  let header: Buffer | undefined;
  let ended = false;
  for (let offset = 8; offset + 12 <= png.length;) {
    const length = png.readUInt32BE(offset);
    const next = offset + 12 + length;
    if (next > png.length || crc32(png.subarray(offset + 4, next - 4)) !== png.readUInt32BE(next - 4)) throw invalid();
    const type = png.toString("latin1", offset + 4, offset + 8);
    const contents = png.subarray(offset + 8, next - 4);
    if (type === "IHDR" && offset === 8 && length === 13) header = contents;
    else if (!header) throw invalid();
    else if (type === "IDAT") data.push(contents);
    else if (type === "IEND" && length === 0 && next === png.length) {
      ended = true;
      break;
    } else if (!(png[offset + 4]! & 32)) throw invalid(); // Unknown critical chunk.
    offset = next;
  }
  if (!header || !ended || !data.length) throw invalid();
  return { header, data };
}

/** Accept the browser's small raster and rebuild it without original metadata. */
export function cleanAvatar(value: unknown): Buffer {
  if (typeof value !== "string" || !value || value.length > Math.ceil(maxPngBytes / 3) * 4) throw invalid();
  const png = Buffer.from(value, "base64");
  if (png.length > maxPngBytes || png.toString("base64") !== value || !png.subarray(0, 8).equals(signature))
    throw invalid();
  const { header, data } = pngParts(png);
  if (
    header.readUInt32BE(0) !== size ||
    header.readUInt32BE(4) !== size ||
    header[8] !== 8 ||
    (header[9] !== 2 && header[9] !== 6) ||
    header[10] ||
    header[11] ||
    header[12]
  )
    throw invalid();
  const row = size * (header[9] === 6 ? 4 : 3) + 1;
  let pixels: Buffer;
  try {
    pixels = inflateSync(Buffer.concat(data), { maxOutputLength: size * row });
  } catch {
    throw invalid();
  }
  if (pixels.length !== size * row) throw invalid();
  for (let i = 0; i < pixels.length; i += row) if (pixels[i]! > 4) throw invalid();
  return Buffer.concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export class AccountAvatars {
  constructor(private readonly db: DatabaseSync) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS account_avatars(account_id TEXT PRIMARY KEY, version TEXT NOT NULL, png BLOB NOT NULL)",
    );
  }
  version(id: string): string | undefined {
    return this.db.prepare("SELECT version FROM account_avatars WHERE account_id = ?").get(id)?.version as
      string | undefined;
  }
  read(id: string): Uint8Array | undefined {
    return this.db.prepare("SELECT png FROM account_avatars WHERE account_id = ?").get(id)?.png as
      Uint8Array | undefined;
  }
  save(id: string, png: Buffer): string {
    const version = randomUUID();
    this.db
      .prepare(
        `INSERT INTO account_avatars (account_id, version, png) VALUES (?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET version = excluded.version, png = excluded.png`,
      )
      .run(id, version, png);
    return version;
  }
  remove(id: string): void {
    this.db.prepare("DELETE FROM account_avatars WHERE account_id = ?").run(id);
  }
}
