/**
 * The system file picker, as an `UploadFile` the API client can send.
 *
 * The picker copies the file into the app's cache, so the upload reads a file
 * the app owns; `release` deletes that copy once it is sent (or replaced), so
 * a song is not kept twice. On the web the picker hands over the browser's
 * `File`, and there is no copy to delete.
 */

import * as DocumentPicker from "expo-document-picker";

import type { UploadFile } from "../api/client";

/** Deletes the picker's cache copy at `uri`; missing is fine. Native only, so expo-file-system loads only there. */
async function deleteCopy(uri: string): Promise<void> {
  const { File } = require("expo-file-system") as typeof import("expo-file-system");
  const copy = new File(uri);
  if (copy.exists) copy.delete();
}

/** Releases a picker cache copy by URI, for a draft restored from `job.json`. */
export async function releasePickedFile(uri: string): Promise<void> {
  if (uri === "") return;
  await deleteCopy(uri).catch(() => {});
}

export async function pickSongFile(): Promise<UploadFile | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ["audio/*", "video/*"],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (asset === undefined) return null;
  const type = asset.mimeType ?? "application/octet-stream";
  if (asset.file !== undefined) return { name: asset.name, size: asset.size ?? null, part: asset.file };
  return {
    name: asset.name,
    size: asset.size ?? null,
    part: { uri: asset.uri, name: asset.name, type },
    release: () => deleteCopy(asset.uri),
  };
}
