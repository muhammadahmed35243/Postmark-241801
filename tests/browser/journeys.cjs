// Complete browser journeys against PostgreSQL and two API replicas.
//   npm run build && npm run test:browser
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs");
const h = require("../support/harness.cjs");
const { launch, sleep } = require("../support/browser.cjs");
const { migrate } = require("../../scripts/migrate.cjs");

let pg, east, west, proxy, browser;
const save = (name, data) =>
  fs.writeFileSync("evidence/browser/" + name, JSON.stringify(data, null, 2));
test.before(
  async () => {
    fs.mkdirSync("evidence/browser", { recursive: true });
    pg = await h.startPostgres();
    const url = await pg.create("postmark");
    await migrate(url);
    const env = { DATABASE_URL: url, PRESS: "inline" };
    east = await h.startApi(env);
    west = await h.startApi(env);
    proxy = await h.startProxy([east, west]);
    browser = await launch();
  },
  { timeout: 90000 },
);
test.after(
  async () => {
    const step = async (name, work) => {
      let timer;
      await Promise.race([
        work,
        new Promise((r) => {
          timer = setTimeout(
            () => r(console.log("cleanup stuck:", name)),
            8000,
          );
        }),
      ]);
      clearTimeout(timer);
    };
    await step("browser", browser?.stop());
    h.stopAll();
    await step("proxy", proxy?.stop());
    await step("database", pg?.stop());
    // anything still open at this point is only test plumbing
    setTimeout(() => process.exit(process.exitCode ?? 0), 3000).unref();
  },
  { timeout: 40000 },
);
const at = (id, page = "register", query = "") =>
  `${proxy.base}/#/h/${id}/${page}${query}`;

test("journey 1: three desks record and publish a hearing", async () => {
  const clerk = await browser.page(at("quay-live"), 390);
  await clerk.login("clerk");
  await clerk.click("Open hearing");
  await clerk.see("decision v1");
  await clerk.shot("clerk-390-v1-opened");
  await clerk.click("Deliver BELL");
  await clerk.see("decision v2");
  await clerk.shot("clerk-390-v2-bell");
  await clerk.click("Deliver VOID");
  await clerk.see("decision v3");
  await clerk.shot("clerk-390-v3-void");
  const inspector = await browser.page(at("quay-live"));
  await inspector.login("inspector");
  await inspector.click("Seal transcript");
  await inspector.see("Sealed");
  const judge = await browser.page(at("quay-live"));
  await judge.login("judge");
  await judge.click("Publish finding");
  await judge.see("decision v5");
  await judge.see("Published");
  await judge.see("Every fixed register: Unique grounded");
  await judge.shot("judge-1366-v5-published");
  await judge.click("BELL: why?");
  await judge.see("R1: BELL <- TRUE");
  // a pinned view stays put and reports newer decisions
  await judge.goto(at("quay-live", "register", "?v=2&letter=VOID"));
  await judge.see("3 newer decision(s)");
  await judge.see("R7: VOID <- !COPY & !INK");
  await judge.shot("judge-1366-pinned-v2");
});

test("journey 2: split docket, shared address, keyboard graph", async () => {
  const judge = await browser.page(
    at("quay-live", "compare", "?path=VOID&i=1"),
  );
  await judge.login("judge");
  await judge.see("first different instruction");
  await judge.see("Earliest common register after the fork: 10000010");
  await judge.see("instead of BELL");
  await judge.shot("judge-1366-comparison");
  const narrow = await browser.page(
    at("quay-live", "compare", "?path=VOID&i=1"),
    390,
  );
  await narrow.login("inspector");
  await narrow.see("first different instruction");
  await narrow.click("Private");
  await narrow.see("▶ 1");
  await narrow.shot("inspector-390-comparison-private");
  await judge.goto(at("quay-live"));
  await judge.until(
    "!!document.querySelector('g[role=button]')",
    "graph nodes",
  );
  await judge.evaluate("document.querySelector('g[role=button]').focus()");
  for (const key of ["ArrowDown", "Enter"])
    await judge.cdp("Input.dispatchKeyEvent", { type: "keyDown", key });
  await judge.until("location.hash.includes('word=')", "keyboard selection");
  assert.equal(
    await judge.evaluate(
      "[...document.querySelectorAll('button')].some(b=>b.innerText.startsWith('Deliver '))",
    ),
    false,
    "an address grants no clerk authority",
  );
});

test("journey 3: a partition converges in both reconnection orders", async () => {
  const token = (await h.login(east.base, "clerk")).token;
  const inspectorToken = (await h.login(east.base, "inspector")).token;
  const results = [];
  for (const order of ["first-then-second", "second-then-first"]) {
    const id = "partition-" + order[0];
    await h.call(east.base, "api/hearing/" + id, token, {
      key: "o",
      version: 0,
      action: "open",
    });
    const shared = {
      tag: "shared-" + order[0],
      op: "add",
      version: 1,
      text: "Disputed",
      seen: [],
    };
    await h.call(east.base, `api/hearing/${id}/notes`, inspectorToken, shared);
    const first = await browser.page(at(id, "margins"));
    await first.login("inspector");
    await first.see("Remove Disputed");
    const second = await browser.page(at(id, "margins"));
    await second.login("judge");
    await second.see("Remove Disputed");
    await first.offline(true);
    await second.offline(true);
    await first.click("Remove Disputed");
    await first.see("remove “Disputed”");
    await second.fill("section input", "Disputed");
    await second.click("Add label");
    await second.see("add “Disputed”");
    await second.shot(`partition-${order}-offline`);
    const pages =
      order === "first-then-second" ? [first, second] : [second, first];
    for (const page of pages) {
      await page.offline(false);
      await page.until(
        "!document.querySelector('[role=status].stale') && navigator.onLine",
      );
      await sleep(1500);
    }
    await sleep(5500); // both refresh from the server
    const server = (
      await h.call(east.base, `api/hearing/${id}/notes`, inspectorToken)
    ).body;
    assert.equal(server.visible.length, 1);
    assert.notDeepEqual(server.visible[0].tags, [shared.tag]);
    assert.deepEqual(server.visible[0].contributors, ["judge"]);
    await first.see("by judge");
    await first.shot(`partition-${order}-merged`);
    results.push({ order, visible: server.visible, rows: server.rows });
  }
  save("partition.json", results);
});

test("journey 4: a queue is never sent by another user", async () => {
  const id = "handover";
  const token = (await h.login(east.base, "clerk")).token;
  await h.call(east.base, "api/hearing/" + id, token, {
    key: "o",
    version: 0,
    action: "open",
  });
  const page = await browser.page(at(id, "margins"));
  await page.login("inspector");
  await page.see("Margin notes on version 1");
  await page.offline(true);
  await page.fill("section input", "Held by inspector");
  await page.click("Add label");
  await page.see("unsent");
  await page.reload(); // browser restart while disconnected: session gone
  await sleep(1500);
  await page.offline(false);
  const rows = async () =>
    (await h.call(east.base, `api/hearing/${id}/notes`, token)).body.rows;
  await page.see("Enter office");
  assert.deepEqual(await rows(), [], "nothing leaves without a session");
  await page.login("judge");
  await page.see("are held");
  await sleep(2000);
  assert.deepEqual(await rows(), [], "judge must not send the queue");
  await page.shot("handover-held");
  await page.click("Sign out");
  await page.login("inspector");
  await page.see("Queue sent.");
  const sent = await rows();
  assert.deepEqual(
    sent.map((r) => [r.actor, r.payload.text]),
    [["inspector", "Held by inspector"]],
  );
  save("handover.json", { heldFromJudge: true, sentAfterOwnerSignedIn: sent });
});

test("journey 5: editor matches the server; prediction precedes result", async () => {
  const page = await browser.page(at("quay-live", "editor"));
  await page.login("judge");
  await page.click("Compare with server");
  await page.see("compared on 256 registers: 0 differ");
  await page.click("Submit revision");
  await page.see("Accepted revision");
  await page.fill("textarea", '{"title":"broken"');
  await page.see("Rejected:");
  await page.shot("editor-rejected");
  await page.click("Appeal");
  await page.see("Record a prediction");
  const changed = await page.evaluate(
    "document.querySelectorAll('textarea')[1].value.replace('\"cost\": 3', '\"cost\": 9')",
  );
  await page.fill("div.columns label:nth-child(2) textarea", changed);
  await page.fill("section > label:last-of-type input", "A gets dearer");
  await page.fill("section select", "winner");
  await page.click("Freeze prediction");
  await page.click("Run the changed case");
  await page.see("Prediction did not hold");
  await page.shot("appeal-result");
});

test("journey 6: one replica lost, then the server: the copy stays readable", async () => {
  const viewer = await browser.page(at("quay-live", "journal"));
  await viewer.login("judge");
  await viewer.see("v5");
  const clerk = (await h.login(east.base, "clerk")).token;
  const second = "missing-interval";
  const post = (base, body) =>
    h.call(base, "api/hearing/" + second, clerk, body);
  await post(east.base, { key: "o", version: 0, action: "open" });
  await viewer.goto(at(second, "journal"));
  await viewer.see("v1");
  await viewer.offline(true); // disconnect right after decision 1
  await post(east.base, {
    key: "a",
    version: 1,
    action: "deliver",
    letter: "BELL",
  });
  await post(east.base, {
    key: "b",
    version: 2,
    action: "deliver",
    letter: "VOID",
  });
  proxy.state.active = 1;
  await viewer.offline(false);
  await viewer.see("v3");
  await viewer.see("subscribed after v3");
  await viewer.shot("missing-interval-reconnected");
  const server = (
    await h.call(west.base, `api/hearing/${second}/events`, clerk)
  ).body;
  const seen = await viewer.evaluate(
    "[...document.querySelectorAll('section:first-of-type div')].map(d=>d.innerText)",
  );
  assert.equal(seen.length, server.length);
  const log = await viewer.evaluate(
    "[...document.querySelectorAll('section:last-of-type div')].map(d=>d.innerText)",
  );
  save("missing-interval.json", {
    browserLog: log,
    viewerTimeline: seen,
    serverTimeline: server.map((e) => ({
      version: e.version,
      key: e.key,
      command: e.command,
    })),
  });
  // the service worker must serve the shell with no server at all
  await sleep(1000);
  await proxy.stop();
  await viewer.reload();
  await viewer.see("v3");
  await viewer.see("stale");
  await viewer.shot("offline-reload-server-down");
  proxy = null;
});

test("journey 7: mirror hearing in its own database closes a cycle", async () => {
  const url = await pg.create("mirror");
  await migrate(url);
  const api = await h.startApi({
    DATABASE_URL: url,
    PRESS: "inline",
    CHARTER_FILE: "data/mirror.json",
  });
  const page = (desk, width) =>
    browser
      .page(api.base + "/#/h/dusk/register", width)
      .then(async (p) => (await p.login(desk), p));
  const clerk = await page("clerk", 390);
  const evening = require("../../data/evening.json");
  await clerk.fill("select[aria-label=Opening]", String(evening[0].start));
  await clerk.click("Open hearing");
  await clerk.see("decision v1");
  await clerk.shot("mirror-390-v1");
  let version = 1;
  for (const step of evening) {
    if (step.action !== "deliver") continue;
    await clerk.click("Deliver " + step.letter);
    await clerk.see("decision v" + ++version);
    await clerk.shot("mirror-390-v" + version);
  }
  const inspector = await page("inspector", 1366);
  await inspector.click("Seal transcript");
  await inspector.see("closed a cycle from delivery 0 to 4");
  const judge = await page("judge", 1366);
  await judge.click("Publish finding");
  await judge.see("decision v7");
  await judge.see("No register is grounded");
  await judge.shot("mirror-1366-v7-published");
  await api.stop();
});

test("journey 8: both executions of the stubborn clerk in one graph", async () => {
  const url = await pg.create("stubborn");
  await migrate(url);
  const api = await h.startApi({
    DATABASE_URL: url,
    PRESS: "inline",
    CHARTER_FILE: "examples/never-finishes.json",
  });
  const page = await browser.page(api.base + "/#/h/a2/laboratory");
  await page.login("judge");
  await page.see("Shortest cycle");
  await page.until("document.querySelectorAll('g[role=button]').length === 6");
  await page.shot("a2-both-executions");
  await api.stop();
});

test("journey 9: edge to source, permit job and step player", async () => {
  const url = await pg.create("tools");
  await migrate(url);
  const api = await h.startApi({ DATABASE_URL: url, PRESS: "inline" });
  const token = (await h.login(api.base, "clerk")).token;
  const post = (body) => h.call(api.base, "api/hearing/tools", token, body);
  await post({ key: "o", version: 0, action: "open" });
  await post({ key: "a", version: 1, action: "deliver", letter: "BELL" });
  const page = await browser.page(api.base + "/#/h/tools/editor");
  await page.login("judge");
  await page.click("WRIT → (+) COPY");
  const picked = await page.evaluate(
    "(() => { const t = document.querySelector('textarea'); return t.value.slice(t.selectionStart, t.selectionEnd); })()",
  );
  assert.equal(picked, "WRIT");
  await page.click("Laboratory");
  await page.click("Search permits");
  await page.see("proved optimum");
  await page.see("A + D, cost 5");
  await page.shot("laboratory-permit-job");
  await page.click("Register");
  await page.see("Delivery 0 of 1");
  await page.click("Step");
  await page.see("Delivery 0 of 1");
  await page.evaluate(
    "[...document.querySelectorAll('button')].find(b => b.innerText === 'Step').click()",
  );
  await page.see("Delivery 1 of 1");
  await api.stop();
});

test("no uncaught errors in any page", () =>
  assert.deepEqual(browser.errors, []));
