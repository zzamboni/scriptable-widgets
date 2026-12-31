const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../scripts/Archive to Obsidian.js"), "utf8");
const short = "https://www.reddit.com/r/example/s/abc";
const post = "https://www.reddit.com/r/example/comments/abc/a_useful_post/";
const web = "https://example.com/article";

function helpers(response = {}) {
  const requests = [];
  const context = {
    FileManager: { local: () => ({}) },
    Request: class {
      constructor(url) { requests.push(url); }
      async loadString() {
        if (response.error) throw Error("offline");
        this.response = { statusCode: 200, mimeType: "text/html", ...response };
        return response.html || "";
      }
    }
  };
  vm.runInNewContext(source.split("// --- Entry point ---")[0] +
    "\nthis.api = { sharedLinkInputs, suggestedURLTitle, pageTitle, redditSlugTitle, attachmentLink, CONFIG };", context);
  return { ...context.api, requests };
}
const plain = value => JSON.parse(JSON.stringify(value));

test("recognizes Reddit plain-text shares and preserves meaningful text", () => {
  const { sharedLinkInputs } = helpers();
  for (const input of [short, "Reddit\n" + short, "Reddit: " + short, "<" + short + ">"]) {
    assert.deepEqual(plain(sharedLinkInputs([], [input])), { urls: [short], texts: [] });
  }
  assert.deepEqual(plain(sharedLinkInputs([], ["A post title\n" + short])),
    { urls: [short], texts: ["A post title"] });
});

test("does not duplicate typed links or convert ordinary prose", () => {
  const { sharedLinkInputs } = helpers();
  assert.deepEqual(plain(sharedLinkInputs([short], ["Reddit", short])), { urls: [short], texts: [] });
  assert.deepEqual(plain(sharedLinkInputs([], ["Look at " + web])), { urls: [], texts: ["Look at " + web] });
  assert.deepEqual(plain(sharedLinkInputs([], [web])), { urls: [web], texts: [] });
});

test("prefers real Reddit metadata to generic site title", async () => {
  const h = helpers({ html: '<head><meta property="og:title" content="Reddit"><meta name="twitter:title" content="A useful &amp; interesting post"><title>Reddit</title></head>' });
  assert.equal(await h.suggestedURLTitle(short), "A useful & interesting post");
  assert.deepEqual(h.requests, [short]);
  assert.equal(h.pageTitle('<head><meta property="og:title" content="Reddit"><title>A useful post : r/example</title></head>', true), "A useful post : r/example");
});

test("Reddit fallback uses share text, resolved URL slug, or original URL", async () => {
  const h = helpers({ html: "<title>Reddit</title>", url: post });
  assert.equal(await h.suggestedURLTitle(short), "A useful post");
  assert.equal(await h.suggestedURLTitle(short, "Exact shared title"), "Exact shared title");
  assert.equal(await helpers({error: true}).suggestedURLTitle(post), "A useful post");
  assert.equal(await helpers({error: true}).suggestedURLTitle(short), short);
});

test("ordinary URL behavior, disabled fetching and dollar signs are unchanged", async () => {
  const h = helpers({ html: "<title>Example &amp; friends</title>" });
  assert.equal(await h.suggestedURLTitle(web), "Example & friends");
  h.CONFIG.fetchPageTitles = false;
  assert.equal(await h.suggestedURLTitle(short), short);
  assert.deepEqual(h.requests, [web]);
  assert.match(h.attachmentLink("Payment $100.png", "Document Archive"), /Payment%20\$100\.png/);
});
