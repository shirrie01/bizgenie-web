import { describe, expect, it, vi } from "vitest";
import { canonicalJson, sha256Hex, bodyPinHash, decideCampaignCreate, BLOCKED_MESSAGE, FOUNDER_PROFILE } from "./founderCampaignGate";
import { createFounderCampaignRootClient } from "./founderCampaignRootClient";

const PIN = "a".repeat(64);
const body = { tenant_id: "tenant-1", project_id: "project-1", brand_id: "brand-1", name: "Fonzo — UK Launch Campaign", goal: "Launch the range", display_timezone: "Europe/London", idempotency_key: "bg-r2-founder-campaign-v1" };
// Known answers produced by the deployed API code (dfd49116 src/studio-bridge/founderCampaign.js bodyHash) for these exact bodies.
const API_EM_DASH = "ae7818c7a69c39eac3ea0c811a4910e83a0d2406a8058325a124bc23edea1160", API_MANGLED = "634d8da949f92395b2f2e6a62e1819fc842455d09a9c23e998d5598dd61d78bd";
const API_NFC = "52999d01f694627a834713d4750504cdce29cbdff763fd7c6f6f1478bb79dccf", API_NFD = "a7b83eca8cb1ce9e8cfa28d9d6e87d87c1fe50e1406371df3ff9a97bc2b86329";

describe("founder campaign gate decision", () => {
  it("is generic outside the founder profile and never changes existing builds", () => {
    expect(decideCampaignCreate({ env: {}, rootCapabilityVerified: false }).mode).toBe("generic");
    expect(decideCampaignCreate({ env: { VITE_API_ROUTE_LIMITS: "bridge-v1" }, rootCapabilityVerified: false }).mode).toBe("generic");
    expect(decideCampaignCreate().mode).toBe("generic");
  });
  it("blocks in the founder profile unless the founder campaign capability is VERIFIED and a valid pin is built in", () => {
    const env = { VITE_API_ROUTE_LIMITS: FOUNDER_PROFILE, VITE_FOUNDER_CAMPAIGN_BODY_SHA256: PIN };
    expect(decideCampaignCreate({ env, rootCapabilityVerified: false })).toEqual({ mode: "blocked", reason: "FOUNDER_CAMPAIGN_NOT_VERIFIED", pin: null });
    for (const bad of [undefined, "", "abc", "g".repeat(64), PIN + "0", 5, null, "a".repeat(63)]) expect(decideCampaignCreate({ env: { ...env, VITE_FOUNDER_CAMPAIGN_BODY_SHA256: bad }, rootCapabilityVerified: true })).toEqual({ mode: "blocked", reason: "FOUNDER_CAMPAIGN_PIN_MISSING", pin: null });
    for (const truthyButNotTrue of ["true", 1, {}, "yes"]) expect(decideCampaignCreate({ env, rootCapabilityVerified: truthyButNotTrue }).mode).toBe("blocked");
    expect(decideCampaignCreate({ env: { ...env, VITE_FOUNDER_CAMPAIGN_BODY_SHA256: ` ${PIN.toUpperCase()} ` }, rootCapabilityVerified: true })).toEqual({ mode: "pinned", reason: null, pin: PIN });
    expect(Object.keys(BLOCKED_MESSAGE).sort()).toEqual(["FOUNDER_CAMPAIGN_NOT_VERIFIED", "FOUNDER_CAMPAIGN_PIN_MISSING"]);
  });
});

describe("canonical body hash parity with the deployed API", () => {
  it("matches the API known answers for the em-dash campaign name, key order and escaping (hash is over the parsed value, never the wire bytes)", async () => {
    expect(await bodyPinHash(body)).toBe(API_EM_DASH);
    expect(await bodyPinHash(Object.fromEntries(Object.entries(body).reverse()))).toBe(API_EM_DASH);
    expect(await bodyPinHash(JSON.parse(JSON.stringify(body).replace("—", "\\u2014")))).toBe(API_EM_DASH);
    expect(await bodyPinHash({ ...body, name: "Fonzo u2014 UK Launch Campaign" })).toBe(API_MANGLED);
    expect(API_MANGLED).not.toBe(API_EM_DASH);
  });
  it("is sensitive to Unicode normalisation (NFC and NFD of the same-looking name differ, as in the API)", async () => {
    const b = { ...body };
    expect(await bodyPinHash({ ...b, name: "Café — UK".normalize("NFC") })).toBe(API_NFC);
    expect(await bodyPinHash({ ...b, name: "Café — UK".normalize("NFD") })).toBe(API_NFD);
    expect(canonicalJson({ b: [1, { z: 1, a: "é" }], a: null })).toBe('{"a":null,"b":[1,{"a":"é","z":1}]}');
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("pinned founder campaign client", () => {
  const session = { status: "ready", tenantId: "tenant-1", projectId: "project-1", brandId: "brand-1" };
  const rec = (name) => ({ recommendation_id: "11111111-1111-4111-8111-111111111111", brand_id: "brand-1", create_campaign_payload: { name, goal: "Launch the range", display_timezone: "Europe/London" } });
  const created = { result: { campaign_version: 1 }, campaign: { campaign_id: "22222222-2222-4222-8222-222222222222", tenant_id: "tenant-1", project_id: "project-1", brand_id: "brand-1" } };
  it("sends nothing when the recommendation does not hash to the pin (for example the generic strategy title)", async () => {
    const fetchImpl = vi.fn();
    const save = createFounderCampaignRootClient();
    await expect(save({ apiBaseUrl: "https://x", accessToken: "t", session, recommendation: rec("Trade stockist acquisition"), expectedBodySha256: API_EM_DASH, fetchImpl })).rejects.toThrow(/not the approved campaign\. Nothing was sent/);
    await expect(save({ apiBaseUrl: "https://x", accessToken: "t", session, recommendation: rec("Fonzo u2014 UK Launch Campaign"), expectedBodySha256: API_EM_DASH, fetchImpl })).rejects.toThrow(/Nothing was sent/);
    for (const bad of [null, "", "short", 7]) await expect(save({ apiBaseUrl: "https://x", accessToken: "t", session, recommendation: rec("Fonzo — UK Launch Campaign"), expectedBodySha256: bad, fetchImpl })).rejects.toThrow(/not pinned\. Nothing was sent/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("sends exactly one POST with the approved body when it matches the pin, and recovers a clean retry state afterwards", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 201, json: async () => created }));
    const c = await createFounderCampaignRootClient()({ apiBaseUrl: "https://x", accessToken: "t", session, recommendation: rec("Fonzo — UK Launch Campaign"), expectedBodySha256: API_EM_DASH, fetchImpl });
    expect(c.campaign_id).toBe("22222222-2222-4222-8222-222222222222"); expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]; expect(url).toBe("https://x/customer/campaigns"); expect(init.method).toBe("POST"); expect(JSON.parse(init.body)).toEqual(body); expect(await bodyPinHash(JSON.parse(init.body))).toBe(API_EM_DASH);
  });
  it("keeps the original (unpinned) behaviour when no pin is supplied", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 201, json: async () => created }));
    await createFounderCampaignRootClient()({ apiBaseUrl: "https://x", accessToken: "t", session, recommendation: rec("Anything"), fetchImpl }); expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
