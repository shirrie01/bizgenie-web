import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import App from "../App";
import { bodyPinHash } from "../premium/founderCampaignGate";

const getCustomerSessionMock = vi.fn();
vi.mock("../billingClient", async (importOriginal) => ({ ...(await importOriginal()), readCustomerBillingState: vi.fn().mockResolvedValue({ status: "not_subscribed", subscription: null }) }));
vi.mock("../session", () => ({ getCustomerSession: (...args) => getCustomerSessionMock(...args), refreshCustomerSession: vi.fn() }));
vi.mock("../authClient", () => ({ onAuthStateChange: vi.fn(() => () => {}), signOut: vi.fn(), signInWithPassword: vi.fn(), signUpWithPassword: vi.fn() }));
const session = { status: "ready", accessToken: "customer-token", tenantId: "tenant-1", projectId: "project-1", brandId: "brand-1" };
const recommendation = { recommendation_id: "11111111-1111-4111-8111-111111111111", tenant_id: "tenant-1", project_id: "project-1", brand_id: "brand-1", campaign_name: "Trade stockist acquisition", explanation: "Because.", create_campaign_payload: { tenant_id: "tenant-1", project_id: "project-1", brand_id: "brand-1", name: "Trade stockist acquisition", goal: "Win stockists", display_timezone: "Europe/London" }, suggested_items: [{ name: "Post", format: "text", platform: "instagram", placement: "feed", destination_label: "Instagram", reason: "r" }] };
const campaignWrites = () => global.fetch.mock.calls.filter(([url, init]) => /\/customer\/campaigns(?:\/|$|\?)/.test(String(url)) && init?.method === "POST");

async function showRecommendation() {
  render(<App />);
  fireEvent.change(screen.getByLabelText(/your goal/i), { target: { value: "Win stockists" } });
  fireEvent.click(screen.getByRole("button", { name: /get my recommendation/i }));
  await screen.findByText("Trade stockist acquisition");
}
beforeEach(() => { getCustomerSessionMock.mockReset(); getCustomerSessionMock.mockResolvedValue(session); global.fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ recommendation }) })); });
afterEach(() => vi.unstubAllEnvs());

describe("founder-profile Studio build: Create campaign is fail-closed", () => {
  it("with an EMPTY compatibility manifest the Create button is not offered and no campaign write of any kind is made (no generic multi-write fallback)", async () => {
    vi.stubEnv("VITE_API_ROUTE_LIMITS", "bridge-founder-release04"); vi.stubEnv("VITE_API_COMPAT_MODE", "enforce"); vi.stubEnv("VITE_FOUNDER_CAMPAIGN_ROOT_API", "true");
    vi.stubEnv("VITE_FOUNDER_CAMPAIGN_BODY_SHA256", "a".repeat(64)); vi.stubEnv("VITE_API_SOURCE_SHA", "dfd49116a0fe6bde11dbc25ca4599a03b8046999"); vi.stubEnv("VITE_API_SERVING_REVISION", "bizgenie-api-staging-00035-juq");
    await showRecommendation();
    expect(screen.queryByRole("button", { name: /create campaign/i })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/not available in this build yet.*Nothing was sent/s);
    expect(campaignWrites()).toHaveLength(0);
  });
  it("outside the founder profile the existing Create button and behaviour are unchanged", async () => {
    await showRecommendation();
    expect(screen.getByRole("button", { name: /create campaign/i })).toBeEnabled();
  });
});

describe("founder-profile build with a verified capability and a pin", () => {
  const approved = { tenant_id: "tenant-1", project_id: "project-1", brand_id: "brand-1", name: "Fonzo — UK Launch Campaign", goal: "Win stockists", display_timezone: "Europe/London", idempotency_key: "bg-r2-founder-campaign-v1" };
  const created = { result: { campaign_version: 1 }, campaign: { campaign_id: "22222222-2222-4222-8222-222222222222", tenant_id: "tenant-1", project_id: "project-1", brand_id: "brand-1", name: approved.name, goal: approved.goal, display_timezone: "Europe/London", version: 1, items: [] } };
  const founderEnv = async () => { vi.stubEnv("VITE_API_ROUTE_LIMITS", "bridge-founder-release04"); vi.stubEnv("VITE_FOUNDER_CAMPAIGN_ROOT_API", "true"); vi.stubEnv("VITE_FOUNDER_CAMPAIGN_BODY_SHA256", await bodyPinHash(approved)); };
  it("a recommendation that is not the approved body (generic strategy title) is refused BEFORE any request: no POST, no content-item writes", async () => {
    await founderEnv(); await showRecommendation();
    fireEvent.click(screen.getByRole("button", { name: /create campaign/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/not the approved campaign\. Nothing was sent/);
    expect(campaignWrites()).toHaveLength(0);
  });
  it("the approved body is sent exactly once, with the fixed key, and no content items are posted", async () => {
    await founderEnv(); global.fetch = vi.fn(async (url, init) => (init?.method === "POST" && /\/customer\/campaigns$/.test(String(url)) ? { ok: true, status: 201, json: async () => created } : { ok: true, status: 200, json: async () => ({ recommendation: { ...recommendation, campaign_name: approved.name, create_campaign_payload: { ...recommendation.create_campaign_payload, name: approved.name } } }) }));
    render(<App />); fireEvent.change(screen.getByLabelText(/your goal/i), { target: { value: "Win stockists" } }); fireEvent.click(screen.getByRole("button", { name: /get my recommendation/i })); await screen.findByText(approved.name);
    fireEvent.click(screen.getByRole("button", { name: /create campaign/i })); await screen.findByText(/Suggested content has not been added/);
    const writes = campaignWrites(); expect(writes).toHaveLength(1); expect(JSON.parse(writes[0][1].body)).toEqual(approved);
    expect(global.fetch.mock.calls.filter(([url, init]) => init?.method === "POST" && !/campaign-recommendations/.test(String(url)))).toHaveLength(1);
  });
});
