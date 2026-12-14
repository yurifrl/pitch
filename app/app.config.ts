import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Dynamic Expo config over the static `app.json`, the way syscd-app does it:
 * the default song server comes from the environment at build time, so someone
 * building pitch themselves ships their own address. Ajustes can still change
 * it on the phone; `src/settings/settings.ts` falls back to this value.
 *
 *   EXPO_PUBLIC_PITCH_SERVER=https://pitch.example.com bunx expo export
 */
export default ({ config }: ConfigContext): ExpoConfig => ({
  ...(config as ExpoConfig),
  extra: {
    ...config.extra,
    // Unset, the app falls back to `DEFAULT_SERVER_URL` in `src/settings/settings.ts`, the one place it is written.
    defaultServerUrl: process.env.EXPO_PUBLIC_PITCH_SERVER,
  },
});
