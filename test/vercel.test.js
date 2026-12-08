const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.VERCEL = "1";
const app = require("../app");
const message = fs.readFileSync(
  path.join(__dirname, "../input/patient-registration.hl7"),
  "utf8"
).replace("ADT^A04", "ADT^A01");

test("serves API routes without persisting history on Vercel", async t => {
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.once("listening", resolve));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const configResponse = await fetch(`${baseUrl}/api/config`);
  const config = await configResponse.json();
  assert.equal(config.historyEnabled, false);

  for (const type of ["adt", "oru"]) {
    const sampleResponse = await fetch(`${baseUrl}/api/samples/${type}`);
    assert.equal(sampleResponse.status, 200);
    const sample = await sampleResponse.json();
    assert.match(sample.filename, /\.hl7$/);
    const sampleConvert = await fetch(`${baseUrl}/api/hl7/convert`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: sample.message, filename: sample.filename })
    });
    assert.equal(sampleConvert.status, 200);
    const result = await sampleConvert.json();
    assert.equal(result.validation.valid, true);
    assert.ok(result.bundle.entry.length >= 2);
  }

  const convertResponse = await fetch(`${baseUrl}/api/hl7/convert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message })
  });
  assert.equal(convertResponse.status, 200);

  const historyResponse = await fetch(`${baseUrl}/api/history`);
  const history = await historyResponse.json();
  assert.deepEqual(history, { items: [], enabled: false });
});
