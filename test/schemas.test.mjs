import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import Ajv2020Module from "ajv/dist/2020.js";
import { ACCOUNT_SCOPED_EVENTS, EVENT_FAMILIES, EVENT_TYPES, TEST_EVENT_TYPE, VERSION } from "../dist/index.js";
import { extract, toJsonSchema } from "../scripts/build-schemas.mjs";
import { envelope, visit } from "./helpers.mjs";

const Ajv2020 = Ajv2020Module.default ?? Ajv2020Module;
const root = new URL("../", import.meta.url);
const readJson = async (relative) => JSON.parse(await readFile(new URL(relative, root), "utf8"));
const readme = await readFile(new URL("README.md", root), "utf8");
const ticks = (text) => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

const catalog = await readJson("schemas/catalog.json");
const vendored = await readJson("spec/integrations-webhooks.json");

/** The payload schema the vendored contract gives one event, as OpenAPI writes it. */
const contractPayload = (type) => vendored.contract.delivery.events[type].properties.payload;

test("the catalog lists every event type once, grouped by family, each with its schema file", () => {
  const listed = catalog.families.flatMap((family) => family.events.map((event) => event.type));
  assert.deepEqual(listed, [...EVENT_TYPES]);
  assert.deepEqual(catalog.families.map((family) => family.family), Object.keys(EVENT_FAMILIES));
  for (const family of catalog.families) {
    for (const event of family.events) {
      assert.equal(event.type.split(".")[0], family.family);
      assert.equal(event.schema, `${family.family}/${event.type}.schema.json`);
    }
  }
  assert.equal(catalog.test_event_type, TEST_EVENT_TYPE);
  assert.deepEqual(vendored.contract.event_types, [...EVENT_TYPES]);
});

test("every schema compiles under draft 2020-12 in strict mode", async () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  ajv.compile(await readJson("schemas/envelope.schema.json"));
  for (const type of EVENT_TYPES) {
    const schema = await readJson(`schemas/${type.split(".")[0]}/${type}.schema.json`);
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(schema.$id, `urn:getsales:webhook-event:${type}`);
    ajv.compile(schema);
  }
});

test("an event schema takes its own deliveries and refuses another event's", async () => {
  const ajv = new Ajv2020({ strict: true });
  const received = ajv.compile(await readJson("schemas/messages/messages.received.schema.json"));
  const visited = ajv.compile(await readJson("schemas/signals/signals.website-visited.schema.json"));
  assert.equal(received(envelope()), true, JSON.stringify(received.errors));
  assert.equal(visited(visit()), true, JSON.stringify(visited.errors));
  assert.equal(visited(envelope()), false);
  // The type alone does not make a visit: a reply's payload under it is refused.
  assert.equal(visited(envelope({ type: "signals.website-visited" })), false);
  const { trace_id: _dropped, ...withoutTrace } = envelope();
  assert.equal(received(withoutTrace), false);
  assert.equal(received(envelope({ payload: [] })), false);
  // occurred_at may come or not, and a payload key the contract adds later passes.
  assert.equal(received(envelope({ occurred_at: "2026-11-01T09:12:44+00:00", payload: { ...envelope().payload, anything: { nested: true } } })), true);
});

test("each event schema gives the payload the contract gives: its keys, the required ones and the ones that can be null", async () => {
  for (const type of EVENT_TYPES) {
    const schema = await readJson(`schemas/${type.split(".")[0]}/${type}.schema.json`);
    const payload = schema.properties.payload;
    const contract = contractPayload(type);
    assert.equal(schema.properties.type.const, type);
    assert.deepEqual(Object.keys(payload.properties), Object.keys(contract.properties), type);
    assert.deepEqual(payload.required, contract.required, type);
    for (const [key, field] of Object.entries(contract.properties)) {
      const types = [payload.properties[key].type].flat();
      assert.equal(types.includes("null"), field.nullable === true, `${type} ${key}`);
    }
  }
});

test("an event schema refuses a payload the contract does not allow", async () => {
  const ajv = new Ajv2020({ strict: true });
  const received = ajv.compile(await readJson("schemas/messages/messages.received.schema.json"));
  const { provider_message_sid: _gone, ...missing } = envelope().payload;
  assert.equal(received(envelope({ payload: missing })), false, "a required key is missing");
  assert.equal(received(envelope({ payload: { ...envelope().payload, channel: "sms" } })), false, "a channel outside the list");
  assert.equal(received(envelope({ payload: { ...envelope().payload, conversation_sid: "ub_ms_Jk2mP9nR4qW1" } })), false, "a sid of another kind");
  assert.equal(received(envelope({ payload: { ...envelope().payload, created_at: null } })), false, "null where the contract allows none");

  const visited = ajv.compile(await readJson("schemas/signals/signals.website-visited.schema.json"));
  assert.equal(visited(visit({ person_sid: "cr_pp_Ab12Cd34Ef56" })), true, JSON.stringify(visited.errors));
  assert.equal(visited(visit({ site_domain: null })), false);

  const completed = ajv.compile(await readJson("schemas/tasks/tasks.completed.schema.json"));
  const task = (chosen) => envelope({
    type: "tasks.completed",
    payload: { sid: "ub_tk_Ab12Cd34Ef56", team_sid: "ts_tm_Hx7kQ3mN2pL4", conversation_sid: null, completed_at: "2026-11-01T09:12:44+00:00", chosen_option_id: chosen },
  });
  assert.equal(completed(task(null)), true, JSON.stringify(completed.errors));
  assert.equal(completed(task(1)), true);
  assert.equal(completed(task(0)), false, "the option ids start above 0");
});

test("the envelope schema takes any delivery, the test delivery included", async () => {
  const ajv = new Ajv2020({ strict: true });
  const any = ajv.compile(await readJson("schemas/envelope.schema.json"));
  assert.equal(any(envelope({ type: TEST_EVENT_TYPE, payload: { test: true } })), true);
  for (const type of EVENT_TYPES) assert.equal(any(envelope({ type })), true, type);
  assert.equal(any({ type: "messages.received" }), false);
});

test("a test delivery under a catalog type passes the envelope schema and not that type's own", async () => {
  const ajv = new Ajv2020({ strict: true });
  const any = ajv.compile(await readJson("schemas/envelope.schema.json"));
  const visited = ajv.compile(await readJson("schemas/signals/signals.website-visited.schema.json"));
  // test_webhook with override_event_type: the type it names, around a synthetic payload.
  const probe = envelope({ type: "signals.website-visited", webhook_log_sid: "wh_lg_test00000000", payload: { test: true } });
  assert.equal(any(probe), true);
  assert.equal(visited(probe), false);
});

/** The smallest OpenAPI document that holds the vendored extract, laid out the way the contract lays it out. */
function documentOf(contract) {
  const names = contract.event_types.map((_type, index) => `WebhookDelivery${index}`);
  const refs = names.map((name) => `#/components/schemas/${name}`);
  const events = () => ({ items: { enum: [...contract.event_types, "*"] } });
  const stored = () => ({ properties: { item: { properties: { request_payload: structuredClone(contract.envelope) } } } });
  return {
    info: { title: contract.source.title, version: contract.source.version },
    paths: {
      "/api/webhooks": {
        post: {
          operationId: "create_webhook",
          description: `Subscribe an endpoint. The receiver verifies ${contract.signature_header} with the secret.`,
          callbacks: {
            delivery: {
              "{$request.body#/target_url}": {
                post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookDelivery" } } } } },
              },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        CreateWebhookRequest: { properties: { events: events(), filters: { properties: { account_sid: { description: contract.account_sid_rule } } } } },
        UpdateWebhookRequest: { properties: { events: events() } },
        CreateWebhookResponse: { properties: { item: { properties: { secret: { description: `The ${contract.secret_hex_length}-hex HMAC secret.` } } } } },
        TestWebhookRequest: { properties: { override_event_type: { description: `Send the envelope under this event type instead of ${contract.test_event_type}.` } } },
        CancelWebhookLogResponse: stored(),
        SearchWebhookLogsResponse: { properties: { items: { items: stored() } } },
        WebhookDelivery: {
          description: contract.delivery.description,
          oneOf: refs.map(($ref) => ({ $ref })),
          discriminator: { propertyName: "type", mapping: Object.fromEntries(contract.event_types.map((type, index) => [type, refs[index]])) },
        },
        ...Object.fromEntries(contract.event_types.map((type, index) => [names[index], structuredClone(contract.delivery.events[type])])),
      },
    },
  };
}

test("the vendored extract reads back through the generator unchanged, and a contract that disagrees with itself stops it", () => {
  const { contract } = vendored;
  assert.deepEqual(extract(documentOf(contract)), contract);

  const broken = (change) => {
    const doc = documentOf(contract);
    change(doc.components.schemas, doc);
    return () => extract(doc);
  };
  assert.throws(broken((schemas) => {
    schemas.UpdateWebhookRequest.properties.events.items.enum = contract.event_types.slice(1);
  }), /different events/);
  assert.throws(broken((schemas) => {
    schemas.SearchWebhookLogsResponse.properties.items.items.properties.item.properties.request_payload.required = ["type"];
  }), /stored envelope differently/);
  assert.throws(broken((schemas) => {
    schemas.WebhookDelivery3.properties.team_sid.pattern = "^ts_xx_";
  }), /variants of WebhookDelivery describe the envelope differently/);
  assert.throws(broken((schemas) => {
    for (const site of [schemas.CancelWebhookLogResponse.properties.item, schemas.SearchWebhookLogsResponse.properties.items.items.properties.item]) {
      site.properties.request_payload.required.push("occurred_at");
    }
  }), /typed deliveries and the delivery log describe the envelope differently/);
  assert.throws(broken((schemas) => {
    delete schemas.WebhookDelivery.discriminator.mapping["webhooks.failed"];
  }), /does not map the create_webhook catalog/);
  assert.throws(broken((schemas) => {
    schemas.WebhookDelivery.oneOf.reverse();
  }), /other variants in its oneOf than in its discriminator/);
  assert.throws(broken((schemas) => {
    schemas.WebhookDelivery0.properties.type.enum = [contract.event_types[1]];
  }), /WebhookDelivery0 does not fix type to data-sources\.completed/);
  assert.throws(broken((_schemas, doc) => {
    const callback = doc.paths["/api/webhooks"].post.callbacks.delivery;
    callback["{$request.body#/callback_url}"] = callback["{$request.body#/target_url}"];
    delete callback["{$request.body#/target_url}"];
  }), /no longer posts to/);
});

test("OpenAPI nullable becomes a JSON Schema type list, an exclusive bound becomes the bound itself, and unknown keywords stop the build", () => {
  assert.deepEqual(toJsonSchema({ type: "string", nullable: true, enum: ["a"] }, "x"), { type: ["string", "null"], enum: ["a", null] });
  assert.deepEqual(toJsonSchema({ type: "object", additionalProperties: {}, "x-gs-note": 1 }, "x"), { type: "object", additionalProperties: {} });
  // OpenAPI 3.0 flags a bound as exclusive, draft 2020-12 names the bound: tasks.completed's chosen_option_id is above 0.
  assert.deepEqual(toJsonSchema({ type: "integer", nullable: true, minimum: 0, exclusiveMinimum: true }, "x"), { type: ["integer", "null"], exclusiveMinimum: 0 });
  assert.deepEqual(toJsonSchema({ type: "number", maximum: 1, exclusiveMaximum: false }, "x"), { type: "number", maximum: 1 });
  assert.throws(() => toJsonSchema({ type: "integer", exclusiveMinimum: true }, "x"), /without minimum/);
  assert.throws(() => toJsonSchema({ type: "integer", minimum: 0, exclusiveMinimum: 0 }, "x"), /OpenAPI 3\.0/);
  assert.throws(() => toJsonSchema({ discriminator: { propertyName: "type" } }, "x"), /discriminator/);
});

test("ACCOUNT_SCOPED_EVENTS are the events of the families the contract's account_sid filter names", () => {
  const rule = String(vendored.contract.account_sid_rule);
  const named = /its own and its threads' ([a-z, ]+?)\./.exec(rule)?.[1];
  assert.ok(named, `filters.account_sid no longer reads as this test expects: ${rule}`);
  // "Its own": the events of the sender profile itself.
  const families = ["sender-profiles", ...named.split(/, | and /)];
  for (const family of families) assert.ok(Object.hasOwn(EVENT_FAMILIES, family), family);
  assert.deepEqual([...ACCOUNT_SCOPED_EVENTS], EVENT_TYPES.filter((type) => families.includes(type.split(".")[0])));
});

test("the package version in the code matches package.json", async () => {
  const pkg = await readJson("package.json");
  assert.equal(VERSION, pkg.version);
});

test("the README lists every event with its one-line summary", async () => {
  const { EVENT_SUMMARIES } = await import("../dist/index.js");
  const readme = await readFile(new URL("README.md", root), "utf8");
  for (const type of EVENT_TYPES) {
    assert.ok(readme.includes(`\`${type}\``) && readme.includes(EVENT_SUMMARIES[type]), type);
  }
  const families = Object.keys(EVENT_FAMILIES).length;
  assert.ok(readme.includes(`all ${EVENT_TYPES.length} event types`), "intro count");
  assert.ok(readme.includes(`${EVENT_TYPES.length} event types in ${families} families`), "table count");
});

test("the README's payload table gives each event's keys as the contract does", () => {
  const rows = readme.split("\n")
    .map((line) => line.split("|").map((cell) => cell.trim()))
    .filter((cells) => cells.length === 5 && /^`[a-z0-9-]+\.[a-z0-9-]+`/.test(cells[1]));
  const listed = new Map();
  for (const [, events, keys, nullable] of rows) {
    for (const type of ticks(events)) {
      assert.ok(!listed.has(type), `${type} is listed twice`);
      listed.set(type, { keys: ticks(keys), nullable: ticks(nullable) });
    }
  }
  assert.deepEqual([...listed.keys()].sort(), [...EVENT_TYPES].sort());
  for (const type of EVENT_TYPES) {
    const fields = Object.entries(contractPayload(type).properties).filter(([key]) => key !== "team_sid");
    assert.deepEqual(listed.get(type), {
      keys: fields.map(([key]) => key),
      // A key the contract gives no type is the always-null trace_id of the workflow-records events.
      nullable: fields.filter(([, field]) => field.nullable === true || field.type === undefined).map(([key]) => key),
    }, type);
  }
  const withoutTeam = EVENT_TYPES.filter((type) => !Object.hasOwn(contractPayload(type).properties, "team_sid"));
  const sentence = /except ((?:`[a-z0-9.-]+`(?:, | and )?)+), which leave it to the envelope/.exec(readme.replace(/\s+/g, " "));
  assert.deepEqual(ticks(sentence?.[1] ?? ""), withoutTeam);
});

test("the README's delivery example is a messages.received delivery as the contract types it, every key shown", async () => {
  const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(readme)?.[1] ?? "null");
  const schema = await readJson("schemas/messages/messages.received.schema.json");
  const validate = new Ajv2020({ strict: true }).compile(schema);
  assert.equal(validate(example), true, JSON.stringify(validate.errors));
  assert.deepEqual(Object.keys(example), Object.keys(schema.properties));
  assert.deepEqual(Object.keys(example.payload), schema.properties.payload.required);
});

test("the README's header table names the headers the contract says a delivery carries", () => {
  const named = [...new Set(String(vendored.contract.delivery.description).match(/X-[A-Za-z-]+/g))].sort();
  const table = readme.split("\n").map((line) => /^\| `(X-[A-Za-z-]+)` \|/.exec(line)?.[1]).filter(Boolean).sort();
  assert.ok(named.length > 0);
  assert.deepEqual(table, named);
});
