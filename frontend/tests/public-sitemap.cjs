const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

test("XML and TXT point at the same public pages, with no hidden directory entries or duplicate links", async () => {
  const browser = {
    Response,
    fetch: async url => Response.json(url.endsWith("/groups")
      ? [{ name: "75" }, { name: " 75 " }, { name: "КІ 24" }, { name: " " }]
      : [{ name: "Коваль А." }, { name: "Коваль А." }, { name: "!Приховано" }, { name: "А, Б" }]),
  };
  const xml = await loadTsModule("app/sitemap.ts", browser).default();
  const txt = await loadTsModule("app/sitemap.txt/route.ts", browser).GET();
  assert.match(txt.headers.get("content-type"), /^text\/plain/);
  const urls = (await txt.text()).trim().split("\n");
  assert.deepEqual(urls, Array.from(xml, record => record.url));
  assert.equal(urls.length, new Set(urls).size);
  const { isOnboardingExemptPath } = loadTsModule("lib/onboarding.ts");
  const paths = urls.map(url => new URL(url).pathname);
  assert.ok(paths.includes("/"));
  assert.ok(paths.includes("/group/75"));
  assert.ok(paths.includes("/group/" + encodeURIComponent("КІ 24")));
  assert.deepEqual(paths.filter(path => path.startsWith("/teacher/")), ["/teacher/koval-a"]);
  for (const path of paths) {
    if (path !== "/") assert.ok(isOnboardingExemptPath(path), path);
  }
});

for (const missing of ["groups", "teachers"]) {
  test(`both sitemaps reject an incomplete refresh when ${missing} fail`, async () => {
    let down = true;
    const browser = {
      Response,
      fetch: async url => down && url.endsWith("/" + missing)
        ? new Response(null, { status: 503 })
        : Response.json([{ name: url.endsWith("/groups") ? "75" : "Коваль А." }]),
    };
    const xml = loadTsModule("app/sitemap.ts", browser).default;
    const txt = loadTsModule("app/sitemap.txt/route.ts", browser).GET;
    const reason = new RegExp("no public " + missing);
    await assert.rejects(xml(), reason);
    await assert.rejects(txt(), reason);
    down = false;
    const urls = Array.from(await xml(), record => record.url);
    assert.deepEqual(urls, (await (await txt()).text()).trim().split("\n"));
    assert.ok(urls.some(url => url.endsWith("/group/75")));
    assert.ok(urls.some(url => url.endsWith("/teacher/koval-a")));
  });
}

test("a directory with only hidden teachers cannot replace a complete map", async () => {
  const xml = loadTsModule("app/sitemap.ts", {
    Response,
    fetch: async url => Response.json([{ name: url.endsWith("/groups") ? "75" : "!Приховано" }]),
  }).default;
  await assert.rejects(xml(), /no public teachers/);
});
