const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
process.env.TZ = "Europe/Zurich";

const source = fs.readFileSync(path.join(__dirname, "../widgets/Blog Publishing Tracker.js"), "utf8");
const time = Date.parse("2026-12-21T09:00:00Z");
const activityCache = "zzamboni-blog-activity.json";
const scheduleCache = "zzamboni-schedule.json";
const site = "https://zzamboni.org";
const preview = "https://draft-zzamboni.netlify.app";
const scriptURL = "scriptable:///run?scriptName=Blog%20Publishing%20Tracker";
const tokenKey = "blog-draft-build-token:zzamboni/zzamboni.org";
const fakeToken = "github_pat_test_fixture_not_a_real_token";
const dispatchURL = "https://api.github.com/repos/zzamboni/zzamboni.org/actions/workflows/build-draft-site.yml/dispatches";
const articles = [
  { title: "Latest article", link: site + "/post/latest/", pubDate: "2026-12-20T09:00:00Z" },
  { title: "Earlier article", link: site + "/post/earlier/", pubDate: "2026-11-20T09:00:00Z" }
];
const schedule = {
  generated: "2026-12-21T08:00:00Z",
  posts: [
    { title: "Later draft", permalink: "/post/later/", publishDate: "2026-12-25T09:00:00Z" },
    { title: "Past draft", permalink: "/post/past/", publishDate: "2026-12-20T09:00:00Z" },
    { title: "Next draft", permalink: "/post/next/", publishDate: "2026-12-21T10:00:00Z" }
  ]
};

// Minimal Scriptable stand-ins: record the widget tree, feed requests and
// cache operations, rather than attempting to emulate native iOS layout.
class Node {
  constructor(kind, value) { this.kind = kind; this.value = value; this.children = []; }
  add(kind, value) {
    const node = new Node(kind, value);
    this.children.push(node);
    return node;
  }
  addStack() { return this.add("stack"); }
  addText(text) { return this.add("text", text); }
  addImage(image) { return this.add("image", image); }
  addSpacer(size) { return this.add("spacer", size); }
  setPadding(...padding) { this.padding = padding; }
  layoutVertically() { this.vertical = true; }
  centerAlignContent() { this.alignment = "center"; }
  topAlignContent() { this.alignment = "top"; }
  centerAlignImage() { this.alignment = "center"; }
  async presentSmall() { this.presented = "small"; }
  async presentMedium() { this.presented = "medium"; }
  async presentLarge() { this.presented = "large"; }
  async presentExtraLarge() { this.presented = "extraLarge"; }
  async presentExtraLargePortrait() { this.presented = "extraLargePortrait"; }
}
class FixedDate extends Date {
  constructor(...args) { super(...(args.length ? args : [time])); }
  static now() { return time; }
}
class XMLParser {
  constructor(json) { this.items = JSON.parse(json); }
  parse() {
    this.didStartElement("rss");
    this.didStartElement("channel");
    for (const item of this.items) {
      this.didStartElement("item");
      for (const [key, value] of Object.entries(item)) {
        this.didStartElement(key);
        this.foundCharacters(value);
        this.didEndElement(key);
      }
      this.didEndElement("item");
    }
    this.didEndElement("channel");
    this.didEndElement("rss");
  }
}

async function render(size, parameter, options = {}) {
  const requests = [];
  const posts = [];
  const alerts = [];
  const opened = [];
  const keychain = new Map(Object.entries(options.keychain || {}));
  const keychainCalls = [];
  const choices = [...(options.choices || [])];
  let clipboard = options.clipboard || "";
  const files = new Map(Object.entries(options.files || {}));
  let widget;
  let completed = false;
  const fm = {
    documentsDirectory: () => "",
    joinPath: (_, name) => name,
    fileExists: name => files.has(name),
    readString: name => { if (!files.has(name)) throw Error("No cache"); return files.get(name); },
    writeString: (name, value) => files.set(name, value)
  };
  class Request {
    constructor(url) {
      this.url = url;
      this.response = { statusCode: 200 };
      requests.push(url);
    }
    async loadString() {
      if (this.method === "POST") {
        posts.push({ url: this.url, body: this.body, headers: this.headers,
          redirect: this.onRedirect, alertsBeforeRequest: alerts.map(a => a.title) });
        if (options.dispatchFailure) throw Error("Sensitive request details should not be displayed");
        this.response.statusCode = options.dispatchStatus ?? 200;
        return "";
      }
      if (options.rssFailure) throw Error("RSS unavailable");
      return JSON.stringify(this.url.endsWith("/post/index.xml") ? (options.articles || articles) : []);
    }
    async loadJSON() {
      if (options.scheduleFailure) throw Error("Schedule unavailable");
      if (options.scheduleHTTP) this.response.statusCode = options.scheduleHTTP;
      return options.schedule || schedule;
    }
  }
  class Alert {
    constructor() { this.actions = []; }
    addAction(action) { this.actions.push(action); }
    addDestructiveAction(action) { this.actions.push(action); }
    addCancelAction(action) { this.cancel = action; }
    async presentAlert() {
      alerts.push({ title: this.title, message: this.message, actions: this.actions, cancel: this.cancel });
      return choices.length ? choices.shift() : -1;
    }
  }
  const font = weight => size => ({ weight, size });
  const globals = {
    FileManager: { local: () => fm }, Request, XMLParser, Date: FixedDate, Alert,
    URLScheme: { forRunningScript: () => scriptURL },
    Safari: { open: url => opened.push(url) },
    Pasteboard: { pasteString: () => clipboard, copyString: value => { clipboard = value; } },
    Keychain: {
      contains: key => { keychainCalls.push("contains"); return keychain.has(key); },
      get: key => { keychainCalls.push("get"); return keychain.get(key); },
      set: (key, value) => { keychainCalls.push("set"); keychain.set(key, value); },
      remove: key => { keychainCalls.push("remove"); keychain.delete(key); }
    },
    ListWidget: class extends Node { constructor() { super("widget"); } },
    LinearGradient: class {},
    Color: class { constructor(value, alpha) { this.value = value; this.alpha = alpha; } },
    Size: class { constructor(width, height) { this.width = width; this.height = height; } },
    Rect: class {},
    Path: class { addRoundedRect() {} },
    DrawContext: class {
      addPath() {} setFillColor() {} fillPath() {} setFont() {} setTextColor() {}
      setTextAlignedCenter() {} drawTextInRect() {} fillRect() {}
      getImage() { return this.size; }
    },
    Font: {
      systemFont: font("regular"), boldSystemFont: font("bold"),
      mediumSystemFont: font("medium"), semiboldSystemFont: font("semibold")
    },
    SFSymbol: { named: name => ({ image: name }) },
    Script: { setWidget: value => { widget = value; }, complete: () => { completed = true; } },
    config: { runsInWidget: !options.preview, runsInApp: options.runsInApp ?? !!options.preview, widgetFamily: size },
    args: { widgetParameter: parameter, queryParameters: options.queryParameters || {} },
    console: { log() {}, warn() {} }
  };
  const script = options.source || source;
  await new AsyncFunction(...Object.keys(globals), script)(...Object.values(globals));
  assert.ok(completed);
  return { widget, requests, files, posts, alerts, opened, keychain, keychainCalls, clipboard,
    text: widget ? flatten(widget).filter(n => n.kind === "text").map(n => n.value) : [] };
}

function flatten(node) { return [node, ...node.children.flatMap(flatten)]; }

test("empty/default parameters preserve all original layouts and avoid schedule requests", async () => {
  for (const [size, parameter] of Object.entries({
    small: "history", medium: "history,heatmap", large: "history,heatmap,recent"
  })) {
    const blank = await render(size, "");
    const explicit = await render(size, parameter);
    assert.equal(JSON.stringify(explicit.widget), JSON.stringify(blank.widget));
    assert.equal(blank.requests.length, 3);
    assert.ok(blank.text.includes("1 article"));
    assert.equal(blank.widget.refreshAfterDate.getTime(), time + 60 * 60000);
    if (size === "medium") {
      const row = blank.widget.children.find(n => n.alignment === "top");
      assert.deepEqual(row.children.filter(n => n.kind === "stack").map(n => n.size.width), [144, 1, 140]);
    }
  }
});

test("medium history/scheduled preserves order, dimensions, upcoming sorting and URLs", async () => {
  for (const parameter of [" history, SCHEDULED ", "scheduled,history"]) {
    const { widget, text, requests, files } = await render("medium", parameter);
    const row = widget.children.find(n => n.alignment === "top");
    const columns = row.children.filter(n => n.kind === "stack");
    assert.deepEqual(columns.map(n => n.size.width), [144, 1, 140]);
    const labels = columns.map(n => flatten(n).find(n => n.kind === "text")?.value);
    assert.deepEqual(labels, parameter.startsWith("scheduled") ? ["Scheduled · 2", undefined, "1 article"] : ["1 article", undefined, "Scheduled · 2"]);
    assert.ok(text.indexOf("Next draft") < text.indexOf("Later draft"));
    assert.ok(!text.includes("Past draft"));
    assert.equal(requests.length, 4);
    assert.equal(requests.filter(url => url.endsWith("/scheduled.json")).length, 1);
    assert.ok(files.has(activityCache) && files.has(scheduleCache));
    assert.ok(flatten(widget).some(n => n.url === preview + "/post/next/"));
    assert.ok(flatten(widget).some(n => n.url === scriptURL + "&action=draft-build"));
    assert.ok(text.includes("Build drafts"));
    assert.equal(widget.refreshAfterDate.getTime(), time + 15 * 60000);
  }
});

test("medium schedule footer is pinned at the bottom in either column or full width", async () => {
  for (const parameter of ["history,scheduled", "scheduled,history", "scheduled"]) {
    for (const options of [
      {}, { schedule: { generated: schedule.generated, posts: [] } }, { scheduleFailure: true }
    ]) {
      const { widget } = await render("medium", parameter, options);
      let panel = widget;
      if (parameter.includes(",")) {
        const row = widget.children.find(n => n.alignment === "top");
        const columns = row.children.filter(n => n.kind === "stack");
        panel = columns[parameter.startsWith("scheduled") ? 0 : 2];
        assert.equal(panel.size.height, columns[1].size.height);
        assert.equal(panel.size.height, 113);
      }
      assert.equal(panel.children.at(-4).kind, "spacer");
      assert.equal(panel.children.at(-4).value, null);
      assert.match(panel.children.at(-3).value, /^(Built · |Try again later)/);
      assert.equal(panel.children.at(-1).url, scriptURL + "&action=draft-build");
    }
  }
});

test("large layout places the third panel beneath the two columns", async () => {
  const { widget } = await render("large", "history,heatmap,scheduled");
  const row = widget.children.find(n => n.alignment === "top");
  const columns = row.children.filter(n => n.kind === "stack");
  assert.ok(flatten(columns[0]).some(n => n.value === "1 article"));
  assert.ok(flatten(columns[2]).some(n => n.value === "Last 12 weeks"));
  assert.ok(widget.children.slice(widget.children.indexOf(row) + 1)
    .some(n => n.value === "Scheduled · 2"));
});

test("tall widgets stack recent and scheduled lists at full width in parameter order", async () => {
  const manyArticles = Array.from({ length: 8 }, (_, i) => ({
    title: "Article " + i, link: site + "/post/article-" + i + "/",
    pubDate: new Date(time - (i + 1) * 86400000).toISOString()
  }));
  const manySchedule = {
    generated: schedule.generated,
    posts: Array.from({ length: 8 }, (_, i) => ({
      title: "Draft " + i, permalink: "/post/draft-" + i + "/",
      publishDate: new Date(time + (i + 1) * 86400000).toISOString()
    }))
  };

  for (const [size, recentCount, scheduledCount] of [
    ["large", 3, 4], ["extraLargePortrait", 6, 6]
  ]) {
    for (const parameter of ["recent,scheduled", "scheduled,recent"]) {
      const { widget, text, requests } = await render(size, parameter, {
        articles: manyArticles, schedule: manySchedule
      });
      assert.equal(widget.children.filter(n => n.alignment === "top").length, 0);
      const headings = widget.children.filter(n =>
        n.value === "RECENT ARTICLES" || n.value === "Scheduled · 8"
      ).map(n => n.value);
      assert.deepEqual(headings, parameter.startsWith("recent")
        ? ["RECENT ARTICLES", "Scheduled · 8"] : ["Scheduled · 8", "RECENT ARTICLES"]);
      assert.equal(text.filter(t => /^Article \d+$/.test(t)).length, recentCount);
      assert.equal(text.filter(t => /^Draft \d+$/.test(t)).length, scheduledCount);
      assert.ok(widget.children.some(n => n.url === site + "/post/article-0"));
      assert.ok(widget.children.some(n => n.url === preview + "/post/draft-0/"));
      assert.ok(widget.children.some(n => n.url === scriptURL + "&action=draft-build"));
      assert.equal(requests.length, 4);
    }
  }

  for (const size of ["medium", "extraLarge"]) {
    const { widget } = await render(size, "recent,scheduled");
    assert.equal(widget.children.filter(n => n.alignment === "top").length, 1);
  }
});

test("large and landscape extra-large place four panels in a two-by-two grid", async () => {
  for (const [size, widths] of [
    ["large", [144, 1, 140]], ["extraLarge", [246, 1, 242]]
  ]) {
    const { widget, requests } = await render(size, "history,heatmap,scheduled,recent");
    const rows = widget.children.filter(n => n.alignment === "top");
    assert.equal(rows.length, 2);
    const columns = rows.map(row => row.children.filter(n => n.kind === "stack"));
    for (const row of columns) {
      assert.deepEqual(row.map(n => n.size.width), widths);
    }
    const labels = ["1 article", "Last 12 weeks", "Scheduled · 2", "RECENT ARTICLES"];
    for (const [i, column] of columns.flatMap(row => [row[0], row[2]]).entries()) {
      assert.ok(flatten(column).some(n => n.value === labels[i]));
    }
    assert.equal(requests.length, 4);
  }
});

test("portrait extra-large uses phone-width columns followed by two full-width panels", async () => {
  const { widget, text } = await render("extraLargePortrait", "history,heatmap,scheduled,recent");
  const rows = widget.children.filter(n => n.alignment === "top");
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].children.filter(n => n.kind === "stack").map(n => n.size.width), [150, 1, 146]);
  const lower = widget.children.slice(widget.children.indexOf(rows[0]) + 1);
  const scheduledIndex = lower.findIndex(n => n.value === "Scheduled · 2");
  const recentIndex = lower.findIndex(n => n.value === "RECENT ARTICLES");
  assert.ok(scheduledIndex >= 0 && recentIndex > scheduledIndex);
  assert.ok(text.includes("Next draft") && text.includes("Latest article"));
});

test("portrait extra-large shows more rows without changing the original large recent list", async () => {
  const manyArticles = Array.from({ length: 8 }, (_, i) => ({
    title: "Article " + i, link: site + "/post/article-" + i + "/",
    pubDate: new Date(time - (i + 1) * 86400000).toISOString()
  }));
  const manySchedule = {
    generated: schedule.generated,
    posts: Array.from({ length: 8 }, (_, i) => ({
      title: "Draft " + i, permalink: "/post/draft-" + i + "/",
      publishDate: new Date(time + (i + 1) * 86400000).toISOString()
    }))
  };
  const oldLarge = await render("large", "", { articles: manyArticles });
  assert.equal(oldLarge.text.filter(t => /^Article \d+$/.test(t)).length, 3);
  const expanded = await render("extraLargePortrait", "", { articles: manyArticles, schedule: manySchedule });
  assert.equal(expanded.text.filter(t => /^Article \d+$/.test(t)).length, 4);
  assert.equal(expanded.text.filter(t => /^Draft \d+$/.test(t)).length, 4);
  assert.ok(expanded.text.includes("Scheduled · 8"));
});

test("both extra-large sizes default to all four panels and support their in-app previews", async () => {
  for (const size of ["extraLarge", "extraLargePortrait"]) {
    const blank = await render(size, "");
    const explicit = await render(size, "history,heatmap,scheduled,recent");
    assert.equal(JSON.stringify(blank.widget), JSON.stringify(explicit.widget));
    assert.equal(blank.requests.length, 4);
    const inApp = await render("small", "", {
      preview: true,
      source: source.replace('previewSize: "small"', 'previewSize: "' + size + '"')
    });
    assert.equal(inApp.widget.presented, size);
    assert.ok(inApp.text.includes("Scheduled · 2"));
  }
});

test("compact schedule shows both home and local times when travelling", async () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Mexico_City";
    const { text } = await render("medium", "history,scheduled");
    assert.ok(text.some(t => t.includes("ZRH")));
    assert.ok(text.some(t => t.includes("local")));
  } finally {
    process.env.TZ = previous;
  }
});

test("small scheduled widget keeps top alignment and separate article/build URLs", async () => {
  for (const options of [
    {},
    { schedule: { generated: schedule.generated, posts: [] } },
    { scheduleFailure: true },
    { scheduleFailure: true, files: { [scheduleCache]: JSON.stringify(schedule) } }
  ]) {
    const { widget, requests, keychainCalls, text } = await render("small", "scheduled", options);
    assert.deepEqual(requests, [site + "/scheduled.json"]);
    assert.equal(widget.url, scriptURL + "&action=draft-build");
    assert.equal(widget.children[0].kind, "stack");
    const flexible = widget.children.filter(n => n.kind === "spacer" && n.value == null);
    assert.equal(flexible.length, 1);
    assert.equal(widget.children.at(-4), flexible[0]);
    assert.equal(flexible[0].value, null);
    assert.match(widget.children.at(-3).value, /^(Built · |Offline · |Try again later)/);
    assert.ok(flatten(widget.children.at(-1)).some(n => n.value === "Build drafts"));
    assert.equal(widget.children.at(-1).url, scriptURL + "&action=draft-build");
    if (!options.schedule && !options.scheduleFailure) {
      assert.ok(flatten(widget).some(n => n.url === preview + "/post/next/"));
    }
    assert.deepEqual(keychainCalls, []);
    assert.ok(text.some(t => t.startsWith("Scheduled")));
  }
});

test("small schedule fills its queue space with up to three posts or two with local times", async () => {
  const previous = process.env.TZ;
  const fourPosts = {
    generated: schedule.generated,
    posts: Array.from({ length: 4 }, (_, i) => ({
      title: "Scheduled draft " + i, permalink: "/post/draft-" + i + "/",
      publishDate: new Date(time + (i + 1) * 86400000).toISOString()
    })).reverse()
  };
  try {
    for (const [zone, expectedCount] of [["Europe/Zurich", 3], ["America/Mexico_City", 2]]) {
      process.env.TZ = zone;
      const { widget, text, posts, keychainCalls } = await render("small", "scheduled", { schedule: fourPosts });
      assert.ok(text.includes("Scheduled · 4"));
      assert.deepEqual(text.filter(t => t.startsWith("Scheduled draft ")),
        Array.from({ length: expectedCount }, (_, i) => "Scheduled draft " + i));
      assert.equal(text.filter(t => t.endsWith(" local")).length,
        zone === "Europe/Zurich" ? 0 : expectedCount);
      assert.equal(widget.children.at(-4).value, null);
      assert.match(widget.children.at(-3).value, /^Built · /);
      assert.equal(widget.children.at(-1).url, scriptURL + "&action=draft-build");
      for (let i = 0; i < expectedCount; i++) {
        assert.ok(flatten(widget).some(n => n.url === preview + "/post/draft-" + i + "/"));
      }
      assert.deepEqual(posts, []);
      assert.deepEqual(keychainCalls, []);
    }
  } finally {
    process.env.TZ = previous;
  }
});

test("disabling draft builds restores the old scheduled widget and tap behavior", async () => {
  const { widget, text } = await render("small", "scheduled", {
    source: source.replace('enabled: true,', 'enabled: false,')
  });
  assert.equal(widget.url, preview + "/post/next/");
  assert.ok(!text.includes("Build drafts"));
  assert.equal(widget.children.at(-2).value, null);
  assert.match(widget.children.at(-1).value, /^Built · /);
});

test("independent failures and reuse of the standalone schedule cache", async () => {
  const fallback = await render("medium", "history,scheduled", {
    scheduleFailure: true, files: { [scheduleCache]: JSON.stringify(schedule) }
  });
  assert.ok(fallback.text.includes("Next draft"));
  assert.ok(fallback.text.some(t => t.startsWith("Offline · ")));
  assert.ok(fallback.text.includes("1 article"));

  const scheduleDown = await render("medium", "history,scheduled", { scheduleFailure: true });
  assert.ok(scheduleDown.text.includes("Schedule unavailable"));
  assert.ok(scheduleDown.text.includes("1 article"));

  const rssDown = await render("medium", "history,scheduled", { rssFailure: true });
  assert.ok(rssDown.text.includes("Publishing data unavailable"));
  assert.ok(rssDown.text.includes("Next draft"));

  const rssCached = await render("medium", "history,scheduled", {
    rssFailure: true, files: { [activityCache]: fallback.files.get(activityCache) }
  });
  assert.ok(rssCached.text.includes("Cached"));
  assert.ok(rssCached.text.includes("1 article"));
  assert.ok(rssCached.text.includes("Next draft"));

  const malformed = await render("medium", "history,scheduled", {
    schedule: { generated: schedule.generated, posts: [null] }
  });
  assert.ok(malformed.text.includes("Schedule unavailable"));
  assert.ok(!malformed.files.has(scheduleCache));

  const httpError = await render("medium", "history,scheduled", { scheduleHTTP: 503 });
  assert.ok(httpError.text.includes("Schedule unavailable"));

  const empty = await render("small", "scheduled", {
    schedule: { generated: schedule.generated, posts: [] }
  });
  assert.ok(empty.text.includes("No upcoming posts"));
  assert.ok(empty.text.includes("Scheduled · 0"));
  assert.ok(!empty.text.includes("Schedule unavailable"));
});

test("all supported panel permutations render and load only required sources", async () => {
  const names = ["history", "heatmap", "scheduled", "recent"];
  const labels = {
    history: "1 article", heatmap: "Last 12 weeks",
    scheduled: "Scheduled · 2", recent: "RECENT ARTICLES"
  };
  function sequences(max, previous = []) {
    if (!max) return [];
    return names.filter(name => !previous.includes(name)).flatMap(name => {
      const next = [...previous, name];
      return [next, ...sequences(max - 1, next)];
    });
  }
  for (const [size, max] of [["small", 1], ["medium", 2], ["large", 4], ["extraLarge", 4], ["extraLargePortrait", 4]]) {
    for (const panels of sequences(max)) {
      const { text, requests, posts, keychainCalls, alerts } = await render(size, panels.join(","));
      assert.deepEqual(posts, []);
      assert.deepEqual(keychainCalls, []);
      assert.deepEqual(alerts, []);
      assert.equal(text.includes("Build drafts"), panels.includes("scheduled"));
      for (const panel of panels) assert.ok(text.includes(labels[panel]), size + ": " + panels);
      assert.equal(requests.length,
        (panels.some(panel => panel !== "scheduled") ? 3 : 0) +
        (panels.includes("scheduled") ? 1 : 0));
    }
  }
});

test("invalid parameters fail before fetching", async () => {
  for (const [size, parameter] of [
    ["small", "history,scheduled"], ["medium", "bad"], ["medium", "history,history"],
    ["medium", "history,"], ["large", "history,heatmap,scheduled,recent,history"]
  ]) {
    const { requests, text } = await render(size, parameter);
    assert.equal(requests.length, 0);
    assert.ok(text.includes("Unavailable"));
  }
});

test("preview settings work in app", async () => {
  const { widget, text } = await render("small", "", {
    preview: true,
    source: source.replace('previewSize: "small"', 'previewSize: "medium"')
      .replace('previewParameter: ""', 'previewParameter: "history,scheduled"')
  });
  assert.equal(widget.presented, "medium");
  assert.ok(text.includes("Next draft"));
});

function runAction(action, options = {}) {
  return render("small", "", {
    preview: true,
    queryParameters: { action, ref: "staging", workflow: "untrusted.yml", confirm: "true" },
    ...options
  });
}

test("build action sends exactly one fixed workflow dispatch only after confirmation", async () => {
  for (const status of [200, 204]) {
    const result = await runAction("draft-build", {
      keychain: { [tokenKey]: fakeToken }, choices: [0, 0], dispatchStatus: status
    });
    assert.equal(result.widget, undefined);
    assert.deepEqual(result.requests, [dispatchURL]);
    assert.equal(result.posts.length, 1);
    const post = result.posts[0];
    assert.equal(post.url, dispatchURL);
    assert.deepEqual(JSON.parse(post.body), { ref: "main" });
    assert.equal(post.headers.Authorization, "Bearer " + fakeToken);
    assert.equal(post.redirect(), null);
    assert.deepEqual(post.alertsBeforeRequest, ["Build drafts?"]);
    assert.equal(result.alerts.at(-1).title, "Build requested");
    assert.deepEqual(result.opened, ["https://github.com/zzamboni/zzamboni.org/actions/workflows/build-draft-site.yml"]);
    assert.ok(!JSON.stringify(result.alerts).includes(fakeToken));
    assert.equal(result.files.size, 0);
  }
});

test("cancelled confirmation, widget refresh, and non-foreground actions cannot dispatch", async () => {
  const cancelled = await runAction("draft-build", {
    keychain: { [tokenKey]: fakeToken }, choices: [-1]
  });
  assert.equal(cancelled.requests.length, 0);
  assert.deepEqual(cancelled.keychainCalls, ["contains"]);
  const background = await render("medium", "history,scheduled", {
    keychain: { [tokenKey]: fakeToken }, queryParameters: { action: "draft-build", confirm: "true" },
    runsInApp: true, choices: [0]
  });
  assert.equal(background.posts.length, 0);
  assert.deepEqual(background.keychainCalls, []);
  assert.deepEqual(background.alerts, []);
  const other = await runAction("draft-build", { runsInApp: false, choices: [0] });
  assert.equal(other.posts.length, 0);
  assert.deepEqual(other.keychainCalls, []);
  assert.deepEqual(other.alerts, []);
});

test("token import stores only a valid fine-grained token, clears clipboard and still requires confirmation", async () => {
  const imported = await runAction("draft-build", { clipboard: fakeToken, choices: [0, -1] });
  assert.equal(imported.keychain.get(tokenKey), fakeToken);
  assert.equal(imported.clipboard, "");
  assert.equal(imported.posts.length, 0);
  assert.deepEqual(imported.alerts.map(a => a.title), ["GitHub token", "Build drafts?"]);
  const invalid = await runAction("draft-build", { clipboard: "not-a-token", choices: [0, -1] });
  assert.equal(invalid.keychain.size, 0);
  assert.equal(invalid.posts.length, 0);
  assert.equal(invalid.alerts.at(-1).title, "Invalid token");
  const cancelled = await runAction("draft-build", { clipboard: fakeToken, choices: [-1] });
  assert.equal(cancelled.keychain.size, 0);
  assert.equal(cancelled.clipboard, fakeToken);
  assert.equal(cancelled.posts.length, 0);
});

test("direct confirmation and previous menu URL allow managing credentials without dispatching", async () => {
  const cancelled = await runAction("scheduled-menu", {
    keychain: { [tokenKey]: fakeToken }, choices: [-1]
  });
  assert.equal(cancelled.requests.length, 0);
  assert.deepEqual(cancelled.alerts.map(a => a.title), ["Build drafts?"]);
  assert.deepEqual(cancelled.alerts[0].actions, ["Build drafts", "Manage GitHub token"]);
  const replaced = await runAction("draft-build", {
    keychain: { [tokenKey]: fakeToken }, clipboard: "github_pat_replacement_fixture",
    choices: [1, 0, 0, -1]
  });
  assert.equal(replaced.keychain.get(tokenKey), "github_pat_replacement_fixture");
  assert.equal(replaced.requests.length, 0);
  assert.equal(replaced.clipboard, "");
  const removed = await runAction("draft-build", {
    keychain: { [tokenKey]: fakeToken }, choices: [1, 1, -1]
  });
  assert.equal(removed.keychain.size, 0);
  assert.equal(removed.posts.length, 0);
  const built = await runAction("scheduled-menu", {
    keychain: { [tokenKey]: fakeToken }, choices: [0, -1]
  });
  assert.equal(built.posts.length, 1);
  assert.deepEqual(built.posts[0].alertsBeforeRequest, ["Build drafts?"]);
});

test("authorization errors and ambiguous network failures never retry or leak credentials", async () => {
  for (const [options, title] of [
    [{ dispatchStatus: 403 }, "Build request failed"],
    [{ dispatchStatus: 503 }, "Request not confirmed"],
    [{ dispatchFailure: true }, "Request not confirmed"],
    [{ dispatchStatus: 307 }, "Request not confirmed"]
  ]) {
    const result = await runAction("draft-build", {
      ...options, keychain: { [tokenKey]: fakeToken }, choices: [0, -1]
    });
    assert.deepEqual(result.requests, [dispatchURL]);
    assert.equal(result.posts.length, 1);
    assert.equal(result.alerts.at(-1).title, title);
    assert.ok(!JSON.stringify(result.alerts).includes(fakeToken));
    assert.ok(!JSON.stringify(result.alerts).includes("Sensitive request details"));
  }
});

test("disabled draft actions never access credentials or dispatch", async () => {
  const result = await runAction("draft-build", {
    source: source.replace('enabled: true,', 'enabled: false,'),
    keychain: { [tokenKey]: fakeToken }, choices: [0]
  });
  assert.deepEqual(result.requests, []);
  assert.deepEqual(result.keychainCalls, []);
  assert.equal(result.alerts.at(-1).title, "Draft builds disabled");
});

module.exports = { render };
