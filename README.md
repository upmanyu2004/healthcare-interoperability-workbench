# Hospital ↔ Laboratory Integration Engine

A demo dashboard for receiving HL7 v2 messages and transforming common ADT, ORM, and ORU examples into FHIR R4 resources. It is designed to run locally with Node.js and to deploy through the repository's existing Vercel + GitHub connection.

## Run locally

Install Node.js 18 or later. From the project folder:

```powershell
npm install
npm start
```

Open [http://localhost:3000](http://localhost:3000). Use **Load sample traffic** or **Send HL7 message**. Stop the server with Ctrl+C.

## API

- `POST /api/receive` — send raw HL7 as `text/plain`; returns the ACK code, validation notes, and generated resources.
- `GET /api/summary` — message counts and recent traffic.
- `GET /api/resources` — generated FHIR resources.
- `GET /api/messages/{id}` — original message, result, and notes.
- `GET /api/health` — deployment mode.

## Vercel

The root `app.js` exports the Express app for Vercel's Node.js function runtime. The existing GitHub-linked Vercel project should create a deployment when changes land on its production branch (`main`). No Python process or separate persistent server is required on Vercel.

Vercel functions do not keep this demo's in-memory message log between separate function instances or deployments. For durable shared history, connect a hosted database before treating it as a persistent service. The local sample is also intended for synthetic data only.

## Scope

This prototype handles common demo forms of ADT A01/A03, ORM O01, and ORU R01 and generates illustrative Patient, Encounter, ServiceRequest, Observation, and DiagnosticReport resources. It returns AA for accepted messages, AR for rejected messages, and detects repeated messages within the running process. A small unit check reports values that need review.

This is not a production HL7 conformance engine, a full LOINC/UCUM terminology service, or a clinical system. MLLP, PostgreSQL, Mirth Connect, HAPI FHIR, authentication, and durable audit storage are not included. Do not send real patient information or use generated output for clinical decisions.

