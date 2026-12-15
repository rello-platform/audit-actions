import assert from "node:assert/strict";
import { test } from "node:test";

import {
  APIKEY_ACTION_BUCKET_VARIANTS,
  CANONICAL_APIKEY_ACTION_MAP,
  CANONICAL_AUDIT_ACTION_SET,
  CRUD_CASE_MAP,
  CRUD_CASE_VARIANTS,
  EXACT_REGISTRY,
  FAMILY_REGISTRY,
  isCanonicalAuditAction,
  listActiveAuditActions,
  matchesAuditActionFamily,
  normalizeApiKeyAuditAction,
  normalizeAuditAction,
  normalizeCrudAction,
} from "./index.js";

test("EXACT_REGISTRY keys === CANONICAL_AUDIT_ACTION_SET", () => {
  const keys = Object.keys(EXACT_REGISTRY);
  assert.equal(keys.length, CANONICAL_AUDIT_ACTION_SET.size);
  for (const k of keys) assert.equal(CANONICAL_AUDIT_ACTION_SET.has(k), true);
});

test("every exact entry conforms to the ratified grammar tiers", () => {
  for (const [action, entry] of Object.entries(EXACT_REGISTRY)) {
    assert.equal(entry.lifecycle, "active", `${action} must be active`);
    assert.ok(
      entry.kind === "crud_composite" || entry.kind === "domain_event",
      `${action} has an invalid kind`,
    );
    if (entry.tier !== undefined) {
      assert.equal(entry.tier, "telemetry", `${action} tier must be telemetry`);
    }
  }
});

test("telemetry tier flagged + excluded from the active dropdown denominator", () => {
  const active = listActiveAuditActions();
  assert.equal(active.includes("boot_preflight_env_mirror_check_v2" as never), false);
  assert.equal(
    active.includes("boot_preflight_env_mirror_divergence_detected" as never),
    false,
  );
  assert.equal(EXACT_REGISTRY.boot_preflight_env_mirror_check_v2.tier, "telemetry");
  assert.equal(
    EXACT_REGISTRY.boot_preflight_env_mirror_divergence_detected.tier,
    "telemetry",
  );
  // ...but they ARE canonical-known (a future guard must not flag them as drift).
  assert.equal(isCanonicalAuditAction("boot_preflight_env_mirror_check_v2"), true);

  // v1 must be tiered identically to v2 (added 2026-08-04). Before this, the
  // same env-mirror row-class was classified two different ways depending only
  // on which spelling wrote it.
  assert.equal(EXACT_REGISTRY.boot_preflight_env_mirror_check.tier, "telemetry");
  assert.equal(active.includes("boot_preflight_env_mirror_check" as never), false);
  assert.equal(isCanonicalAuditAction("boot_preflight_env_mirror_check"), true);
});

test("RETAIN is the default — tier is opt-in, never inferred from absence", () => {
  // The load-bearing property. A retention default that failed toward deletion
  // on a compliance table is the one outcome worse than no tiering at all.
  const tiered = (Object.keys(EXACT_REGISTRY) as (keyof typeof EXACT_REGISTRY)[])
    .filter((k) => EXACT_REGISTRY[k].tier === "telemetry");

  // Exactly the three env-mirror preflight actions carry the opt-out. If this
  // count moves, someone tiered a row-class — that is a compliance decision and
  // must be reviewed, not absorbed as a test update.
  assert.deepEqual(tiered.sort(), [
    "boot_preflight_env_mirror_check",
    "boot_preflight_env_mirror_check_v2",
    "boot_preflight_env_mirror_divergence_detected",
  ]);

  // Every other registered action retains by absence of `tier`.
  for (const k of Object.keys(EXACT_REGISTRY) as (keyof typeof EXACT_REGISTRY)[]) {
    if (!k.startsWith("boot_preflight")) {
      assert.equal(EXACT_REGISTRY[k].tier, undefined, `${k} must not be tiered`);
    }
  }

  // The cost-ledger actions are hard-excluded from tiering (fail-closed trigger
  // guarantee on an append-only financial ledger). They are not in the registry
  // at all today; if they are ever added, they must never carry a tier.
  for (const k of ["COST_LEDGER_APPEND", "COST_LEDGER_REVERSAL"] as const) {
    const entry = (EXACT_REGISTRY as Record<string, { tier?: string } | undefined>)[k];
    assert.equal(entry?.tier, undefined, `${k} must never be tiered`);
  }
});

test("listActiveAuditActions reproduces the dropdown entries, grouped + ordered", () => {
  const active = listActiveAuditActions();
  // "At least": a later release only adds. Each release pins its own growth in its own test.
  assert.ok(active.length >= 102, `active ${active.length}`);

  const crud = active.filter((a) => EXACT_REGISTRY[a].kind === "crud_composite");
  const events = active.filter((a) => EXACT_REGISTRY[a].kind === "domain_event");
  assert.ok(crud.length >= 26, "CRUD/composite optgroup (22 + converted + reactivated + UPDATE_ENTITLEMENT + soft_deleted)");
  assert.ok(
    events.length >= 76,
    "Events optgroup (45 + HUB_LINK_RESENT + invite_resent + GUEST_MLO_DISCLOSURE_ACCEPTED + GUEST_MLO_DATA_RETENTION_EXPIRED + hh_nonqm_type_classified + lead_forked + lead_moved + lead_merged + 5 outreach_series.* + synthetic_login + synthetic_flag_set) + 3 billing.plan_switch.* (G-10R-2b) + 4 Home Insight (HI-72) + 9 Home Insight agent campaigns, CRM and outcome (RE-P1)",
  );

  // Insertion order: every CRUD verb precedes every domain event (single split).
  const firstEventIdx = active.findIndex(
    (a) => EXACT_REGISTRY[a].kind === "domain_event",
  );
  const lastCrudIdx =
    active.length -
    1 -
    [...active].reverse().findIndex((a) => EXACT_REGISTRY[a].kind === "crud_composite");
  assert.ok(lastCrudIdx < firstEventIdx, "CRUD group must precede the events group");

  // Order anchors (head + tail of each group).
  assert.equal(crud[0], "create");
  assert.equal(crud[crud.length - 1], "CONFIG_CHANGE");
  assert.equal(events[0], "ACCOUNT_DELETE_REQUEST");
  assert.equal(events[events.length - 1], "synthetic_flag_set");
});

test("billing.plan_switch.* (G-10R-2b): the three plan-switch actions are canonical, active domain events, retained", () => {
  // Rello's PFP-gateway plan switch writes these three AuditLog actions (admin start, resume of an
  // armed operation, resolve of an observed-state operation). Exact entries, like outreach_series.*.
  const actions = [
    "billing.plan_switch.started",
    "billing.plan_switch.resumed",
    "billing.plan_switch.resolved",
  ] as const;
  const active = listActiveAuditActions() as readonly string[];
  for (const a of actions) {
    assert.equal(isCanonicalAuditAction(a), true, `${a} must be canonical`);
    assert.equal(CANONICAL_AUDIT_ACTION_SET.has(a), true, a);
    const entry = (EXACT_REGISTRY as Record<string, { lifecycle: string; kind: string; tier?: string; description?: string } | undefined>)[a];
    assert.ok(entry, `${a} must have a registry entry`);
    assert.equal(entry?.lifecycle, "active", a);
    assert.equal(entry?.kind, "domain_event", a);
    assert.equal(entry?.tier, undefined, `${a} must never be tiered (retained by default)`);
    assert.equal(active.includes(a), true, `${a} must be in the dropdown denominator`);
    assert.equal(normalizeAuditAction(a), a, `${a} passes through verbatim`);
  }
  // Near-misses are not canonical: the registry is exact, not a prefix.
  for (const bad of ["billing.plan_switch", "billing.plan_switch.start", "billing.plan_switch.completed", "billing.plan_switch.started "]) {
    assert.equal(isCanonicalAuditAction(bad), false, `${JSON.stringify(bad)} must not be canonical`);
  }
  // Registering the three exact actions did not add a billing.* family (that is a separate decision).
  assert.equal(matchesAuditActionFamily("billing.plan_switch.started"), null);
});

// HI-72 (Home Insight v1, spec RELLO-HOME-INSIGHT/_SPEC-FEATURE.md §11.1): the four AuditLog actions
// the Home Insight Rello units write, registered in one release so no unit needs its own bump.
const HOME_INSIGHT_ACTIONS = [
  "billing.meter_cap.updated", // HI-11 Billing "Change cap" PATCH; HI-54 setup saves the cap
  "agent.phone_verified", // HI-41 the texted code is confirmed
  "home_insight.sponsorship.created", // HI-55 convert on a GRANTS_ONLY tenant writes the sponsorship
  "home_insight.sponsorship.moved", // HI-69 the sponsored agent moves to her own account
] as const;

test("HI-72 Home Insight: the four actions are canonical, active domain events, retained", () => {
  const active = listActiveAuditActions() as readonly string[];
  for (const a of HOME_INSIGHT_ACTIONS) {
    assert.equal(isCanonicalAuditAction(a), true, `${a} must be canonical`);
    assert.equal(CANONICAL_AUDIT_ACTION_SET.has(a), true, a);
    const entry = (EXACT_REGISTRY as Record<string, { lifecycle: string; kind: string; tier?: string; description?: string } | undefined>)[a];
    assert.ok(entry, `${a} must have a registry entry`);
    assert.equal(entry?.lifecycle, "active", a);
    assert.equal(entry?.kind, "domain_event", a);
    assert.equal(entry?.tier, undefined, `${a} must never be tiered (retained by default)`);
    assert.ok((entry?.description ?? "").includes("HI-"), `${a} names the Home Insight unit that writes it`);
    assert.equal(active.includes(a), true, `${a} must be in the dropdown denominator`);
    assert.equal(normalizeAuditAction(a), a, `${a} passes through verbatim`);
    // Rello's check:audit-actions resolution rule (scripts/check-audit-actions.ts `resolves`):
    // canonical, or a family, or folds to one. Each action must pass on the first leg alone.
    assert.equal(matchesAuditActionFamily(a), null, `${a} is an exact entry, not a family`);
  }
});

test("HI-72 Home Insight: near-misses are refused and no family was added", () => {
  for (const bad of [
    "billing.meter_cap.update",
    "billing.meter_cap",
    "billing.meter_caps.updated",
    "agent.phone_verify",
    "agent.phone_verification",
    "home_insight.sponsorship.create",
    "home_insight.sponsorship.ended",
    "home_insight.sponsorship.moving",
    "home-insight.sponsorship.created",
    "home_insight.sponsorship.moved ",
    "HOME_INSIGHT.SPONSORSHIP.CREATED",
  ]) {
    assert.equal(isCanonicalAuditAction(bad), false, `${JSON.stringify(bad)} must not be canonical`);
    assert.equal(matchesAuditActionFamily(bad), null, `${JSON.stringify(bad)} must match no family`);
  }
  for (const prefix of ["home_insight.", "billing.", "agent."]) {
    assert.equal(
      FAMILY_REGISTRY.some((f) => f.prefix === prefix || f.prefix.startsWith(prefix)),
      false,
      `no ${prefix} family: these are exact entries (a family is its own decision)`,
    );
  }
});

// RE-P1 (Home Insight for agents, spec RELLO-HOME-INSIGHT/RE-AGENTS-SPEC-261213.md, unit RE-P1): the
// AuditLog actions of the mail campaigns (RE-23, RE-24), the agent's own CRM endpoint (RE-29) and the
// recorded outcome (RE-31), registered in one release so no unit needs its own bump.
const RE_P1_ACTIONS = [
  "home_insight.mail_campaign.approved",
  "home_insight.mail_campaign.paused",
  "home_insight.mail_campaign.skipped",
  "home_insight.mail_campaign.cancelled",
  "home_insight.mail_price.updated",
  "home_insight.crm_endpoint.created",
  "home_insight.crm_endpoint.rotated",
  "home_insight.crm_endpoint.disabled",
  "home_insight.outcome.recorded",
] as const;

test("RE-P1: the nine campaign, price, CRM-endpoint and outcome actions are canonical, active domain events, retained", () => {
  const active = listActiveAuditActions() as readonly string[];
  for (const a of RE_P1_ACTIONS) {
    assert.equal(isCanonicalAuditAction(a), true, `${a} must be canonical`);
    assert.equal(CANONICAL_AUDIT_ACTION_SET.has(a), true, a);
    const entry = (EXACT_REGISTRY as Record<string, { lifecycle: string; kind: string; tier?: string; description?: string } | undefined>)[a];
    assert.ok(entry, `${a} must have a registry entry`);
    assert.equal(entry?.lifecycle, "active", a);
    assert.equal(entry?.kind, "domain_event", a);
    assert.equal(entry?.tier, undefined, `${a} must never be tiered (retained by default)`);
    assert.ok((entry?.description ?? "").includes("RE-"), `${a} names the unit that writes it`);
    assert.equal(active.includes(a), true, `${a} must be in the dropdown denominator`);
    assert.equal(normalizeAuditAction(a), a, `${a} passes through verbatim`);
    assert.equal(matchesAuditActionFamily(a), null, `${a} is an exact entry, not a family`);
  }
  // This release's own growth: nine on top of v0.17.0's 93 active (67 domain events).
  assert.equal(new Set(RE_P1_ACTIONS).size, 9);
  assert.ok(active.length >= 93 + RE_P1_ACTIONS.length, `active ${active.length}`);
});

test("RE-P1: near-misses are refused", () => {
  for (const bad of [
    "home_insight.mail_campaign.approve",
    "home_insight.mail_campaign.canceled",
    "home_insight.mail_campaign.resumed",
    "home_insight.mail_campaign",
    "home_insight.mail_campaigns.paused",
    "mail_campaign.approved",
    "home_insight.mail_price.changed",
    "home_insight.crm_endpoint.rotate",
    "home_insight.crm_endpoint.deleted",
    "home_insight.outcome.record",
    "home-insight.outcome.recorded",
    "home_insight.outcome.recorded ",
  ]) {
    assert.equal(isCanonicalAuditAction(bad), false, `${JSON.stringify(bad)} must not be canonical`);
    assert.equal(matchesAuditActionFamily(bad), null, `${JSON.stringify(bad)} must match no family`);
  }
});

test("isCanonicalAuditAction narrows known + rejects unknown", () => {
  assert.equal(isCanonicalAuditAction("create"), true);
  assert.equal(isCanonicalAuditAction("TenantApp.CREATE"), true);
  assert.equal(isCanonicalAuditAction("rello.meeting_booked"), true);
  assert.equal(isCanonicalAuditAction("agent_today_card_created"), true);
  assert.equal(isCanonicalAuditAction("reactivated"), true);
  assert.equal(isCanonicalAuditAction("soft_deleted"), true);
  assert.equal(isCanonicalAuditAction("not_a_real_action"), false);
  assert.equal(isCanonicalAuditAction(""), false);
});

test("matchesAuditActionFamily matches dotted domain-action prefixes only", () => {
  assert.equal(matchesAuditActionFamily("closing.key_date.created")?.prefix, "closing.key_date.");
  assert.equal(matchesAuditActionFamily("refi_target.snooze")?.prefix, "refi_target.");
  assert.equal(
    matchesAuditActionFamily("lender_llpa_override.soft_deleted")?.prefix,
    "lender_llpa_override.",
  );
  assert.equal(matchesAuditActionFamily("support.suggest_reply")?.prefix, "support.");
  assert.equal(matchesAuditActionFamily("crm.connection.synced")?.prefix, "crm.connection.");
  assert.equal(matchesAuditActionFamily("crm.connection.disconnected")?.prefix, "crm.connection.");
  assert.equal(matchesAuditActionFamily("crm.connection.expiry_reminder_sent")?.prefix, "crm.connection.");
  assert.equal(matchesAuditActionFamily("lead_email.graduated")?.prefix, "lead_email.");
  assert.equal(matchesAuditActionFamily("lead_phone.disposition_recorded")?.prefix, "lead_phone.");
  assert.equal(matchesAuditActionFamily("lead_phone.graduated")?.prefix, "lead_phone.");
  assert.equal(matchesAuditActionFamily("lead_phone.burned")?.prefix, "lead_phone.");
  assert.equal(matchesAuditActionFamily("create"), null);
  // Must NOT claim the signals-owned `<slug>.audit.` signal-type families.
  assert.equal(matchesAuditActionFamily("content-engine.audit.lead.created"), null);
  assert.equal(matchesAuditActionFamily("rello.audit.tenant.updated"), null);
});

test("FAMILY_REGISTRY does not re-declare signals <slug>.audit. families", () => {
  for (const fam of FAMILY_REGISTRY) {
    assert.equal(/\.audit\.$/.test(fam.prefix), false, `${fam.prefix} collides with signals`);
    assert.ok(fam.prefix.endsWith("."), `${fam.prefix} must be a dotted prefix`);
  }
});

// ── step B: normalizer + reverse variant maps ──────────────────────────────

test("CRUD_CASE_MAP folds case/tense to canonical (8 keys, verbatim otherwise)", () => {
  assert.equal(Object.keys(CRUD_CASE_MAP).length, 8);
  assert.equal(normalizeCrudAction("CREATE"), "create");
  assert.equal(normalizeCrudAction("created"), "create");
  assert.equal(normalizeCrudAction("UPDATE"), "update");
  assert.equal(normalizeCrudAction("updated"), "update");
  assert.equal(normalizeCrudAction("DELETE"), "delete");
  assert.equal(normalizeCrudAction("deleted"), "delete");
  assert.equal(normalizeCrudAction("activated"), "ACTIVATE");
  assert.equal(normalizeCrudAction("revoked"), "revoke");
  // verbatim pass-through — NEVER lowercased
  assert.equal(normalizeCrudAction("TENANT_PROVISIONED"), "TENANT_PROVISIONED");
  assert.equal(normalizeCrudAction("rello.meeting_booked"), "rello.meeting_booked");
  assert.equal(normalizeCrudAction("  create  "), "create");
  assert.equal(normalizeCrudAction(""), "");
  assert.equal(normalizeCrudAction(null), "");
});

test("CANONICAL_APIKEY_ACTION_MAP is 28 variants → 4 buckets; legacy fn lowercases on miss", () => {
  assert.equal(Object.keys(CANONICAL_APIKEY_ACTION_MAP).length, 28);
  const buckets = new Set(Object.values(CANONICAL_APIKEY_ACTION_MAP));
  assert.deepEqual([...buckets].sort(), ["create", "grant", "revoke", "update"]);
  for (const [variant, bucket] of Object.entries(CANONICAL_APIKEY_ACTION_MAP)) {
    assert.equal(normalizeApiKeyAuditAction(variant), bucket, `${variant} → ${bucket}`);
  }
  // legacy miss fallback is LOWERCASE (display-surface parity)
  assert.equal(normalizeApiKeyAuditAction("SomethingWeird"), "somethingweird");
  assert.equal(normalizeApiKeyAuditAction(""), "");
});

test("reverse variant maps round-trip every forward entry, canonical included", () => {
  for (const [variant, canonical] of Object.entries(CRUD_CASE_MAP)) {
    assert.ok(CRUD_CASE_VARIANTS[canonical].includes(variant));
    assert.ok(CRUD_CASE_VARIANTS[canonical].includes(canonical));
  }
  for (const [variant, bucket] of Object.entries(CANONICAL_APIKEY_ACTION_MAP)) {
    assert.ok(APIKEY_ACTION_BUCKET_VARIANTS[bucket].includes(variant));
    assert.ok(APIKEY_ACTION_BUCKET_VARIANTS[bucket].includes(bucket));
  }
  // exact reproduction of the shipped derivation order (load-bearing for the
  // byte-identical buildAuditWhere where-clause)
  assert.deepEqual(CRUD_CASE_VARIANTS["update"], ["UPDATE", "updated", "update"]);
  assert.deepEqual(CRUD_CASE_VARIANTS["delete"], ["DELETE", "deleted", "delete"]);
  assert.deepEqual(CRUD_CASE_VARIANTS["ACTIVATE"], ["activated", "ACTIVATE"]);
  assert.deepEqual(CRUD_CASE_VARIANTS["revoke"], ["revoked", "revoke"]);
  assert.deepEqual(APIKEY_ACTION_BUCKET_VARIANTS["update"], [
    "update",
    "UPDATE",
    "apikey.update",
    "apikey.permissions.update",
    "apikey.permissions_replaced",
    "apikey.permission_removed_post_callsite_refactor",
    "apikey.permissions_legacy_slug_removed",
    "apikey.rotated",
    "apikey.tenant_scoped",
  ]);
});

test("normalizeAuditAction: generic CRUD fold + verbatim domain/family pass-through", () => {
  assert.equal(normalizeAuditAction("CREATE"), "create");
  assert.equal(normalizeAuditAction("updated"), "update");
  assert.equal(normalizeAuditAction("activated"), "ACTIVATE");
  assert.equal(normalizeAuditAction("revoked"), "revoke");
  // domain events + families pass VERBATIM (no lowercasing)
  assert.equal(normalizeAuditAction("TENANT_PROVISIONED"), "TENANT_PROVISIONED");
  assert.equal(normalizeAuditAction("rello.meeting_booked"), "rello.meeting_booked");
  assert.equal(normalizeAuditAction("closing.key_date.created"), "closing.key_date.created");
  assert.equal(normalizeAuditAction("lender_llpa_override.soft_deleted"), "lender_llpa_override.soft_deleted");
  // unresolved → trimmed raw VERBATIM (NO lowercasing)
  assert.equal(normalizeAuditAction("SomethingWeird"), "SomethingWeird");
  assert.equal(normalizeAuditAction("  GUEST_MLO_DATA_RETENTION_EXPIRED  "), "GUEST_MLO_DATA_RETENTION_EXPIRED");
  assert.equal(normalizeAuditAction(""), "");
  assert.equal(normalizeAuditAction(null), "");
});

test("normalizeAuditAction: api_key scoping — bucket fold wins (DELETE→revoke)", () => {
  // api_key-scoped: the ApiKey bucket fold takes precedence
  assert.equal(normalizeAuditAction("DELETE", "api_key"), "revoke");
  assert.equal(normalizeAuditAction("apikey.rotated", "api_key"), "update");
  assert.equal(normalizeAuditAction("apikey.mint", "api_key"), "create");
  assert.equal(normalizeAuditAction("ApiKey.PERMISSION_GRANTED", "api_key"), "grant");
  // WITHOUT api_key scope, DELETE folds to the GENERIC delete (not revoke)
  assert.equal(normalizeAuditAction("DELETE"), "delete");
  assert.equal(normalizeAuditAction("DELETE", "lead"), "delete");
  // api_key value not in the bucket map falls through to the CRUD fold then verbatim
  assert.equal(normalizeAuditAction("updated", "api_key"), "update");
  assert.equal(normalizeAuditAction("rello.meeting_booked", "api_key"), "rello.meeting_booked");
  // every ApiKey variant round-trips to its bucket under api_key scope
  for (const [variant, bucket] of Object.entries(CANONICAL_APIKEY_ACTION_MAP)) {
    assert.equal(normalizeAuditAction(variant, "api_key"), bucket, `${variant} → ${bucket}`);
  }
});
