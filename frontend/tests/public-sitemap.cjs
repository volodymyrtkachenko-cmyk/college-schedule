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
