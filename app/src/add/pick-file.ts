/**
 * The system file picker, as an `UploadFile` the API client can send.
 *
 * The picker copies the file into the app's cache, so the upload reads a file
 * the app owns. On the web the picker hands over the browser's `File`.
 */

import * as DocumentPicker from "expo-document-picker";

import type { UploadFile } from "../api/client";

/** The server's default `MAX_UPLOAD_MB`; a bigger file is refused here, before it is sent. */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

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
  return {
    name: asset.name,
    size: asset.size ?? null,
    part: asset.file ?? { uri: asset.uri, name: asset.name, type },
  };
}
