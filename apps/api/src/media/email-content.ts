import type { Email as EmailContent } from "@sendlit/email-editor";
import {
  createUploadedMedia,
  getMediaByMediaLitId,
  type Media,
  type MediaReferenceResource,
  replaceMediaReferencesForResource,
} from "./queries";
import { getMediaGroup, sealMedia } from "./service";

interface ExtractedMediaLitImage {
  mediaLitId: string;
  src: string;
  alt?: string;
}

function cloneEmailContent(content?: EmailContent | null): EmailContent | null {
  if (!content) return null;
  return JSON.parse(JSON.stringify(content)) as EmailContent;
}

function numberFromUnknown(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function extractMediaLitIdFromUrl(value: string): string | undefined {
  try {
    const { pathname } = new URL(value);
    const segments = pathname.split("/").filter(Boolean);
    if (segments.length < 2) return;

    const lastSegment = segments[segments.length - 1];
    if (!/^main\.[^/]+$/i.test(lastSegment)) return;

    return segments[segments.length - 2];
  } catch {
    return;
  }
}

export function extractMediaLitImagesFromEmailContent(
  content?: EmailContent | null,
): ExtractedMediaLitImage[] {
  if (!content?.content || !Array.isArray(content.content)) return [];

  const images = new Map<string, ExtractedMediaLitImage>();
  for (const block of content.content) {
    const settings = block?.settings;
    if (!settings || typeof settings !== "object") continue;

    const src = (settings as Record<string, unknown>).src;
    if (typeof src !== "string") continue;

    const mediaLitId = extractMediaLitIdFromUrl(src);
    if (!mediaLitId || images.has(mediaLitId)) continue;

    const alt = (settings as Record<string, unknown>).alt;
    images.set(mediaLitId, {
      mediaLitId,
      src,
      alt: typeof alt === "string" ? alt : undefined,
    });
  }

  return Array.from(images.values());
}

function sealedUrlFromMedia(media: Record<string, unknown>): string | undefined {
  for (const key of ["file", "url", "src", "original"]) {
    const value = media[key];
    if (typeof value === "string" && value) return value;
  }
}

function thumbnailUrlFromMedia(media: Record<string, unknown>): string | undefined {
  for (const key of ["thumbnailUrl", "thumbnail", "thumb"]) {
    const value = media[key];
    if (typeof value === "string" && value) return value;
  }
}

function updateImageSrc(content: EmailContent | null, mediaLitId: string, src: string) {
  if (!content?.content) return;

  for (const block of content.content) {
    const settings = block.settings as Record<string, unknown> | undefined;
    if (!settings || typeof settings.src !== "string") continue;
    if (extractMediaLitIdFromUrl(settings.src) === mediaLitId) {
      settings.src = src;
    }
  }
}

/**
 * The team's media row for a MediaLit file, sealing the file the first time.
 * Null when the team didn't upload it: its library holds only its own uploads,
 * and any other image is just an external one.
 */
export async function ensureUploadedMedia({
  teamId,
  mediaLitId,
  alt,
}: {
  teamId: string;
  mediaLitId: string;
  alt?: string;
}): Promise<Media | null> {
  const existing = await getMediaByMediaLitId(teamId, mediaLitId);
  if (existing) return existing;
  if ((await getMediaGroup(mediaLitId)) !== teamId) return null;

  const sealed = (await sealMedia(mediaLitId)) as Record<string, unknown>;
  const url = sealedUrlFromMedia(sealed);
  if (!url) {
    throw new Error("medialit_seal_missing_url");
  }

  return createUploadedMedia({
    teamId,
    mediaLitId,
    url,
    thumbnailUrl: thumbnailUrlFromMedia(sealed),
    fileName:
      typeof sealed.fileName === "string"
        ? sealed.fileName
        : typeof sealed.name === "string"
          ? sealed.name
          : undefined,
    mimeType:
      typeof sealed.mimeType === "string"
        ? sealed.mimeType
        : typeof sealed.type === "string"
          ? sealed.type
          : undefined,
    size: numberFromUnknown(sealed.size),
    width: numberFromUnknown(sealed.width),
    height: numberFromUnknown(sealed.height),
    alt,
    caption: typeof sealed.caption === "string" ? sealed.caption : alt,
  });
}

/**
 * Seals the uploaded images in `content` into the media library, points the
 * resource's media references at them and returns `content` with sealed
 * URLs. Images in `alsoReferenced` (a resource's other copy, such as the
 * published version of an email whose draft is being saved) stay
 * referenced too, so the media library can't delete them while in use.
 */
export async function syncEmailContentMediaReferences({
  teamId,
  content,
  alsoReferenced,
  resource,
}: {
  teamId: string;
  content?: EmailContent | null;
  alsoReferenced?: EmailContent | null;
  resource: MediaReferenceResource;
}): Promise<EmailContent | null> {
  const mediaLitImages = extractMediaLitImagesFromEmailContent(content);
  const reconciledContent = cloneEmailContent(content);
  const mediaRows: Media[] = [];

  for (const image of mediaLitImages) {
    const row = await ensureUploadedMedia({
      teamId,
      mediaLitId: image.mediaLitId,
      alt: image.alt,
    });
    if (!row) continue;
    mediaRows.push(row);
    updateImageSrc(reconciledContent, image.mediaLitId, row.url);
  }
  for (const image of extractMediaLitImagesFromEmailContent(alsoReferenced)) {
    const row = await ensureUploadedMedia({
      teamId,
      mediaLitId: image.mediaLitId,
      alt: image.alt,
    });
    if (row) mediaRows.push(row);
  }

  await replaceMediaReferencesForResource({
    teamId,
    resource,
    mediaRows,
  });

  return reconciledContent;
}

/** An uploaded MediaLit file: `/i/<id>/main.<ext>` while a draft and
 * `/p/<id>/main.<ext>` once sealed. Stricter than `extractMediaLitIdFromUrl`,
 * because a client can send any URL here and an external image such as
 * `https://cdn.example.com/assets/main.jpg` must be kept, not sealed. */
const MEDIALIT_UPLOAD_PATH = /\/[ip]\/([^/]+)\/main\.[^/]+$/i;

/**
 * Seals a single image (for example a broadcast's social image) into the
 * media library when it is an uploaded MediaLit file, and returns the URL to
 * store, which is the sealed one, with the media row to reference. Any other
 * URL is returned as it is, with no row. Run `replaceMediaReferencesForResource`
 * with the row once the resource itself is saved.
 */
export async function resolveImageMedia({
  teamId,
  url,
  alt,
}: {
  teamId: string;
  url?: string | null;
  alt?: string;
}): Promise<{ url: string | null; row: Media | null }> {
  let mediaLitId: string | undefined;
  try {
    mediaLitId = url
      ? MEDIALIT_UPLOAD_PATH.exec(new URL(url).pathname)?.[1]
      : undefined;
  } catch {
    // Not a valid URL, so not an upload.
  }
  const row = mediaLitId
    ? await ensureUploadedMedia({ teamId, mediaLitId, alt })
    : null;
  return { url: row?.url ?? url ?? null, row };
}
