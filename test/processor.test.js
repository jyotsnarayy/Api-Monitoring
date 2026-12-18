import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { ProcessorService } from "../src/services/processor/ProcessorService.js";
import ProcessorWorker from "../src/services/processor/ProcessorWorker.js";
import eventRepository from "../src/services/processor/repository/EventRepository.js";

const event = {
  eventId: "event_1", eventType: "api.request.completed", eventVersion: 1,
  tenantId: "aaaaaaaaaaaaaaaaaaaaaaaa", projectId: "bbbbbbbbbbbbbbbbbbbbbbbb", apiKeyId: "cccccccccccccccccccccccc",
  occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(), sampleRate: 1,
  data: { method: "GET", path: "/users/:id", statusCode: 200, durationMs: 42, environment: "production" },
};
const content = Buffer.from(JSON.stringify(event));

function fixture(process, publish = async () => {}, headers = {}) {
  const actions = [];
  const channel = {
    ack: () => actions.push("ack"),
    close: async () => actions.push("close"),
  };
  const broker = {
    settings: { queue: "events", retryDelays: [10, 20, 30] },
    publishMessage: async (...args) => { actions.push({ publish: args }); await publish(...args); },
  };
  const worker = new ProcessorWorker({ broker, service: { process }, onFailure: () => actions.push("failure") });
  return { worker, channel, actions, message: { content, properties: { headers, messageId: event.eventId } } };
}

test("processor validates versioned envelopes before storage", async () => {
  let persisted;
  const service = new ProcessorService({ persist: async value => { persisted = value; return { inserted: true }; } });
  await service.process(content);
  assert.equal(persisted.tenantId, event.tenantId);
  for (const value of [Buffer.from("invalid"), Buffer.from(JSON.stringify({ ...event, eventVersion: 2 })), Buffer.from(JSON.stringify({ ...event, tenantId: "forged" })), Buffer.alloc(128 * 1024 + 1)]) {
    await assert.rejects(service.process(value), { statusCode: 400 });
  }
  await assert.rejects(eventRepository.persist({ ...event, tenantId: null }), { statusCode: 400 });
});

test("successful and duplicate persistence are acknowledged only after completion", async () => {
  let complete;
  const f = fixture(() => new Promise(resolve => { complete = resolve; }));
  const pending = f.worker.handle(f.message, f.channel);
  assert.equal(f.actions.length, 0);
  complete({ inserted: false });
  await pending;
  assert.deepEqual(f.actions, ["ack"]);
});

test("transient failure is acknowledged only after confirmed retry publication", async () => {
  let confirm;
  const f = fixture(async () => { throw Error("database unavailable"); }, () => new Promise(resolve => { confirm = resolve; }));
  const pending = f.worker.handle(f.message, f.channel);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.actions.length, 1);
  const [bytes, options, exchange, queue] = f.actions[0].publish;
  assert.equal(bytes, content);
  assert.equal(options.headers["x-retry-count"], 1);
  assert.equal(exchange, "");
  assert.equal(queue, "events.retry.1");
  confirm();
  await pending;
  assert.equal(f.actions[1], "ack");
});

test("invalid messages and exhausted retries are confirmed into the DLQ", async () => {
  for (const [error, headers] of [[Object.assign(Error("invalid"), { statusCode: 400 }), {}], [Error("offline"), { "x-retry-count": 3 }]]) {
    const f = fixture(async () => { throw error; }, undefined, headers);
    await f.worker.handle(f.message, f.channel);
    assert.equal(f.actions[0].publish[3], "events.dlq");
    assert.equal(f.actions[0].publish[1].headers["x-original-queue"], "events");
    assert.equal(f.actions[1], "ack");
  }
});

test("failed handoff closes the channel without acknowledging", async () => {
  const f = fixture(async () => { throw Error("offline"); }, async () => { throw Error("broker offline"); });
  await f.worker.handle(f.message, f.channel);
  assert.ok(!f.actions.includes("ack"));
  assert.ok(f.actions.includes("close"));
  assert.ok(f.actions.includes("failure"));
});

test("invalid retry headers cannot reset the retry budget", async () => {
  const f = fixture(async () => assert.fail("must not process"), undefined, { "x-retry-count": "0" });
  await f.worker.handle(f.message, f.channel);
  assert.equal(f.actions[0].publish[3], "events.dlq");
});

test("shutdown cancels the consumer and waits for in-flight persistence", async () => {
  const channel = new EventEmitter();
  let receive;
  let finish;
  const actions = [];
  channel.prefetch = async count => assert.equal(count, 2);
  channel.consume = async (queue, callback, options) => {
    receive = callback;
    assert.equal(options.noAck, false);
    return { consumerTag: "consumer" };
  };
  channel.cancel = async () => actions.push("cancel");
  channel.ack = () => actions.push("ack");
  const broker = { settings: { queue: "events" }, connect: async () => channel, getStatus: () => "connected" };
  const worker = new ProcessorWorker({ broker, prefetch: 2, service: { process: () => new Promise(resolve => { finish = resolve; }) } });
  await worker.start();
  assert.equal(worker.isReady(), true);
  receive({ content, properties: {} });
  let stopped = false;
  const stopping = worker.stop().then(() => { stopped = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, false);
  assert.equal(worker.isReady(), false);
  assert.deepEqual(actions, ["cancel"]);
  finish();
  await stopping;
  assert.deepEqual(actions, ["cancel", "ack"]);
});
