import { moveRider, routeLocation, setOrigin } from "./map.js";

const byId = id => document.getElementById(id);
const run = byId("run");
const next = byId("next");
const reset = byId("resetButton");
const ask = byId("ask");
const entries = byId("entries");
const stages = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
const timeline = [...document.querySelectorAll("#timeline li")];
const clock = () => new Date().toTimeString().slice(0, 8);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
for (const row of timeline) {
  row.insertAdjacentHTML("afterbegin", '<svg class="icon"><use href="#check"/></svg>');
  row.append(document.createElement("time"));
}

let enabled = false;
let playing = false;
let busy = false;
let timer;
let stream;
let actors;
let key;
let order;
let step = 0;
const orderPath = () => "/api/orders/" + order.id;
const riderPath = () => "/api/riders/" + actors.rider.id;
const finished = () => order?.status === "DELIVERED";

function signal(id, message, active = false) {
  byId(id).textContent = message;
  byId(id).classList.toggle("on", active);
}

function log(method, path, text, code, ms) {
  const row = document.createElement("div");
  row.className = "entry";
  function cell(tag, value, className = "") {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = value;
    row.append(el);
  }
  cell("time", clock());
  cell("b", method, method.toLowerCase());
  const endpoint = path.replace(/\b[0-9a-f-]{36}\b/gi, id => id.slice(0, 8));
  cell("code", endpoint);
  row.querySelector("code").title = path;
  cell("span", text);
  cell("b", code ?? "", code >= 400 ? "error" : "");
  cell("small", ms === undefined ? "" : Math.round(ms) + " ms");
  entries.prepend(row);
  if (entries.children.length > 80) entries.lastChild.remove();
}

// Never put JWTs or actor payloads in the activity log.
async function request(path, description, role, body, method = "POST") {
  const start = performance.now();
  const headers = {};
  if (role) headers.Authorization = "Bearer " + actors[role].token;
  if (body) headers["Content-Type"] = "application/json";
  if (path === "/api/orders") headers["Idempotency-Key"] = key;
  let res;
  try {
    res = await fetch(path, { method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message ?? data.message ?? "Request failed");
    log(method, path, description, res.status, performance.now() - start);
    return data;
  } catch (err) {
    log(method, path, err.message, res?.status ?? "—", performance.now() - start);
    throw err;
  }
}

function display(snapshot) {
  const current = stages.indexOf(snapshot.status);
  if (snapshot.id !== order?.id || current < stages.indexOf(order.status)) return;
  if ((order.paid && !snapshot.paid) || (order.rider_id && !snapshot.rider_id)) return;
  order = snapshot;
  const label = byId("state");
  label.textContent = [
    order.paid ? "Paid" : "Awaiting payment",
    "Preparing",
    order.rider_id ? "Rider assigned" : "Finding a rider",
    "On the way",
    "Delivered"
  ][current];
  label.className = finished() ? "badge done" : "badge active";
  const seconds = order.eta_seconds;
  byId("eta").textContent = finished() ? "Arrived" : order.eta_stale ? "Stale" :
    Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds / 60)) + " min" : "—";
  timeline.forEach((row, i) => {
    row.className = i < current || finished() ? "done" : i === current ? "current" : "";
    if (i === current) row.querySelector("time").textContent ||= clock();
  });
  if (finished()) moveRider(order.delivery_location, order.status);
  else if (order.rider_location) moveRider(order.rider_location, order.status);
  ask.disabled = false;
}

async function refresh() {
  display(await request(orderPath(), "Order snapshot", "customer", undefined, "GET"));
}

// A fetch stream supports an Authorization header without putting a token in the URL.
// The API sends a fresh snapshot on connect, so an interrupted stream can rejoin.
async function subscribe() {
  stream?.abort();
  stream = new AbortController();
  const {signal: stopped} = stream;
  const path = orderPath() + "/track";
  while (!stopped.aborted && !finished()) {
    signal("stream", "Connecting");
    try {
      const res = await fetch(path, {
        headers: {Authorization: "Bearer " + actors.customer.token, Accept: "text/event-stream"},
        signal: stopped
      });
      if (!res.ok) throw new Error("Stream unavailable");
      signal("stream", "SSE connected", true);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (!stopped.aborted) {
        const {value, done} = await reader.read();
        if (done) break;
        const lines = (buffer + value).split("\n");
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const update = JSON.parse(line.slice(5));
          if (stopped.aborted || update.id !== order?.id) continue;
          display(update);
          log("SSE", path, update.status + (update.eta_seconds && !update.eta_stale ? " · " + update.eta_minutes + " min" : ""));
          if (finished()) {
            signal("stream", "Stream complete");
            await reader.cancel();
            return;
          }
        }
      }
    } catch {
      if (stopped.aborted) return;
    }
    if (!stopped.aborted) {
      signal("stream", "Reconnecting");
      await sleep(2000);
    }
  }
}

async function create() {
  if (!actors) {
    const result = await request("/api/demo/actors", "Demo actors created");
    actors = {customer: result.customers[0], restaurant: result.restaurants[0], rider: result.riders[0]};
    setOrigin(result.near);
    key = crypto.getRandomValues(new Uint32Array(4)).join("-");
  }
  order = await request("/api/orders", "Order placed", "customer", {
    restaurant_id: actors.restaurant.id, delivery_location: routeLocation(1, true),
    total: 349, items: [{name: "Margherita pizza", quantity: 1, price: 349}]
  });
  display(order);
  void subscribe();
}

async function status(value, role) {
  if (order.status !== value) {
    display(await request(orderPath() + "/status", value, role, {status: value}));
  }
}

async function ping(fraction, headingHome = false) {
  await request(riderPath() + "/location", "Location received", "rider", routeLocation(fraction, headingHome));
  if (order.rider_id && !byId("stream").classList.contains("on")) await refresh();
}

async function dispatch() {
  await ping(0);
  if (order.status === "ACCEPTED") await status("READY", "restaurant");
  for (let attempt = 0; attempt < 16; attempt++) {
    const {offers} = await request(riderPath() + "/offers", "Check rider offers", "rider", undefined, "GET");
    const offer = offers.find(o => o.order_id === order.id);
    if (offer) {
      display(await request(riderPath() + "/offers/" + offer.offer_id + "/accept", "Offer accepted", "rider"));
      return;
    }
    if (order.rider_id) return;
    await sleep(350);
  }
  throw new Error("Still waiting for a rider offer. Retry this step to check again.");
}

// Every action goes through a public HTTP route, including the worker's offer.
const actions = [
  create,
  async () => {
    if (!order.paid) display(await request("/api/demo/pay", "Mock payment confirmed", "customer", {order_id: order.id}));
  },
  () => status("ACCEPTED", "restaurant"),
  dispatch,
  () => ping(.45),
  () => ping(1),
  () => status("PICKED_UP", "rider"),
  ...[.16, .32, .48, .64, .8, 1].map(progress => () => ping(progress, true)),
  () => status("DELIVERED", "rider")
];

function controls() {
  run.disabled = !enabled || (busy && !playing);
  run.querySelector("use").setAttribute("href", playing ? "#pause" : "#play");
  run.querySelector("span").textContent = playing ? "Pause" : finished() ? "Run again" : step ? "Resume" : "Run demo";
  next.disabled = !enabled || playing || busy || finished();
  reset.disabled = busy || !actors;
}

async function advance() {
  busy = true;
  controls();
  const retry = !byId("issue").hidden;
  byId("issue").hidden = true;
  try {
    if (retry && order) await refresh();
    await actions[step]();
    step++;
    if (step === actions.length) {
      playing = false;
      stream?.abort();
      signal("stream", "Stream complete");
    }
  } catch (err) {
    playing = false;
    byId("issue").textContent = err.message;
    byId("issue").hidden = false;
  } finally {
    busy = false;
    controls();
  }
  if (playing) timer = setTimeout(advance, step < 5 ? 1700 : 1100);
}

function clearDemo() {
  stream?.abort();
  playing = false;
  clearTimeout(timer);
  order = actors = null;
  step = 0;
  byId("issue").hidden = true;
  ask.disabled = true;
  byId("answer").hidden = true;
  byId("question").value = "";
  byId("state").className = "badge";
  byId("state").textContent = "Preview";
  byId("eta").textContent = "—";
  for (const row of timeline) {
    row.className = "";
    row.querySelector("time").textContent = "";
  }
  moveRider(null);
  signal("stream", "Stream idle");
  controls();
}

run.onclick = () => {
  if (finished()) clearDemo();
  playing = !playing;
  if (playing) void advance();
  else { clearTimeout(timer); controls(); }
};
next.onclick = advance;
reset.onclick = clearDemo;

const support = byId("support");
const input = byId("question");
const answer = byId("answer");
const form = byId("questionForm");
ask.onclick = () => {
  answer.hidden = true;
  input.value = "";
  support.showModal();
};
byId("closeSupport").onclick = () => support.close();
for (const button of document.querySelectorAll("#suggestions button")) {
  button.onclick = () => {
    input.value = button.textContent;
    form.requestSubmit();
  };
}
form.onsubmit = async event => {
  event.preventDefault();
  const question = input.value.trim();
  if (!question) return;
  const id = order.id;
  const buttons = [...support.querySelectorAll("button:not(#closeSupport)")];
  buttons.forEach(b => b.disabled = true);
  answer.hidden = false;
  answer.textContent = "Checking this order…";
  try {
    const response = await request("/api/support/ask", "Support answer", "customer", {order_id:id, question});
    if (order?.id === id) {
      answer.textContent = response.answer;
      const trace = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Tool calls and delay classification";
      trace.append(summary);
      const evidence = document.createElement("code");
      evidence.textContent = response.tool_calls.map(tool => tool.name).join(" → ")
        + "\n" + response.delay_reason;
      trace.append(evidence);
      answer.append(trace);
    }
  } catch (err) {
    if (order?.id === id) answer.textContent = err.message;
  } finally {
    buttons.forEach(b => b.disabled = false);
  }
};

try {
  const info = await request("/health", "API health check", undefined, undefined, "GET");
  signal("health", "API online", true);
  enabled = info.demo_enabled;
  if (!enabled) {
    byId("issue").textContent = "The interactive demo is disabled on this server. Explore the API docs to view available endpoints.";
    byId("issue").hidden = false;
  }
} catch {
  signal("health", "API offline");
  byId("issue").textContent = "The API did not respond. Reload this page to try again.";
  byId("issue").hidden = false;
}
controls();
