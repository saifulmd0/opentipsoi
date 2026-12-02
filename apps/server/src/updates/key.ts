/**
 * Releases are signed in GitHub Actions with the matching private key (secret UPDATE_SIGNING_KEY).
 * An update is installed only if its signature checks out against this key, so a changed or
 * corrupted download is refused even if it came from the right address.
 */
export const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAXA19HXBJXIU0pYxlZDS9rhXJRZDxj3izP7Rih7wfAL4=
-----END PUBLIC KEY-----`;

/** Where releases come from. Forks can point at their own repository with UPDATE_REPO. */
export const DEFAULT_UPDATE_REPO = "saifulmd0/opentipsoi";
