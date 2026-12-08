const express = require("express");
const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { convert, parseHL7 } = require("./hl7-service");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const FHIR_BASE_URL = (process.env.FHIR_BASE_URL || "http://localhost:8080/fhir").replace(/\/$/, "");
const HISTORY_FILE = path.join(__dirname, "output", "processing-history.json");
const HISTORY_ENABLED = process.env.VERCEL !== "1";
const MAX_BYTES = 1024 * 1024;
app.use(express.json({ limit: MAX_BYTES, type: "application/json" }));
app.use(express.static(path.join(__dirname, "public"), { dotfiles: "deny" }));

async function fhir(endpoint, options = {}) {
  let response;
  try { response = await fetch(`${FHIR_BASE_URL}/${endpoint}`, { ...options, signal: AbortSignal.timeout(10000), headers: { Accept: "application/fhir+json", ...(options.body ? { "Content-Type": "application/fhir+json" } : {}), ...options.headers } }); }
  catch (error) { const e = new Error(error.name === "TimeoutError" ? "FHIR server request timed out." : `FHIR server unavailable: ${error.message}`); e.status=502; throw e; }
  const text = await response.text(); let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { rawResponse: text.slice(0, 4000) }; }
  if (!response.ok) { const issue=data.issue?.map(i=>i.diagnostics||i.details?.text).filter(Boolean).join("; "); const e=new Error(issue||`FHIR server returned HTTP ${response.status}.`); e.status=response.status; e.operationOutcome=data.resourceType==="OperationOutcome"?data:undefined; throw e; }
  return { data, status: response.status };
}
function resources(bundle) { return (bundle.entry||[]).map(e=>e.resource).filter(Boolean); }
function patientSummary(p) { const n=p.name?.[0]; return { id:p.id, name:n?[...(n.given||[]),n.family||""].join(" ").trim():"Unnamed patient", gender:p.gender||"unknown", birthDate:p.birthDate||"Not available", identifiers:(p.identifier||[]).map(i=>({system:i.system||"(system not supplied)",value:i.value||""})) }; }
function fail(res,error) { res.status(error.status||400).json({error:error.message, ...(error.operationOutcome?{operationOutcome:error.operationOutcome}:{})}); }
async function readHistory(){
  if(!HISTORY_ENABLED)return [];
  try{return JSON.parse(await fs.readFile(HISTORY_FILE,"utf8"));}
  catch(error){if(error.code==="ENOENT")return [];throw error;}
}
async function logHistory(item){
  if(!HISTORY_ENABLED)return;
  const history=await readHistory();
  history.unshift(item);
  await fs.mkdir(path.dirname(HISTORY_FILE),{recursive:true});
  await fs.writeFile(HISTORY_FILE,JSON.stringify(history.slice(0,100),null,2));
}
function validId(id){return /^[A-Za-z0-9.-]{1,64}$/.test(id);}

app.get("/api/health", async (_req,res)=>{try{const {data}=await fhir("metadata");res.json({ok:true,server:FHIR_BASE_URL,fhirVersion:data.fhirVersion||"unknown"});}catch(error){res.status(503).json({ok:false,server:FHIR_BASE_URL,error:error.message});}});
app.get("/api/config",(_req,res)=>res.json({fhirBaseUrl:FHIR_BASE_URL,uploadLimitBytes:MAX_BYTES,aiEnabled:false,historyEnabled:HISTORY_ENABLED}));
app.get("/api/history",async(_req,res)=>res.json({items:await readHistory(),enabled:HISTORY_ENABLED}));
app.get("/api/samples/:type",async(req,res)=>{const files={oru:"lab-result.hl7",adt:"adt-a01-demo.hl7"};const filename=files[req.params.type];if(!filename)return res.status(404).json({error:"Sample must be 'adt' or 'oru'."});try{const message=await fs.readFile(path.join(__dirname,"input",filename),"utf8");res.json({filename,message});}catch(error){res.status(500).json({error:`Could not read synthetic sample: ${error.message}`});}});

app.post("/api/hl7/preview",(req,res)=>{try{const message=req.body?.message;if(typeof message!=="string")throw new Error("Provide an HL7 message as JSON field 'message'.");const parsed=parseHL7(message);const supported=(parsed.info.messageType==="ADT"&&parsed.info.triggerEvent==="A01")||(parsed.info.messageType==="ORU"&&parsed.info.triggerEvent==="R01");res.json({info:parsed.info,supported,segments:parsed.segments.map(s=>({name:s.name,index:s.index,raw:s.raw,fields:s.fields.slice(1)})),errors:supported?[]:[`Unsupported message ${parsed.info.messageType}^${parsed.info.triggerEvent}; supported: ADT^A01 and ORU^R01.`]});}catch(error){fail(res,error);}});
app.post("/api/hl7/convert",async(req,res)=>{try{const message=req.body?.message;if(typeof message!=="string")throw new Error("Provide an HL7 message as JSON field 'message'.");const result=convert(message);const id=randomUUID();await logHistory({id,processedAt:new Date().toISOString(),messageType:`${result.parsed.info.messageType}^${result.parsed.info.triggerEvent}`,controlId:result.parsed.info.controlId,filename:String(req.body?.filename||"pasted-message.hl7").replace(/[\\/\x00-\x1f]/g,"_").slice(0,120),validation:result.validation,transactionStatus:"not submitted",resourceTypes:result.bundle.entry.map(e=>e.resource.resourceType)});res.json({id,...result});}catch(error){fail(res,error);}});
app.post("/api/fhir/transaction",async(req,res)=>{try{const bundle=req.body?.bundle;if(!bundle||bundle.resourceType!=="Bundle"||bundle.type!=="transaction")throw new Error("A FHIR transaction Bundle is required.");const {data,status}=await fhir("",{method:"POST",body:JSON.stringify(bundle)});const created=(data.entry||[]).map(e=>({location:e.response?.location,status:e.response?.status}));await logHistory({id:randomUUID(),processedAt:new Date().toISOString(),messageType:req.body?.messageType||"unknown",transactionStatus:status,serverResponse:created,resourceTypes:bundle.entry.map(e=>e.resource?.resourceType)});res.json({httpStatus:status,response:data});}catch(error){fail(res,error);}});

app.get("/api/patients",async(req,res)=>{const query=String(req.query.query||"").trim();if(!query)return res.status(400).json({error:"Enter a FHIR Patient ID, identifier, or name."});try{let patients=[];let mode="search";if(validId(query)){try{const {data}=await fhir(`Patient/${encodeURIComponent(query)}`);if(data.resourceType==="Patient"){patients=[data];mode="id";}}catch(error){if(error.status!==404)throw error;}}
  if(!patients.length){const bundles=await Promise.all([fhir(`Patient?identifier=${encodeURIComponent(query)}&_count=50`),fhir(`Patient?name=${encodeURIComponent(query)}&_count=50`)]);const map=new Map();for(const p of bundles.flatMap(x=>resources(x.data)))if(p.resourceType==="Patient"&&p.id)map.set(p.id,p);patients=[...map.values()];}
  res.json({mode,total:patients.length,patients:patients.map(patientSummary)});
 }catch(error){fail(res,error);}});

app.get("/api/patients/:id",async(req,res)=>{const id=req.params.id;if(!validId(id))return res.status(400).json({error:"Invalid FHIR Patient ID."});try{const [p,e,o,d]=await Promise.all([fhir(`Patient/${encodeURIComponent(id)}`),fhir(`Encounter?subject=Patient%2F${encodeURIComponent(id)}&_count=100`),fhir(`Observation?subject=Patient%2F${encodeURIComponent(id)}&_count=100`),fhir(`DiagnosticReport?subject=Patient%2F${encodeURIComponent(id)}&_count=100`)]);if(p.data.resourceType!=="Patient")return res.status(404).json({error:"Patient not found."});const encounters=resources(e.data),observations=resources(o.data),reports=resources(d.data);res.json({patient:p.data,encounters,observations,reports,summary:{encounters:encounters.length,observations:observations.length,reports:reports.length}});}catch(error){fail(res,error);}});

app.use((error,_req,res,_next)=>{if(error.type==="entity.too.large")return res.status(413).json({error:`Request exceeds the ${MAX_BYTES} byte limit.`});if(error instanceof SyntaxError&&"body" in error)return res.status(400).json({error:"Request body must be valid JSON."});console.error("Unhandled request error:",error);return res.status(500).json({error:"Unexpected server error."});});

if(require.main===module)app.listen(PORT,"127.0.0.1",()=>console.log(`Healthcare Interoperability Workbench: http://localhost:${PORT}\nFHIR R4: ${FHIR_BASE_URL}`));
module.exports={app};
