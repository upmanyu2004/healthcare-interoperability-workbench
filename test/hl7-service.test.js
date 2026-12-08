const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { parseHL7, convert } = require("../hl7-service");
const adt = fs.readFileSync(path.join(__dirname,"../input/patient-registration.hl7"),"utf8");
const oru = fs.readFileSync(path.join(__dirname,"../input/lab-result.hl7"),"utf8");

test("identifies supported ADT^A01 type from MSH",()=>{const r=parseHL7(adt.replace("ADT^A04","ADT^A01"));assert.equal(r.info.messageType,"ADT");assert.equal(r.info.triggerEvent,"A01");});
test("converts ADT to linked Patient and Encounter transaction",()=>{const r=convert(adt.replace("ADT^A04","ADT^A01"));assert.equal(r.validation.valid,true);assert.equal(r.bundle.entry.length,2);const p=r.bundle.entry[0],e=r.bundle.entry[1];assert.equal(e.resource.subject.reference,p.fullUrl);assert.equal(p.resource.identifier[0].value,"MRN12345");assert.equal(p.resource.identifier[0].system,undefined);});
test("converts ORU to Patient, Observations and linked DiagnosticReport",()=>{const r=convert(oru);assert.equal(r.validation.valid,true);assert.equal(r.bundle.entry.length,4);const patient=r.bundle.entry[0];const observations=r.bundle.entry.filter(e=>e.resource.resourceType==="Observation");const report=r.bundle.entry.find(e=>e.resource.resourceType==="DiagnosticReport");assert.equal(observations.length,2);assert.ok(observations.every(o=>o.resource.subject.reference===patient.fullUrl));assert.equal(report.resource.result.length,2);assert.ok(report.resource.result.every(ref=>observations.some(o=>o.fullUrl===ref.reference)));assert.equal(observations[0].resource.code.coding[0].system,"http://loinc.org");});
test("rejects unsupported message type with a clear error",()=>{assert.throws(()=>convert(adt),/Unsupported message ADT\^A04/);});
test("rejects malformed HL7 and invalid calendar dates",()=>{assert.throws(()=>parseHL7("PID|1"),/first segment must be MSH/);const bad=adt.replace("20010515","20010231").replace("ADT^A04","ADT^A01");assert.throws(()=>convert(bad),/Invalid HL7 date/);});
test("rejects numeric OBX result that is not numeric",()=>{assert.throws(()=>convert(oru.replace("|13.5|","|thirteen|")),/invalid numeric result/);});
