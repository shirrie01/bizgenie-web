// BG-A1-CAMPAIGN-UI-GATE: fail-closed gate for the Studio "Create campaign" action under the founder bridge profile.
// In a founder-profile build (VITE_API_ROUTE_LIMITS=bridge-founder-release04) the only campaign write the bridge admits is the ONE pinned founder campaign (fixed intent key + pinned body hash).
// The generic multi-write fallback must never run there, and the pinned client must refuse any body that does not hash to the build's pin. Pure, no network.
export const FOUNDER_PROFILE = "bridge-founder-release04";
export const PIN_PATTERN = /^[a-f0-9]{64}$/;

// Same canonical form as the API (src/campaigns/schema.js canonical): keys sorted recursively, JSON string escaping, UTF-8.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export async function sha256Hex(text) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error("PIN_CHECK_UNAVAILABLE");
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
export const bodyPinHash = (body) => sha256Hex(canonicalJson(body));

// -> { mode: "generic" | "pinned" | "blocked", reason, pin }. "generic" only outside the founder profile (existing behaviour, untouched).
export function decideCampaignCreate({ env = {}, rootCapabilityVerified = false } = {}) {
  if (env.VITE_API_ROUTE_LIMITS !== FOUNDER_PROFILE) return { mode: "generic", reason: null, pin: null };
  if (rootCapabilityVerified !== true) return { mode: "blocked", reason: "FOUNDER_CAMPAIGN_NOT_VERIFIED", pin: null };
  const pin = typeof env.VITE_FOUNDER_CAMPAIGN_BODY_SHA256 === "string" ? env.VITE_FOUNDER_CAMPAIGN_BODY_SHA256.trim().toLowerCase() : "";
  if (!PIN_PATTERN.test(pin)) return { mode: "blocked", reason: "FOUNDER_CAMPAIGN_PIN_MISSING", pin: null };
  return { mode: "pinned", reason: null, pin };
}
export const BLOCKED_MESSAGE = Object.freeze({
  FOUNDER_CAMPAIGN_NOT_VERIFIED: "Campaign creation is not available in this build yet: the approved founder campaign has not been verified for this release. Nothing was sent.",
  FOUNDER_CAMPAIGN_PIN_MISSING: "Campaign creation is not available in this build: the approved campaign is not pinned. Nothing was sent.",
});
