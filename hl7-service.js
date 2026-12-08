const { randomUUID } = require("node:crypto");

function parseHL7(input) {
  if (typeof input !== "string" || !input.trim()) throw new Error("HL7 message is empty.");
  const text = input.replace(/^\uFEFF/, "").replace(/\u000b|\u001c/g, "").trim();
  const segments = text.split(/\r\n|\n|\r/).filter(Boolean);
  if (segments.length > 2000) throw new Error("Message exceeds the 2,000 segment limit.");
  if (!segments[0].startsWith("MSH")) throw new Error("The first segment must be MSH.");
  const delimiter = segments[0][3];
  if (!delimiter || /[A-Za-z0-9]/.test(delimiter)) throw new Error("MSH field separator is invalid.");
  const fields = segments[0].split(delimiter);
  const type = (fields[8] || "").split("^");
  const info = { sendingApplication: fields[2] || "", sendingFacility: fields[3] || "", messageType: type[0] || "", triggerEvent: type[1] || "", messageCode: type[2] || "", controlId: fields[9] || "", version: fields[11] || "", delimiter };
  return { raw: text, segments: segments.map((raw, index) => ({ name: raw.slice(0, 3), raw, fields: raw.split(delimiter), index: index + 1 })), info };
}

function field(segment, number) { return segment?.fields[number] || ""; }
function component(value, index) { return (value || "").split("^")[index] || ""; }
function date(value) {
  if (!value) return undefined;
  const v = value.slice(0, 8);
  if (!/^\d{4}(?:\d{2}(?:\d{2})?)?$/.test(v)) throw new Error(`Invalid HL7 date: ${value}`);
  if (v.length === 6) { const m = +v.slice(4); if (m < 1 || m > 12) throw new Error(`Invalid HL7 date: ${value}`); return `${v.slice(0,4)}-${v.slice(4,6)}`; }
  if (v.length === 8) { const y=+v.slice(0,4),m=+v.slice(4,6),d=+v.slice(6,8),dt=new Date(Date.UTC(y,m-1,d)); if(dt.getUTCFullYear()!==y||dt.getUTCMonth()!==m-1||dt.getUTCDate()!==d) throw new Error(`Invalid HL7 date: ${value}`); return `${v.slice(0,4)}-${v.slice(4,6)}-${v.slice(6,8)}`; }
  return v;
}
function dateTime(value) { if (!value) return undefined; const m=/^(\d{8})(\d{2})?(\d{2})?(\d{2})?([+-]\d{4})?$/.exec(value); if(!m) throw new Error(`Invalid HL7 timestamp: ${value}`); const d=date(m[1]); return `${d}${m[2]?`T${m[2]}:${m[3]||"00"}:${m[4]||"00"}${m[5]?`${m[5].slice(0,3)}:${m[5].slice(3)}`:""}`:""}`; }
function identifier(pid, msh) {
  const raw=field(pid,3), reps=raw.split("~");
  return reps.filter(Boolean).map((rep)=>{const c=rep.split("^"); const hd=(c[3]||"").split("&"); const namespace=hd[0]||""; const universalId=hd[1]||""; const universalType=hd[2]||""; let system=""; if(universalId&&universalType==="ISO"&&/^\d+(\.\d+)+$/.test(universalId))system=`urn:oid:${universalId}`; else if(universalId&&universalType==="UUID"&&/^[0-9a-f-]{36}$/i.test(universalId))system=`urn:uuid:${universalId}`; else if(universalId&&universalType==="URI"&&/^https?:\/\//i.test(universalId))system=universalId; return { ...(system?{system}:{}), value:c[0], ...(namespace?{assigner:{display:namespace}}:{}), ...(c[4]?{type:{coding:[{system:"http://terminology.hl7.org/CodeSystem/v2-0203",code:c[4]}]}}:{}) }; });
}
function patientFrom(pid,msh) {
  if(!pid) throw new Error("PID segment is required.");
  const ids=identifier(pid,msh); if(!ids.length||!ids[0].value) throw new Error("PID-3 patient identifier is required.");
  const n=field(pid,5).split("^"); const patient={resourceType:"Patient",identifier:ids};
  if(n[0]||n[1]) patient.name=[{use:"official",...(n[0]?{family:n[0]}:{}),...(n.slice(1,3).filter(Boolean).length?{given:n.slice(1,3).filter(Boolean)}:{})}];
  const dob=date(field(pid,7)); if(dob)patient.birthDate=dob;
  const gender={M:"male",F:"female",O:"other",U:"unknown",A:"other",N:"unknown"}[field(pid,8)]; if(field(pid,8)&&!gender) throw new Error(`Unsupported PID-8 administrative sex: ${field(pid,8)}`); if(gender)patient.gender=gender;
  return patient;
}
function cc(raw) { const c=(raw||"").split("^"); if(!c[0])return undefined; const system={LN:"http://loinc.org",SCT:"http://snomed.info/sct",UCUM:"http://unitsofmeasure.org"}[c[2]]; return {coding:[{...(system?{system}:{}),code:c[0],...(c[1]?{display:c[1]}:{})}],...(c[1]?{text:c[1]}:{})}; }
function convert(input) {
  const parsed=parseHL7(input), {info,segments}=parsed;
  if(!((info.messageType==="ADT"&&info.triggerEvent==="A01")||(info.messageType==="ORU"&&info.triggerEvent==="R01"))) throw new Error(`Unsupported message ${info.messageType}^${info.triggerEvent || "?"}; supported: ADT^A01 and ORU^R01.`);
  const get=(name)=>segments.find(s=>s.name===name); const all=(name)=>segments.filter(s=>s.name===name);
  const pid=get("PID"); const patient=patientFrom(pid,parsed);
  const patientUrl=`urn:uuid:${randomUUID()}`; const entries=[{fullUrl:patientUrl,resource:patient,request:{method:"POST",url:"Patient"}}];
  const errors=[],warnings=[];
  if(info.messageType==="ADT") {
    const pv1=get("PV1"); if(!pv1) throw new Error("PV1 segment is required for ADT^A01.");
    const cls={I:["IMP","inpatient"],O:["AMB","ambulatory"],E:["EMER","emergency"]}[field(pv1,2)];
    if(!cls) throw new Error(`Unsupported or missing PV1-2 patient class: ${field(pv1,2)||"(empty)"}`);
    const encounter={resourceType:"Encounter",status:"in-progress",class:{system:"http://terminology.hl7.org/CodeSystem/v3-ActCode",code:cls[0],display:cls[1]},subject:{reference:patientUrl}};
    const visit=field(pv1,19); if(visit) encounter.identifier=[{value:component(visit,0),...(component(visit,3)?{assigner:{display:component(visit,3)}}:{})}];
    const loc=field(pv1,3).split("^").filter(Boolean); if(loc.length) encounter.location=[{location:{display:loc.join(" / ")}}];
    const start=dateTime(field(pv1,44)); if(start)encounter.period={start};
    entries.push({fullUrl:`urn:uuid:${randomUUID()}`,resource:encounter,request:{method:"POST",url:"Encounter"}});
  } else {
    const obrs=all("OBR"); const obxs=all("OBX"); if(!obrs.length)throw new Error("OBR segment is required for ORU^R01."); if(!obxs.length)throw new Error("At least one OBX segment is required for ORU^R01.");
    const observationUrls=[];
    for(const obx of obxs){const code=cc(field(obx,3)); if(!code)throw new Error(`OBX segment ${obx.index}: OBX-3 observation code is required.`); const obs={resourceType:"Observation",status:({F:"final",C:"corrected",P:"preliminary",I:"registered"}[field(obx,11)]||"unknown"),category:[{coding:[{system:"http://terminology.hl7.org/CodeSystem/observation-category",code:"laboratory",display:"Laboratory"}]}],code,subject:{reference:patientUrl}};
      const effective=dateTime(field(obx,14)); if(effective)obs.effectiveDateTime=effective;
      const value=field(obx,5), vt=field(obx,2); if(value){if(["NM","SN"].includes(vt)){const numeric=Number(value);if(!Number.isFinite(numeric))throw new Error(`OBX segment ${obx.index}: invalid numeric result '${value}'.`); const units=field(obx,6).split("^"); obs.valueQuantity={value:numeric,...(units[1]?{unit:units[1]}:{}),...(units[2]==="UCUM"?{system:"http://unitsofmeasure.org",code:units[0]}:{})};}else obs.valueString=value;}
      const ref=field(obx,7); if(ref)obs.referenceRange=[{text:ref}]; const abnormal=field(obx,8); if(abnormal)obs.interpretation=[{coding:[{system:"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",code:abnormal}]}];
      const url=`urn:uuid:${randomUUID()}`; observationUrls.push(url); entries.push({fullUrl:url,resource:obs,request:{method:"POST",url:"Observation"}});
    }
    const obr=obrs[0], report={resourceType:"DiagnosticReport",status:({F:"final",P:"preliminary",C:"corrected"}[field(obr,25)]||"unknown"),code:cc(field(obr,4))||{text:"Diagnostic report"},subject:{reference:patientUrl},result:observationUrls.map(reference=>({reference}))};
    const issued=dateTime(field(obr,22)); if(issued)report.issued=issued; const effective=dateTime(field(obr,7)); if(effective)report.effectiveDateTime=effective;
    entries.push({fullUrl:`urn:uuid:${randomUUID()}`,resource:report,request:{method:"POST",url:"DiagnosticReport"}});
  }
  const bundle={resourceType:"Bundle",type:"transaction",entry:entries};
  const validation=validate(bundle);
  if(validation.errors.length) errors.push(...validation.errors);
  if(!patient.name?.length)warnings.push("Patient name is missing (PID-5).");
  if(!patient.birthDate)warnings.push("Patient birth date is missing (PID-7).");
  if(patient.identifier.some(id=>!id.system))warnings.push("One or more identifiers have no globally scoped system; configure the assigning authority before relying on identity matching.");
  return {parsed:{info,segments:segments.map(s=>({name:s.name,index:s.index,raw:s.raw,fields:s.fields.slice(1)}))},bundle,validation:{...validation,warnings},mapping:info.messageType==="ADT"?[{segment:"MSH",field:"MSH-9",target:"Message routing and supported trigger"},{segment:"PID",field:"PID-3/5/7/8",target:"Patient.identifier/name/birthDate/gender"},{segment:"PV1",field:"PV1-2/3/19/44",target:"Encounter.class/location/identifier/period"}]:[{segment:"MSH",field:"MSH-9",target:"Message routing and supported trigger"},{segment:"PID",field:"PID-3/5/7/8",target:"Patient.identifier/name/birthDate/gender"},{segment:"OBR",field:"OBR-4/7/22/25",target:"DiagnosticReport.code/effective/issued/status"},{segment:"OBX",field:"OBX-2/3/5/6/7/8/11/14",target:"Observation.value/code/unit/referenceRange/interpretation/status/effective"}],errors};
}
function validate(bundle) {
  const errors=[]; if(bundle.resourceType!=="Bundle"||bundle.type!=="transaction")errors.push("Expected a FHIR R4 transaction Bundle.");
  const urls=new Map((bundle.entry||[]).map(e=>[e.fullUrl,e.resource]));
  for(const e of bundle.entry||[]){const r=e.resource;if(!r?.resourceType)errors.push("Bundle entry is missing a resource."); if(r?.resourceType==="Patient"&&!r.identifier?.length)errors.push("Patient requires at least one identifier."); if(r?.subject?.reference?.startsWith("urn:uuid:")&&!urls.has(r.subject.reference))errors.push(`${r.resourceType} subject reference does not resolve.`); for(const ref of r?.result||[])if(!urls.has(ref.reference))errors.push("DiagnosticReport result reference does not resolve.");}
  return {valid:errors.length===0,errors};
}
module.exports={parseHL7,convert,validate};
