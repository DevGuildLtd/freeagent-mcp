import { loadApp, saveTokens, tokenStore } from "./config.ts";
import { interactiveLogin } from "./auth.ts";

if (tokenStore === "memory") {
  console.error("FREEAGENT_TOKEN_STORE is memory, so a login here would be lost. Use keychain or file.");
  process.exit(1);
}
const tokens = await interactiveLogin(await loadApp(), {
  timeoutMs: 5 * 60_000,
  onUrl: (url) => console.log(`Open this URL to approve access:\n\n${url}\n`),
});
await saveTokens({ ...tokens, approvedAt: Date.now() });
console.log(`Login done. Tokens saved to the ${tokenStore} store.`);
