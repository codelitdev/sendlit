import { describe, expect, it } from "bun:test";
import { mockSendLit } from "./test-utils";

type Case = [
  string,
  (sendlit: ReturnType<typeof mockSendLit>["sendlit"]) => Promise<unknown>,
  { method: string; path: string; query?: string; body?: unknown },
];

const cases: Case[] = [
  [
    "contacts.create",
    (s) =>
      s.contacts.create({
        email: "ada@example.com",
        name: "Ada",
        tags: ["courselit"],
        customFields: { plan: "pro" },
      }),
    {
      method: "POST",
      path: "/contacts",
      body: {
        email: "ada@example.com",
        name: "Ada",
        tags: ["courselit"],
        customFields: { plan: "pro" },
      },
    },
  ],
  [
    "forms.create",
    (s) => s.forms.create({ name: "Newsletter", doubleOptIn: true }),
    {
      method: "POST",
      path: "/forms",
      body: { name: "Newsletter", doubleOptIn: true },
    },
  ],
  [
    "forms.update",
    (s) => s.forms.update("frm_1", { doubleOptIn: false }),
    { method: "PATCH", path: "/forms/frm_1", body: { doubleOptIn: false } },
  ],
  [
    "forms.submit",
    (s) =>
      s.forms.submit("frm_1", {
        email: "ada@example.com",
        name: "Ada",
        clientIp: "203.0.113.7",
      }),
    {
      method: "POST",
      path: "/forms/frm_1/submissions",
      body: { email: "ada@example.com", name: "Ada", clientIp: "203.0.113.7" },
    },
  ],
  [
    "forms.confirm",
    (s) => s.forms.confirm("frm_1", "tok_abc"),
    { method: "POST", path: "/forms/frm_1/confirmations", body: { token: "tok_abc" } },
  ],
  [
    "forms.confirm with the person's IP and browser",
    (s) =>
      s.forms.confirm("frm_1", "tok_abc", {
        clientIp: "203.0.113.7",
        userAgent: "FanBrowser/1.0",
      }),
    {
      method: "POST",
      path: "/forms/frm_1/confirmations",
      body: { token: "tok_abc", clientIp: "203.0.113.7", userAgent: "FanBrowser/1.0" },
    },
  ],
  [
    "contacts.list",
    (s) => s.contacts.list({ q: "ada", offset: 2, rowsPerPage: 10 }),
    {
      method: "GET",
      path: "/contacts",
      query: "?q=ada&offset=2&rowsPerPage=10",
    },
  ],
  [
    "contacts.update",
    (s) => s.contacts.update("con_1", { subscribed: false }),
    {
      method: "PATCH",
      path: "/contacts/con_1",
      body: { subscribed: false },
    },
  ],
  [
    "contacts.remove",
    (s) => s.contacts.remove("con_1"),
    { method: "DELETE", path: "/contacts/con_1" },
  ],
  [
    "contacts.removeTag",
    (s) => s.contacts.removeTag("con_1", "vip"),
    { method: "DELETE", path: "/contacts/con_1/tags/vip" },
  ],
  [
    "contacts.consent",
    (s) => s.contacts.consent("con_1"),
    { method: "GET", path: "/contacts/con_1/consent" },
  ],
  [
    "contacts.import",
    (s) =>
      s.contacts.import({
        contacts: [{ email: "a@example.com" }],
        consentConfirmed: true,
      }),
    {
      method: "POST",
      path: "/contacts/import",
      body: { contacts: [{ email: "a@example.com" }], consentConfirmed: true },
    },
  ],
  [
    "contacts.deliveries",
    (s) => s.contacts.deliveries("con_1"),
    { method: "GET", path: "/contacts/con_1/deliveries" },
  ],
  [
    "contacts.events",
    (s) => s.contacts.events("con_1", { page: 2, limit: 5, name: "course purchased" }),
    {
      method: "GET",
      path: "/contacts/con_1/events",
      query: "?page=2&limit=5&name=course%20purchased",
    },
  ],
  [
    "events.track",
    (s) =>
      s.events.track({
        email: "ada@example.com",
        eventName: "course purchased",
        properties: { courseName: "Rust 101", price: 49 },
        idempotencyKey: "order_8812",
        contact: { name: "Ada", customFields: { plan: "pro" } },
      }),
    {
      method: "POST",
      path: "/events",
      body: {
        email: "ada@example.com",
        eventName: "course purchased",
        properties: { courseName: "Rust 101", price: 49 },
        idempotencyKey: "order_8812",
        contact: { name: "Ada", customFields: { plan: "pro" } },
      },
    },
  ],
  [
    "events.definitions.list",
    (s) => s.events.definitions.list(),
    { method: "GET", path: "/events/definitions" },
  ],
  [
    "events.definitions.get (name with a space)",
    (s) => s.events.definitions.get("course purchased"),
    { method: "GET", path: "/events/definitions/course%20purchased" },
  ],
  [
    "events.definitions.get (reserved characters)",
    (s) => s.events.definitions.get("plan/upgraded?"),
    { method: "GET", path: "/events/definitions/plan%2Fupgraded%3F" },
  ],
  [
    "events.definitions.create",
    (s) =>
      s.events.definitions.create({
        name: "course purchased",
        description: "A paid enrollment",
        properties: [{ key: "price", type: "number" }],
      }),
    {
      method: "POST",
      path: "/events/definitions",
      body: {
        name: "course purchased",
        description: "A paid enrollment",
        properties: [{ key: "price", type: "number" }],
      },
    },
  ],
  [
    "events.definitions.update",
    (s) =>
      s.events.definitions.update("course purchased", {
        description: null,
        properties: [{ key: "courseName", type: "string" }],
      }),
    {
      method: "PATCH",
      path: "/events/definitions/course%20purchased",
      body: {
        description: null,
        properties: [{ key: "courseName", type: "string" }],
      },
    },
  ],
  [
    "events.definitions.delete",
    (s) => s.events.definitions.delete("course purchased"),
    { method: "DELETE", path: "/events/definitions/course%20purchased" },
  ],
  [
    "segments.create",
    (s) =>
      s.segments.create({
        name: "Pro",
        filter: { aggregator: "and", filters: [] },
      }),
    {
      method: "POST",
      path: "/segments",
      body: { name: "Pro", filter: { aggregator: "and", filters: [] } },
    },
  ],
  [
    "segments.update",
    (s) => s.segments.update("seg_1", { name: "Pro users" }),
    {
      method: "PATCH",
      path: "/segments/seg_1",
      body: { name: "Pro users" },
    },
  ],
  [
    "templates.list",
    (s) => s.templates.list({ purpose: "marketing" }),
    { method: "GET", path: "/templates", query: "?purpose=marketing" },
  ],
  [
    "templates.listSystem",
    (s) => s.templates.listSystem(),
    { method: "GET", path: "/system-templates" },
  ],
  [
    "templates.duplicate",
    (s) => s.templates.duplicate("tpl_1", { title: "Copy" }),
    {
      method: "POST",
      path: "/templates/tpl_1/duplicate",
      body: { title: "Copy" },
    },
  ],
  [
    "templates.remove",
    (s) => s.templates.remove("tpl_1"),
    { method: "DELETE", path: "/templates/tpl_1" },
  ],
  [
    "sequences.create",
    (s) => s.sequences.create({ type: "broadcast", templateId: "tpl_1" }),
    {
      method: "POST",
      path: "/sequences",
      body: { type: "broadcast", templateId: "tpl_1" },
    },
  ],
  [
    "sequences.list",
    (s) => s.sequences.list({ type: "sequence" }),
    { method: "GET", path: "/sequences", query: "?type=sequence" },
  ],
  [
    "sequences.update",
    (s) =>
      s.sequences.update("seq_1", {
        triggerType: "subscriber:added",
      }),
    {
      method: "PATCH",
      path: "/sequences/seq_1",
      body: { triggerType: "subscriber:added" },
    },
  ],
  [
    "sequences.addEmail",
    (s) => s.sequences.addEmail("seq_1", { templateId: "tpl_1" }),
    {
      method: "POST",
      path: "/sequences/seq_1/emails",
      body: { templateId: "tpl_1" },
    },
  ],
  [
    "sequences.updateEmail",
    (s) =>
      s.sequences.updateEmail("seq_1", "eml_1", {
        subject: "Welcome",
        published: true,
      }),
    {
      method: "PATCH",
      path: "/sequences/seq_1/emails/eml_1",
      body: { subject: "Welcome", published: true },
    },
  ],
  [
    "sequences.removeEmail",
    (s) => s.sequences.removeEmail("seq_1", "eml_1"),
    { method: "DELETE", path: "/sequences/seq_1/emails/eml_1" },
  ],
  [
    "sequences.start",
    (s) => s.sequences.start("seq_1"),
    { method: "POST", path: "/sequences/seq_1/start" },
  ],
  [
    "sequences.pause",
    (s) => s.sequences.pause("seq_1"),
    { method: "POST", path: "/sequences/seq_1/pause" },
  ],
  [
    "sequences.stats",
    (s) => s.sequences.stats("seq_1"),
    { method: "GET", path: "/sequences/seq_1/stats" },
  ],
  [
    "sequences.deliveries",
    (s) => s.sequences.deliveries("seq_1", { outcome: "bounced", itemsPerPage: 25 }),
    {
      method: "GET",
      path: "/sequences/seq_1/deliveries",
      query: "?outcome=bounced&itemsPerPage=25",
    },
  ],
  [
    "sequences.subscribers",
    (s) => s.sequences.subscribers("seq_1", { page: 1, limit: 20 }),
    {
      method: "GET",
      path: "/sequences/seq_1/subscribers",
      query: "?page=1&limit=20",
    },
  ],
  [
    "sequences.sendEmailTest",
    (s) => s.sequences.sendEmailTest("seq_1", "eml_1", { to: ["ada@example.com"] }),
    {
      method: "POST",
      path: "/sequences/seq_1/emails/eml_1/test",
      body: { to: ["ada@example.com"] },
    },
  ],
  ["tags.list", (s) => s.tags.list(), { method: "GET", path: "/tags" }],
  [
    "tags.references",
    (s) => s.tags.references("early bird"),
    { method: "GET", path: "/tags/early%20bird/references" },
  ],
  [
    "tags.rename",
    (s) => s.tags.rename("vip", { name: "VIP" }),
    { method: "PATCH", path: "/tags/vip", body: { name: "VIP" } },
  ],
  ["tags.remove", (s) => s.tags.remove("vip"), { method: "DELETE", path: "/tags/vip" }],
  [
    "settings.general.get",
    (s) => s.settings.general.get(),
    { method: "GET", path: "/settings/general" },
  ],
  [
    "settings.general.update with a postal address",
    (s) =>
      s.settings.general.update({
        postalAddress: {
          line1: "18 Harbour Lane",
          city: "Bristol",
          postalCode: "BS1 4RN",
          country: "GB",
        },
      }),
    {
      method: "PUT",
      path: "/settings/general",
      body: {
        postalAddress: {
          line1: "18 Harbour Lane",
          city: "Bristol",
          postalCode: "BS1 4RN",
          country: "GB",
        },
      },
    },
  ],
  [
    "settings.general.update clearing the postal address",
    (s) => s.settings.general.update({ postalAddress: null }),
    { method: "PUT", path: "/settings/general", body: { postalAddress: null } },
  ],
  ["overview.get", (s) => s.overview.get(), { method: "GET", path: "/overview" }],
  [
    "overview.get with range",
    (s) => s.overview.get({ rangeDays: 30 }),
    { method: "GET", path: "/overview", query: "?rangeDays=30" },
  ],
  [
    "emails.send",
    (s) =>
      s.emails.send({
        to: "ada@example.com",
        subject: "Your receipt",
        templateId: "tpl_1",
        variables: { amount: 10 },
        idempotencyKey: "order_1",
      }),
    {
      method: "POST",
      path: "/emails",
      body: {
        to: "ada@example.com",
        subject: "Your receipt",
        templateId: "tpl_1",
        variables: { amount: 10 },
        idempotencyKey: "order_1",
      },
    },
  ],
  [
    "emails.get",
    (s) => s.emails.get("txe_1"),
    { method: "GET", path: "/emails/txe_1" },
  ],
  [
    "emails.list",
    (s) => s.emails.list({ status: "sent" }),
    { method: "GET", path: "/emails", query: "?status=sent" },
  ],
  [
    "provisioning.provisionTeam",
    (s) =>
      s.provisioning.provisionTeam({
        externalId: "school_1",
        name: "Acme",
      }),
    {
      method: "POST",
      path: "/provisioning/teams",
      body: { externalId: "school_1", name: "Acme" },
    },
  ],
  [
    "provisioning.updateTeam",
    (s) => s.provisioning.updateTeam("team_1", { name: "Acme 2" }),
    {
      method: "PATCH",
      path: "/provisioning/teams/team_1",
      body: { name: "Acme 2" },
    },
  ],
  [
    "provisioning.updateTeam with a postal address",
    (s) =>
      s.provisioning.updateTeam("team_1", {
        postalAddress: { line1: "1 Main St", city: "Pune", country: "IN" },
      }),
    {
      method: "PATCH",
      path: "/provisioning/teams/team_1",
      body: { postalAddress: { line1: "1 Main St", city: "Pune", country: "IN" } },
    },
  ],
  [
    "provisioning.createTeamKey",
    (s) => s.provisioning.createTeamKey("team_1", { name: "prod" }),
    {
      method: "POST",
      path: "/provisioning/teams/team_1/keys",
      body: { name: "prod" },
    },
  ],
  [
    "provisioning.suspendTeam",
    (s) => s.provisioning.suspendTeam("team_1"),
    { method: "POST", path: "/provisioning/teams/team_1/suspend" },
  ],
  [
    "provisioning.resumeTeam",
    (s) => s.provisioning.resumeTeam("team_1"),
    { method: "POST", path: "/provisioning/teams/team_1/resume" },
  ],
  [
    "provisioning.archiveTeam",
    (s) => s.provisioning.archiveTeam("team_1"),
    { method: "DELETE", path: "/provisioning/teams/team_1" },
  ],
  [
    "provisioning.purgeTeam",
    (s) => s.provisioning.purgeTeam("team_1", { externalId: "school_1" }),
    {
      method: "POST",
      path: "/provisioning/teams/team_1/purge",
      body: { externalId: "school_1" },
    },
  ],
  [
    "provisioning.getTeamPurge",
    (s) => s.provisioning.getTeamPurge("team_1"),
    { method: "GET", path: "/provisioning/teams/team_1/purge" },
  ],
  [
    "provisioning.getTeamUsage",
    (s) => s.provisioning.getTeamUsage("team_1"),
    { method: "GET", path: "/provisioning/teams/team_1/usage" },
  ],
  [
    "suppressions.list",
    (s) => s.suppressions.list({ reason: "hard_bounce" }),
    { method: "GET", path: "/suppressions", query: "?reason=hard_bounce" },
  ],
  [
    "suppressions.get",
    (s) => s.suppressions.get("sup_1"),
    { method: "GET", path: "/suppressions/sup_1" },
  ],
  [
    "suppressions.release",
    (s) => s.suppressions.release("sup_1", { explanation: "Fixed" }),
    {
      method: "POST",
      path: "/suppressions/sup_1/release",
      body: { explanation: "Fixed" },
    },
  ],
  [
    "deliveryEvents.list",
    (s) => s.deliveryEvents.list({ itemsPerPage: 5 }),
    { method: "GET", path: "/delivery-events", query: "?itemsPerPage=5" },
  ],
  [
    "deliveryEvents.get",
    (s) => s.deliveryEvents.get("dev_1"),
    { method: "GET", path: "/delivery-events/dev_1" },
  ],
];

describe("resources", () => {
  it.each(cases)("%s", async (_name, run, expected) => {
    const { sendlit, requests } = mockSendLit();
    await run(sendlit);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.method).toBe(expected.method);
    expect(request.url.pathname).toBe(expected.path);
    expect(request.url.search).toBe(expected.query ?? "");
    expect(request.body).toEqual(expected.body);
    if (expected.body !== undefined) {
      expect(request.headers["content-type"]).toBe("application/json");
    }
  });

  it("resolves void for 204 responses", async () => {
    const { sendlit } = mockSendLit({ status: 204 });
    await expect(sendlit.segments.remove("seg_1")).resolves.toBeUndefined();
  });

  it("returns the response body", async () => {
    const contact = { contactId: "con_1", email: "ada@example.com" };
    const { sendlit } = mockSendLit({ status: 201, body: contact });
    await expect(
      sendlit.contacts.create({ email: "ada@example.com" }) as Promise<unknown>,
    ).resolves.toEqual(contact);
  });
});

describe("listAll", () => {
  it("walks every page until total is reached", async () => {
    const { sendlit, requests } = mockSendLit([
      {
        status: 200,
        body: {
          items: [{ contactId: "con_1" }, { contactId: "con_2" }],
          total: 3,
        },
      },
      {
        status: 200,
        body: { items: [{ contactId: "con_3" }], total: 3 },
      },
    ]);
    const ids: string[] = [];
    for await (const contact of sendlit.contacts.listAll({
      q: "a",
      rowsPerPage: 2,
    })) {
      ids.push(contact.contactId);
    }
    expect(ids).toEqual(["con_1", "con_2", "con_3"]);
    expect(requests.map((r) => r.url.search)).toEqual([
      "?q=a&rowsPerPage=2&offset=1",
      "?q=a&rowsPerPage=2&offset=2",
    ]);
  });

  it("stops on an empty page", async () => {
    const { sendlit, requests } = mockSendLit({
      status: 200,
      body: { items: [], total: 10 },
    });
    const items = [];
    for await (const item of sendlit.emails.listAll()) items.push(item);
    expect(items).toEqual([]);
    expect(requests).toHaveLength(1);
  });
});
