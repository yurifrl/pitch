import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Dynamic Expo config over the static `app.json`, the way syscd-app does it:
 * the default song server comes from the environment at build time, so someone
 * building pitch themselves ships their own address. Ajustes can still change
 * it on the phone; `src/settings/settings.ts` falls back to this value.
 *
 *   EXPO_PUBLIC_PITCH_SERVER=https://pitch.example.com bunx expo export
 *
 * The microphone: `react-native-audio-api` (see `src/mic/native-audio.ts`)
 * hears the singer and the delay setup's clicks. Its config plugin writes the
 * iOS permission sentence and the Android permissions; it is told not to add
 * background audio or a foreground service, since pitch only listens while a
 * screen that needs it is open.
 */

/** Shown by iOS the first time the app asks for the microphone. */
const MICROPHONE_PERMISSION = "O pitch ouve você cantar para mostrar a nota e medir o atraso dos fones. Nada é gravado nem enviado.";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  plugins: [
    ...(config.plugins ?? []),
    [
      "react-native-audio-api",
      {
        iosMicrophonePermission: MICROPHONE_PERMISSION,
        iosBackgroundMode: false,
        androidPermissions: ["android.permission.RECORD_AUDIO", "android.permission.MODIFY_AUDIO_SETTINGS"],
        androidForegroundService: false,
      },
    ],
  ],
  extra: {
    ...config.extra,
    // Unset, the app falls back to `defaultServerUrl` in `src/settings/settings.ts`: the local
    // song server in a development build, `DEFAULT_SERVER_URL` in a production one.
    defaultServerUrl: process.env.EXPO_PUBLIC_PITCH_SERVER,
  },
});
