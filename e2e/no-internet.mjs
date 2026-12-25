// Loaded into the test server: only this machine can be reached, so tests never depend on (or bother)
// AniList, MangaBaka or GitHub.
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname !== "127.0.0.1") return Promise.reject(new TypeError(`blocked in tests: ${url.hostname}`));
  return real(input, init);
};
