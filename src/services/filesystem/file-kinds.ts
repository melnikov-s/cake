import { extname } from "node:path";

/** Enough of a file's start for every check here. */
export const FILE_HEAD_BYTES = 4_096;

const startsWith = (head: Buffer, bytes: string, at = 0) =>
  head.toString("latin1", at, at + bytes.length) === bytes;

/** The brand of an ISO media file, such as MP4, MOV and HEIC. */
const isoBrand = (head: Buffer) =>
  startsWith(head, "ftyp", 4) ? head.toString("latin1", 8, 12) : undefined;
const imageBrands = new Set(["avif", "avis", "heic", "heix", "heim", "hevc", "mif1", "msf1"]);
const isIsoMedia = (head: Buffer) => {
  const brand = isoBrand(head);
  return brand !== undefined && !imageBrands.has(brand);
};
const isIsoImage = (head: Buffer) => imageBrands.has(isoBrand(head) ?? "");
/** QuickTime files from before brands start with one of these parts. */
const isOldQuickTime = (head: Buffer) =>
  ["moov", "mdat", "wide", "free", "skip"].some((part) => startsWith(head, part, 4));
const isMatroska = (head: Buffer) => startsWith(head, "\x1a\x45\xdf\xa3");
const isRiff = (kind: string) => (head: Buffer) =>
  startsWith(head, "RIFF") && startsWith(head, kind, 8);
const isWav = isRiff("WAVE");
const isFlac = (head: Buffer) => startsWith(head, "fLaC");
const isOgg = (head: Buffer) => startsWith(head, "OggS\0");
const hasId3 = (head: Buffer) => startsWith(head, "ID3") && head.length > 3 && head[3]! <= 4;
const isMpegAudio = (head: Buffer) =>
  hasId3(head) || (head.length > 1 && head[0] === 0xff && (head[1]! & 0xe6) === 0xe2);
const isAac = (head: Buffer) =>
  hasId3(head) || (head.length > 1 && head[0] === 0xff && (head[1]! & 0xf6) === 0xf0);

export interface PlayableMedia {
  readonly mediaType: "audio" | "video";
  readonly mimeType: string;
}

/** Sound and video in a container that browsers play. The player reports a codec that it lacks. */
export function playableMedia(path: string, head: Buffer): PlayableMedia | undefined {
  const extension = extname(path).toLowerCase();
  const audio = (mimeType: string): PlayableMedia => ({ mediaType: "audio", mimeType });
  const video = (mimeType: string): PlayableMedia => ({ mediaType: "video", mimeType });
  if (isWav(head)) return audio("audio/wav");
  if (isFlac(head)) return audio("audio/flac");
  if (isOgg(head)) return head.includes("theora") ? undefined : audio("audio/ogg");
  // Without ID3, a raw frame is two bytes of evidence, so the name has to agree.
  if (extension === ".aac" && isAac(head)) return audio("audio/aac");
  if (hasId3(head) || (extension === ".mp3" && isMpegAudio(head))) return audio("audio/mpeg");
  if (isIsoMedia(head)) {
    const brand = isoBrand(head)!;
    if (/^(M4A|M4B)/.test(brand) || [".m4a", ".m4b"].includes(extension)) return audio("audio/mp4");
    return video(brand === "qt  " ? "video/quicktime" : "video/mp4");
  }
  if (isMatroska(head) && head.subarray(0, 64).includes("webm"))
    return extension === ".weba" ? audio("audio/webm") : video("video/webm");
  return undefined;
}

const isZip = (head: Buffer) => startsWith(head, "PK\x03\x04");
const isJpeg = (head: Buffer) => startsWith(head, "\xff\xd8\xff");
const isTiff = (head: Buffer) => startsWith(head, "II*\0") || startsWith(head, "MM\0*");
const isAiff = (head: Buffer) => startsWith(head, "FORM") && startsWith(head, "AIF", 8);
const isMpegVideo = (head: Buffer) =>
  startsWith(head, "\0\0\x01\xba") || startsWith(head, "\0\0\x01\xb3");
const isSqlite = (head: Buffer) => startsWith(head, "SQLite format 3\0");
const isPlainText = (head: Buffer) => !startsWith(head, "#!") && !head.includes(0);

/**
 * Documents that hold no code for their app to run, each with the content it must have. The
 * extension decides which app macOS starts, and the content proves that the name is true. Whatever
 * is missing here is only shown in Finder, so an unknown kind is safe. Left out on purpose: web
 * pages, archives, and documents that can carry macros, such as .doc, .xlsm and .odt.
 */
const passiveDocuments = new Map<string, (head: Buffer) => boolean>([
  [".pdf", (head) => startsWith(head, "%PDF-")],
  [".epub", isZip],
  [".docx", isZip],
  [".xlsx", isZip],
  [".pptx", isZip],
  [".pages", isZip],
  [".numbers", isZip],
  [".key", isZip],
  [".png", (head) => startsWith(head, "\x89PNG\r\n")],
  [".jpg", isJpeg],
  [".jpeg", isJpeg],
  [".gif", (head) => startsWith(head, "GIF8")],
  [".webp", isRiff("WEBP")],
  [".avif", isIsoImage],
  [".heic", isIsoImage],
  [".heif", isIsoImage],
  [".tif", isTiff],
  [".tiff", isTiff],
  [".bmp", (head) => startsWith(head, "BM")],
  [".psd", (head) => startsWith(head, "8BPS")],
  [".mp4", isIsoMedia],
  [".m4v", isIsoMedia],
  [".m4a", isIsoMedia],
  [".m4b", isIsoMedia],
  [".mov", (head) => isIsoMedia(head) || isOldQuickTime(head)],
  [".mkv", isMatroska],
  [".webm", isMatroska],
  [".avi", isRiff("AVI ")],
  [".mpg", isMpegVideo],
  [".mpeg", isMpegVideo],
  [".mp3", isMpegAudio],
  [".aac", isAac],
  [".wav", isWav],
  [".flac", isFlac],
  [".ogg", isOgg],
  [".oga", isOgg],
  [".ogv", isOgg],
  [".opus", isOgg],
  [".aif", isAiff],
  [".aiff", isAiff],
  [".sqlite", isSqlite],
  [".sqlite3", isSqlite],
  [".db", isSqlite],
  [".txt", isPlainText],
  [".log", isPlainText],
  [".csv", isPlainText],
  [".tsv", isPlainText],
  [".json", isPlainText],
  [".md", isPlainText],
]);

/** Whether opening the file in its default app can't run anything from it. */
export function isPassiveDocument(path: string, head: Buffer): boolean {
  return passiveDocuments.get(extname(path).toLowerCase())?.(head) ?? false;
}

/** What VS Code shows: text, and the images its own viewer knows. It calls a file binary by a NUL
 * near the start, except for UTF-16. */
export function editorShows(path: string, head: Buffer): boolean {
  if (/\.(bmp|ico)$/i.test(path)) return true;
  if (startsWith(head, "%PDF-")) return false;
  const utf16 = startsWith(head, "\xff\xfe") || startsWith(head, "\xfe\xff");
  return utf16 || !head.subarray(0, 512).includes(0);
}
