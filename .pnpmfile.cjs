// The server imports only @better-auth/expo's server plugin. Its optional Expo peers serve the
// unused client entry, yet resolve to the mobile app's copies and pull React Native into the
// server image.
function readPackage(pkg) {
  if (pkg.name === "@better-auth/expo") {
    for (const name of Object.keys(pkg.peerDependencies ?? {})) {
      if (name.startsWith("expo-")) {
        delete pkg.peerDependencies[name];
        delete pkg.peerDependenciesMeta?.[name];
      }
    }
  }
  // Neither rakazo nor @composio/core/@earendil-works/pi-ai uses openai's Bedrock or X.509 mTLS
  // entrypoints. Pruning those two optional peers prevents pnpm from splitting openai@7.76.0 into
  // duplicate snapshots on differing parent versions of @aws-sdk/credential-provider-node and undici.
  if (pkg.name === "openai") {
    for (const name of ["@aws-sdk/credential-provider-node", "undici"]) {
      delete pkg.peerDependencies?.[name];
      delete pkg.peerDependenciesMeta?.[name];
    }
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
