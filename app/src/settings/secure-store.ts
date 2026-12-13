/**
 * The phone's `SecretStore`: iOS Keychain / Android Keystore through
 * expo-secure-store, `WHEN_UNLOCKED_THIS_DEVICE_ONLY` so a secret is in no
 * backup and never leaves the phone it was typed on. Same as syscd-app's.
 */

import * as SecureStore from "expo-secure-store";

import type { SecretStore } from "./settings";

export function createSecureStore(): SecretStore {
  const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY } as const;
  return {
    async getSecret(key) {
      return SecureStore.getItemAsync(key, options);
    },
    async setSecret(key, value) {
      if (value === "") return SecureStore.deleteItemAsync(key, options);
      await SecureStore.setItemAsync(key, value, options);
    },
    async removeSecret(key) {
      await SecureStore.deleteItemAsync(key, options);
    },
  };
}
