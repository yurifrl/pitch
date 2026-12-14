/** The note editor for one song (mock s4); `id` is the song's folder. */

import { useLocalSearchParams } from "expo-router";

import { EditorScreen } from "../../editor/editor-screen";

export default function Edit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <EditorScreen id={id} />;
}
