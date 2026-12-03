import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

async function fixture({ controlled = true, ...initial } = {}) {
  const flags = { dialog: false, intro: false, loading: false, revealing: false, ...initial };
  const events = {}, workerEvents = {}, registrationEvents = {};
  const messages = [], timers = new Map(), fields = [];
  let reloads = 0, focuses = 0, sequence = 0, mutation;
  const registration = {
    waiting: { postMessage: message => messages.push(message.type) }, installing: null,
    addEventListener: (type, fn) => { registrationEvents[type] = fn; }, update: async () => {},
  };
  const document = {
    hidden: false, activeElement: null,
    body: { hasAttribute: () => flags.loading, classList: { contains: () => flags.intro } },
    querySelectorAll: () => fields,
    querySelector: () => flags.dialog || flags.revealing ? {} : null,
    addEventListener: (type, fn) => { events[type] = fn; },
  };
  const serviceWorker = {
    controller: controlled ? {} : null,
    register: async () => registration,
    addEventListener: (type, fn) => { workerEvents[type] = fn; },
  };
  const context = vm.createContext({
    document, navigator: { serviceWorker }, Date, Event,
    location: { reload: () => reloads++ },
    window: {
      setTimeout: fn => { timers.set(++sequence, fn); return sequence; },
      clearTimeout: id => timers.delete(id), dispatchEvent: () => focuses++,
    },
    MutationObserver: class { constructor(fn) { mutation = fn; } observe() {} },
  });
  vm.runInContext(fs.readFileSync("public/pwa.js", "utf8").replace(/^export /gm, ""), context);
  await Promise.resolve();
  await Promise.resolve();
  const flush = () => {
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
  };
  flush();
  return {
    flags, fields, document, serviceWorker, registration, registrationEvents, events, workerEvents, messages,
    hold: context.holdUpdates, flush,
    changed: () => { mutation(); flush(); }, reloads: () => reloads, focuses: () => focuses,
  };
}

test("an open choice blocks activation and another tab's update cannot reload it", async () => {
  const f = await fixture({ dialog: true });
  assert.deepEqual(f.messages, []);
  f.workerEvents.controllerchange();
  f.flush();
  assert.equal(f.reloads(), 0);
  f.flags.dialog = false;
  f.changed();
  assert.equal(f.reloads(), 1);
  f.workerEvents.controllerchange();
  f.flush();
  assert.equal(f.reloads(), 1);
});

test("typed code is preserved after blur and a waiting update applies only after it is cleared", async () => {
  const f = await fixture({ loading: true });
  const input = { value: "123", getClientRects: () => [{}] };
  f.fields.push(input);
  f.flags.loading = false;
  f.changed();
  assert.deepEqual(f.messages, []);
  f.workerEvents.controllerchange();
  f.events.focusout();
  f.flush();
  assert.equal(f.reloads(), 0);
  input.value = "";
  f.events.input();
  f.flush();
  assert.equal(f.reloads(), 1);
});

test("pending requests and the following state refresh defer reload until both settle", async () => {
  const f = await fixture();
  const completeMutation = f.hold();
  f.workerEvents.controllerchange();
  f.flush();
  assert.equal(f.reloads(), 0);
  completeMutation();
  const completeRefresh = f.hold();
  f.flush();
  assert.equal(f.reloads(), 0);
  completeMutation(); // A duplicate release must not unlock an unrelated request.
  f.flush();
  assert.equal(f.reloads(), 0);
  completeRefresh();
  f.flush();
  assert.equal(f.reloads(), 1);
});

test("loading, welcome letter, gift reveal and hidden pages block activation", async () => {
  const f = await fixture({ loading: true });
  f.flags.loading = false;
  f.flags.intro = true;
  f.changed();
  assert.deepEqual(f.messages, []);
  f.flags.intro = false;
  f.flags.revealing = true;
  f.changed();
  assert.deepEqual(f.messages, []);
  f.document.hidden = true;
  f.flags.revealing = false;
  f.changed();
  assert.deepEqual(f.messages, []);
  f.document.hidden = false;
  f.events.visibilitychange();
  f.flush();
  assert.deepEqual(f.messages, ["ACTIVATE_UPDATE"]);
});

test("first installation refreshes state without reloading and a later ready worker is activated", async () => {
  const f = await fixture({ controlled: false });
  assert.deepEqual(f.messages, []);
  f.registration.waiting = null;
  f.serviceWorker.controller = {};
  f.workerEvents.controllerchange();
  f.flush();
  assert.equal(f.reloads(), 0);
  assert.equal(f.focuses(), 1);
  let installed;
  f.registration.installing = { addEventListener: (_, fn) => { installed = fn; } };
  f.registrationEvents.updatefound();
  f.registration.waiting = { postMessage: message => f.messages.push(message.type) };
  installed();
  f.flush();
  assert.deepEqual(f.messages, ["ACTIVATE_UPDATE"]);
});
