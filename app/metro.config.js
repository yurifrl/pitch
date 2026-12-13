const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { FileStore } = require("metro-cache");

const config = getDefaultConfig(__dirname);
const repo = path.resolve(__dirname, "..");

// The app imports the repo's pure packages (`chart/`, the server's
// `contract.ts`) by relative path, so Metro watches the whole repo. Packages
// still resolve from the app's own node_modules only: the root's belong to
// the server.
config.watchFolders = [repo];
config.resolver.nodeModulesPaths = [path.join(__dirname, "node_modules")];
config.resolver.disableHierarchicalLookup = true;

// Metro's default cache is shared by every checkout and worktree; keep it per
// checkout, as syscd-app does, so two worktrees never serve each other's bundle.
config.cacheStores = [new FileStore({ root: path.join(__dirname, ".expo", "metro-cache") })];

module.exports = config;
