import test from "node:test";
import assert from "node:assert/strict";
import { brandish, colorFrom, detectColor } from "../lib/detect-color.js";

test("colour from theme-color, brand variable, or the most painted colour; greys never", () => {
  assert.equal(brandish("#fff"), null);
  assert.equal(brandish("#222222"), null);
  assert.equal(colorFrom('<meta name="theme-color" content="#E21836">', ""), "#e21836");
  assert.equal(colorFrom('<meta name="theme-color" content="#ffffff">', ":root{--color-primary:#0a7d5c}"), "#0a7d5c");
  assert.equal(colorFrom("", "a{color:#cc0033}b{background:#cc0033}c{color:#cc0033}d{color:#1877f2}"), "#cc0033");
  assert.equal(colorFrom("", "a{color:#000}b{color:#cc0033}"), null);
});

test("only a public https host is fetched", async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return new Response('<meta name="theme-color" content="#e21836">'); };
  const at = (address) => async () => [{ address }];
  assert.equal(await detectColor("evil.test", { fetchImpl, lookup: at("10.0.0.5") }), null);
  assert.equal(await detectColor("169.254.169.254", { fetchImpl, lookup: at("169.254.169.254") }), null);
  assert.equal(fetched, 0);
  assert.equal(await detectColor("shop.test", { fetchImpl, lookup: at("93.184.216.34") }), "#e21836");
  const redirect = async () => new Response(null, { status: 302, headers: { location: "https://inner.test/" } });
  assert.equal(await detectColor("shop.test", { fetchImpl: redirect, lookup: async (h) => [{ address: h === "inner.test" ? "127.0.0.1" : "93.184.216.34" }] }), null);
});
