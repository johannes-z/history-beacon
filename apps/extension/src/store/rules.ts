import {
  DEFAULT_PRIVACY_RULES,
  mergeRules,
  sanitizeUrl,
  type SanitizeResult,
} from "@hb/shared/url";
import { getServerConfig, getSettings, serverOrigin } from "./settings.ts";

/** Local rules are added to the server's: either side can exclude, neither can re-include. */
export async function loadSanitizer(): Promise<(url: string) => SanitizeResult> {
  const [settings, server] = await Promise.all([getSettings(), getServerConfig()]);
  const rules = mergeRules(settings.localRules, server?.rules ?? DEFAULT_PRIVACY_RULES);
  const own = serverOrigin(settings);
  return (url) => sanitizeUrl(url, rules, own);
}
