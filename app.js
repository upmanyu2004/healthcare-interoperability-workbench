const express = require("express");
const { createHash } = require("node:crypto");
const path = require("node:path");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const messages = [];
const seen = new Set();
app.use(express.text({ type: ["text/plain", "application/hl7-v2", "application/x-hl7"], limit: "1mb" }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public"), { dotfiles: "deny" }));

function processMessage(raw) {
  const lines = raw.replace(/\r?\n/g, "\r").split("\r").filter(Boolean);
  if (!lines.length || !lines[0].startsWith("MSH")) throw new Error("Message must begin with an MSH segment.");
  const msh = lines[0].split("|");
  const [kind, trigger] = (msh[8] || "").split("^");
  const type = `${kind || "UNKNOWN"}^${trigger || "UNKNOWN"}`;
  if (!["ADT^A01", "ADT^A03", "ORM^O01", "ORU^R01"].includes(type)) throw new Error(`Unsupported message type: ${type}`);
  const segments = lines.map(line => ({ name: line.slice(0, 3), fields: line.split("|") }));
  const first = name => segments.find(s => s.name === name)?.fields || [];
  const pid = first("PID");
  const patientId = pid[3]?.split("^")[0] || "DEMO-PATIENT";
  const patientName = (pid[5] || "Demo^Patient").replaceAll("^", " ");
  const gender = ({ M: "male", F: "female" })[pid[8]] || "unknown";
  const resources = [{ resourceType: "Patient", id: patientId, identifier: [{ value: patientId }], name: [{ text: patientName }], gender }];
  if (kind === "ADT") {
    const pv = first("PV1");
    resources.push({ resourceType: "Encounter", id: msh[9] || "encounter", status: trigger === "A03" ? "finished" : "in-progress", subject: { reference: `Patient/${patientId}` }, ...(pv[3] ? { class: { code: pv[3].split("^")[0] } } : {}) });
  } else if (kind === "ORM") {
    const obr = first("OBR");
    resources.push({ resourceType: "ServiceRequest", id: msh[9] || "order", status: "active", intent: "order", subject: { reference: `Patient/${patientId}` }, code: { text: (obr[4] || "Laboratory order").replaceAll("^", " ") } });
  } else {
    const observations = [];
    for (const { name, fields } of segments) if (name === "OBX") {
      const code = (fields[3] || "unknown").split("^");
      const unit = fields[6] || "";
      const obs = { resourceType: "Observation", status: fields[11] === "F" ? "final" : "preliminary", code: { coding: [{ system: "http://loinc.org", code: code[0], display: code[1] || code[0] }] }, subject: { reference: `Patient/${patientId}` } };
      if (fields[5] !== undefined && fields[5] !== "") {
        const value = Number(fields[5]);
        if (Number.isFinite(value)) obs.valueQuantity = { value, unit, system: "http://unitsofmeasure.org", code: unit };
        else obs.valueString = fields[5];
      }
      observations.push(obs); resources.push(obs);
    }
    resources.push({ resourceType: "DiagnosticReport", id: msh[9] || "report", status: "final", code: { text: "Laboratory report" }, subject: { reference: `Patient/${patientId}` }, result: observations.map((_, i) => ({ reference: `Observation/${i + 1}` })) });
  }
  const knownUnits = new Set(["mg/dL", "g/dL", "mmol/L", "10*3/uL", "10*6/uL", "%", "U/L", "ng/mL", "mL/min"]);
  const issues = segments.filter(s => s.name === "OBX" && s.fields[6] && !knownUnits.has(s.fields[6])).map(s => `Unrecognized unit: ${s.fields[6]}`);
  return { controlId: msh[9] || "unknown", type, sender: msh[2] || "unknown", resources, issues };
}

app.get("/api/summary", (_req, res) => {
  const recent = [...messages].reverse();
  res.json({ total: messages.length, processed: messages.filter(m => m.status === "PROCESSED").length, failed: messages.filter(m => m.status === "FAILED").length, adt: messages.filter(m => m.type.startsWith("ADT")).length, orm: messages.filter(m => m.type.startsWith("ORM")).length, oru: messages.filter(m => m.type.startsWith("ORU")).length, messages: recent.map(({ raw, hash, resources, issues, ...m }) => m) });
});
app.get("/api/resources", (_req, res) => res.json(messages.filter(m => m.status === "PROCESSED").flatMap(m => m.resources)));
app.get("/api/messages/:id", (req, res) => { const item = messages.find(m => String(m.id) === req.params.id); return item ? res.json(item) : res.status(404).json({ error: "Message not found." }); });
app.post("/api/receive", (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : typeof req.body === "string" ? req.body : typeof req.body?.message === "string" ? req.body.message : "";
  const hash = createHash("sha256").update(raw).digest("hex");
  if (seen.has(hash)) return res.json({ status: "DUPLICATE", ack: "AA" });
  let parsed, status = "PROCESSED", ack = "AA";
  try { parsed = processMessage(raw); }
  catch (error) { parsed = { controlId: "unknown", type: "UNKNOWN", sender: "unknown", resources: [], issues: [error.message] }; status = "FAILED"; ack = "AR"; }
  const item = { id: messages.length + 1, control_id: parsed.controlId, type: parsed.type, status, ack, received: new Date().toISOString(), sender: parsed.sender, raw, resources: parsed.resources, issues: parsed.issues, hash };
  messages.push(item); seen.add(hash);
  res.status(status === "PROCESSED" ? 202 : 400).json({ id: item.id, status, ack, issues: item.issues, resources: item.resources });
});
app.get("/api/health", (_req, res) => res.json({ ok: true, mode: process.env.VERCEL ? "vercel-serverless" : "local", storage: "in-memory" }));
app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message || "Request failed." }));

if (require.main === module) app.listen(PORT, "127.0.0.1", () => console.log(`Hospital Lab Integration Engine: http://127.0.0.1:${PORT}`));
module.exports = app;
