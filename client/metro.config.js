const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { FileStore } = require("metro-cache");

const projectRoot = __dirname;
const sharedRoot = path.resolve(projectRoot, "../shared");

const config = getDefaultConfig(projectRoot);

// The shared package lives outside the client, so Metro has to watch it to
// bundle it. Only it: the API's folder is nothing the page can reach.
config.watchFolders = [...(config.watchFolders ?? []), sharedRoot];

// `@shared/*` is resolved from tsconfig.json's `paths` by Expo's own
// tsconfigPaths support, the way budget's client does it. Node resolution is
// left hierarchical on purpose: nothing in shared/src imports a package, and a
// shared file that reached for a client-only one (react, expo-*) then fails to
// bundle instead of quietly resolving out of client/node_modules.

// Metro's default cache is shared by every checkout and worktree; keep it per
// checkout, as syscd-app does, so two worktrees never serve each other's bundle.
config.cacheStores = [new FileStore({ root: path.join(projectRoot, ".expo", "metro-cache") })];

module.exports = config;
