import sharp from "sharp";
import { AVATAR_MAX_BYTES, AVATAR_MAX_DATA_URL, AVATAR_SIZE } from "./avatar.ts";

// Only accept a tiny, decoded raster. Decode and re-encode server-side to remove all metadata.
export async function normalizeAvatar(dataUrl: string): Promise<Buffer> {
  if (dataUrl.length > AVATAR_MAX_DATA_URL) throw new Error("invalidAvatar");
  const match = /^data:image\/(webp|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
  if (!match) throw new Error("invalidAvatar");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.length > AVATAR_MAX_BYTES || bytes.toString("base64") !== match[2]) throw new Error("invalidAvatar");
  try {
    const image = sharp(bytes, { limitInputPixels: AVATAR_SIZE * AVATAR_SIZE, failOn: "error" });
    const meta = await image.metadata();
    if (meta.format !== match[1] || meta.width !== AVATAR_SIZE || meta.height !== AVATAR_SIZE || (meta.pages ?? 1) !== 1) throw new Error("invalidAvatar");
    for (const quality of [76, 65, 52, 40, 28]) {
      const result = await image.clone().flatten({ background: "#ffffff" }).webp({ quality, effort: 4 }).toBuffer();
      if (result.length <= AVATAR_MAX_BYTES) return result;
    }
  } catch { /* Do not expose decoder details. */ }
  throw new Error("invalidAvatar");
}
