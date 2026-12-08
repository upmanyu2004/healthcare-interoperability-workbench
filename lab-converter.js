
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// =============================================
// 1. CONFIGURATION
// =============================================

const INPUT_FILE = path.join(
    __dirname,
    "input",
    "lab-result.hl7"
);

const OUTPUT_DIR = path.join(__dirname, "output");


// =============================================
// 2. GENERAL HELPER FUNCTIONS
// =============================================

function escapeXml(value) {
    return String(value ?? "").replace(/[&<>"']/g, character => {
        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&apos;"
        };

        return entities[character];
    });
}


function createNarrative(description) {
    return {
        status: "generated",
        div: `<div xmlns="http://www.w3.org/1999/xhtml"><p>${escapeXml(description)}</p></div>`
    };
}


function findSegment(segments, name) {
    return segments.find(segment =>
        segment.startsWith(`${name}|`)
    );
}


// Convert HL7 date to FHIR date
function convertDate(rawDate) {
    if (!rawDate) return undefined;

    const value = rawDate.trim();

    if (/^\d{4}$/.test(value)) {
        return value;
    }

    if (/^\d{6}$/.test(value)) {
        const month = Number(value.slice(4, 6));

        if (month < 1 || month > 12) {
            throw new Error(`Invalid date: ${value}`);
        }

        return `${value.slice(0, 4)}-${value.slice(4, 6)}`;
    }

    if (/^\d{8}$/.test(value)) {
        const year = Number(value.slice(0, 4));
        const month = Number(value.slice(4, 6));
        const day = Number(value.slice(6, 8));

        const date = new Date(Date.UTC(year, month - 1, day));

        if (
            date.getUTCFullYear() !== year ||
            date.getUTCMonth() !== month - 1 ||
            date.getUTCDate() !== day
        ) {
            throw new Error(`Invalid date: ${value}`);
        }

        return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
    }

    throw new Error(`Unsupported HL7 date: ${value}`);
}


// Convert HL7 timestamp with timezone into FHIR dateTime.
// Supported teaching format: YYYYMMDDHHmmss+ZZZZ
function convertDateTime(rawDateTime) {

    if (!rawDateTime) return undefined;

    const value = rawDateTime.trim();

    const match =
        /^(\d{8})(\d{2})(\d{2})(\d{2})([+-])(\d{2})(\d{2})$/
            .exec(value);

    if (!match) {
        throw new Error(
            `Unsupported HL7 dateTime: ${value}. Expected YYYYMMDDHHmmss+ZZZZ`
        );
    }

    const date = convertDate(match[1]);

    const hour = Number(match[2]);
    const minute = Number(match[3]);
    const second = Number(match[4]);

    const zoneHour = Number(match[6]);
    const zoneMinute = Number(match[7]);

    if (
        hour > 23 ||
        minute > 59 ||
        second > 59 ||
        zoneHour > 14 ||
        zoneMinute > 59 ||
        (zoneHour === 14 && zoneMinute !== 0)
    ) {
        throw new Error(`Invalid HL7 dateTime: ${value}`);
    }

    const timezone =
        `${match[5]}${match[6]}:${match[7]}`;

    return `${date}T${match[2]}:${match[3]}:${match[4]}${timezone}`;
}


// Create FHIR identifier type
function createIdentifierType(code, display) {

    if (!code) return undefined;

    return {
        coding: [
            {
                system:
                    "http://terminology.hl7.org/CodeSystem/v2-0203",
                code,
                display
            }
        ]
    };
}


// =============================================
// 3. HL7 CODING -> FHIR CODEABLE CONCEPT
// =============================================

function createCodeableConcept(rawCoding) {

    const parts = (rawCoding || "").split("^");

    const code = parts[0];
    const display = parts[1];
    const codingSystem = parts[2];

    if (!code) {
        throw new Error("Clinical observation code is missing");
    }

    let system;

    // LOINC
    if (codingSystem === "LN") {
        system = "http://loinc.org";
    }

    // Other/local systems are not assigned
    // invented canonical URLs.

    const coding = {
        ...(system && { system }),
        code,
        ...(display && { display })
    };

    return {
        coding: [coding],
        text: display || code
    };
}


// =============================================
// 4. HL7 PID -> FHIR PATIENT
// =============================================

function convertPatient(pidSegment) {

    const fields = pidSegment.split("|");

    // PID-3
    const identifierParts = (fields[3] || "").split("^");

    // PID-5
    const nameParts = (fields[5] || "").split("^");

    // PID-7
    const birthDate = convertDate(fields[7]);

    // PID-8
    const genderMap = {
        M: "male",
        F: "female",
        O: "other",
        U: "unknown"
    };

    const rawGender = fields[8];
    const gender = genderMap[rawGender];

    const mrn = identifierParts[0];
    const identifierType = identifierParts[4];

    const familyName = nameParts[0];

    const givenNames = nameParts
        .slice(1, 3)
        .filter(Boolean);

    const displayName = [
        ...givenNames,
        familyName
    ].filter(Boolean).join(" ");

    if (!mrn) {
        throw new Error("Patient identifier missing in PID-3");
    }

    if (!familyName) {
        throw new Error("Patient family name missing in PID-5");
    }

    if (rawGender && !gender) {
        throw new Error(`Unsupported patient gender: ${rawGender}`);
    }

    const patient = {
        resourceType: "Patient",

        text: createNarrative(
            `Patient: ${displayName}. Medical record number: ${mrn}.`
        ),

        identifier: [
            {
                use: "usual",

                // No guessed hospital identifier namespace.
                value: mrn,

                ...(identifierType && {
                    type: createIdentifierType(
                        identifierType,
                        "Medical record number"
                    )
                })
            }
        ],

        name: [
            {
                use: "official",
                family: familyName,
                given: givenNames
            }
        ]
    };

    if (birthDate) {
        patient.birthDate = birthDate;
    }

    if (gender) {
        patient.gender = gender;
    }

    return patient;
}


// =============================================
// 5. HL7 OBX-11 -> FHIR OBSERVATION STATUS
// =============================================

function convertObservationStatus(rawStatus) {

    const statusMap = {
        F: "final",
        P: "preliminary",
        C: "corrected",
        D: "entered-in-error",
        X: "cancelled"
    };

    const status = statusMap[rawStatus];

    if (!status) {
        throw new Error(
            `Unsupported OBX-11 result status: ${rawStatus}`
        );
    }

    return status;
}


// =============================================
// 6. HL7 UNIT -> FHIR QUANTITY
// =============================================

function createQuantity(value, unitParts) {

    const unitCode = unitParts[0];
    const unitDisplay = unitParts[1];
    const unitSystem = unitParts[2];

    const numericValue = Number(value);

    if (!Number.isFinite(numericValue)) {
        throw new Error(`Invalid numeric result: ${value}`);
    }

    const quantity = {
        value: numericValue
    };

    if (unitCode) {
        quantity.code = unitCode;
        quantity.unit = unitDisplay || unitCode;
    }

    if (unitSystem === "UCUM") {
        quantity.system = "http://unitsofmeasure.org";
    }

    return quantity;
}


// =============================================
// 7. HL7 REFERENCE RANGE -> FHIR REFERENCE RANGE
// =============================================

function createReferenceRange(rawRange, unitParts) {

    if (!rawRange) return undefined;

    const match =
        /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*-\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*$/
            .exec(rawRange);

    // Preserve ranges we have not implemented yet.
    if (!match) {
        return [
            {
                text: rawRange
            }
        ];
    }

    return [
        {
            low: createQuantity(match[1], unitParts),
            high: createQuantity(match[2], unitParts)
        }
    ];
}


// =============================================
// 8. HL7 ABNORMAL FLAG -> FHIR INTERPRETATION
// =============================================

function createInterpretation(rawFlag) {

    const interpretationMap = {
        N: "Normal",
        H: "High",
        L: "Low",
        HH: "Critical high",
        LL: "Critical low",
        A: "Abnormal"
    };

    const display = interpretationMap[rawFlag];

    if (!display) return undefined;

    return [
        {
            coding: [
                {
                    system:
                        "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
                    code: rawFlag,
                    display
                }
            ]
        }
    ];
}


// =============================================
// 9. HL7 OBX -> FHIR OBSERVATION
// =============================================

function convertObservation(obxSegment) {

    const fields = obxSegment.split("|");

    // OBX-2: Value Type
    const valueType = fields[2];

    // OBX-3: Observation Identifier
    const observationCode = fields[3];

    // OBX-5: Result Value
    const rawValue = fields[5];

    // OBX-6: Units
    const unitParts = (fields[6] || "").split("^");

    // OBX-7: Reference Range
    const rawRange = fields[7];

    // OBX-8: Abnormal Flag
    const abnormalFlag = (fields[8] || "").split("~")[0];

    // OBX-11: Result Status
    const rawStatus = fields[11];

    // OBX-14: Observation Date/Time
    const rawDateTime = fields[14];

    if (!observationCode) {
        throw new Error("OBX-3 observation identifier missing");
    }

    if (rawValue === undefined || rawValue === "") {
        throw new Error("OBX-5 observation value missing");
    }

    const code = createCodeableConcept(observationCode);

    const observation = {
        resourceType: "Observation",

        text: createNarrative(
            `${code.text}: ${rawValue}${unitParts[0] ? " " + unitParts[0] : ""}`
        ),

        status: convertObservationStatus(rawStatus),

        category: [
            {
                coding: [
                    {
                        system:
                            "http://terminology.hl7.org/CodeSystem/observation-category",
                        code: "laboratory",
                        display: "Laboratory"
                    }
                ]
            }
        ],

        code
    };

    // Map numeric results
    if (valueType === "NM") {

        observation.valueQuantity = createQuantity(
            rawValue,
            unitParts
        );

    }

    // Map textual results
    else if (
        valueType === "ST" ||
        valueType === "TX" ||
        valueType === "FT"
    ) {

        observation.valueString = rawValue;

    }

    // Reject unsupported types instead of silently guessing
    else {

        throw new Error(
            `Unsupported OBX-2 value type: ${valueType}`
        );

    }

    // Reference range
    const referenceRange = createReferenceRange(
        rawRange,
        unitParts
    );

    if (referenceRange) {
        observation.referenceRange = referenceRange;
    }

    // Abnormal interpretation
    const interpretation = createInterpretation(abnormalFlag);

    if (interpretation) {
        observation.interpretation = interpretation;
    }

    // Measurement date
    if (rawDateTime) {
        observation.effectiveDateTime =
            convertDateTime(rawDateTime);
    }

    return observation;
}


// =============================================
// 10. OBR STATUS -> DIAGNOSTIC REPORT STATUS
// =============================================

function convertDiagnosticReportStatus(rawStatus) {

    const statusMap = {
        F: "final",
        P: "preliminary",
        C: "corrected",
        S: "partial",
        I: "registered",
        O: "registered",
        X: "cancelled"
    };

    const status = statusMap[rawStatus];

    if (!status) {
        throw new Error(
            `Unsupported OBR-25 report status: ${rawStatus}`
        );
    }

    return status;
}


// =============================================
// 11. HL7 OBR -> FHIR DIAGNOSTIC REPORT
// =============================================

function convertDiagnosticReport(obrSegment) {

    const fields = obrSegment.split("|");

    // OBR-3: Filler Order Number
    const fillerParts = (fields[3] || "").split("^");

    // OBR-4: Universal Service Identifier
    const reportCode = fields[4];

    // OBR-7: Observation Date/Time
    const effectiveDateTime = fields[7];

    // OBR-22: Results Report Status Change Date/Time
    const issuedDateTime = fields[22];

    // OBR-24: Diagnostic Service Section ID
    const diagnosticService = fields[24];

    // OBR-25: Result Status
    const rawStatus = fields[25];

    if (!reportCode) {
        throw new Error("OBR-4 report code is missing");
    }

    const reportStatus =
        convertDiagnosticReportStatus(rawStatus);

    const report = {
        resourceType: "DiagnosticReport",

        text: createNarrative(
            `Diagnostic laboratory report: ${createCodeableConcept(reportCode).text}. Status: ${reportStatus}.`
        ),

        status: reportStatus,

        code: createCodeableConcept(reportCode)
    };

    // Diagnostic service category
    if (diagnosticService) {

        report.category = [
            {
                coding: [
                    {
                        system:
                            "http://terminology.hl7.org/CodeSystem/v2-0074",
                        code: diagnosticService,
                        ...(diagnosticService === "LAB" && {
                            display: "Laboratory"
                        })
                    }
                ]
            }
        ];
    }

    // Report identifier
    if (fillerParts[0]) {

        report.identifier = [
            {
                use: "official",

                // Filler identifier namespace is not yet known.
                value: fillerParts[0]
            }
        ];
    }

    if (effectiveDateTime) {
        report.effectiveDateTime =
            convertDateTime(effectiveDateTime);
    }

    if (issuedDateTime) {
        report.issued =
            convertDateTime(issuedDateTime);
    }

    return report;
}


// =============================================
// 12. GENERATE COLLECTION AND TRANSACTION BUNDLES
// =============================================

function createFHIRBundles(patient, observations, report) {

    // Generate one temporary UUID for each resource.
    const patientFullUrl = `urn:uuid:${randomUUID()}`;

    const observationFullUrls = observations.map(() =>
        `urn:uuid:${randomUUID()}`
    );

    const reportFullUrl = `urn:uuid:${randomUUID()}`;

    // Link observations to Patient
    observations.forEach(observation => {

        observation.subject = {
            reference: patientFullUrl
        };

    });

    // Link DiagnosticReport to Patient
    report.subject = {
        reference: patientFullUrl
    };

    // Link DiagnosticReport to individual Observations
    report.result = observationFullUrls.map(reference => ({
        reference
    }));

    // -----------------------------------------
    // A. Transaction Bundle
    // -----------------------------------------

    const transactionEntries = [

        {
            fullUrl: patientFullUrl,
            resource: patient,
            request: {
                method: "POST",
                url: "Patient"
            }
        },

        ...observations.map((observation, index) => ({

            fullUrl: observationFullUrls[index],

            resource: observation,

            request: {
                method: "POST",
                url: "Observation"
            }

        })),

        {
            fullUrl: reportFullUrl,
            resource: report,
            request: {
                method: "POST",
                url: "DiagnosticReport"
            }
        }

    ];

    const transactionBundle = {
        resourceType: "Bundle",
        type: "transaction",
        entry: transactionEntries
    };

    // -----------------------------------------
    // B. Collection Bundle for Patient + Results
    // -----------------------------------------

    // This makes observations.json a valid FHIR resource,
    // rather than a plain JSON array.

    const collectionBundle = {
        resourceType: "Bundle",
        type: "collection",

        entry: [
            {
                fullUrl: patientFullUrl,
                resource: patient
            },

            ...observations.map((observation, index) => ({
                fullUrl: observationFullUrls[index],
                resource: observation
            }))
        ]
    };

    return {
        transactionBundle,
        collectionBundle
    };
}


// =============================================
// 13. WRITE JSON FILE
// =============================================

async function writeJSON(fileName, data) {

    const filePath = path.join(OUTPUT_DIR, fileName);

    await fs.writeFile(
        filePath,
        JSON.stringify(data, null, 2),
        "utf8"
    );

    console.log(`Created: ${fileName}`);
}


// =============================================
// 14. VERIFY BUNDLE REFERENCES
// =============================================

function verifyBundle(bundle) {

    const entries = bundle.entry;

    const resourcesByURL = new Map(
        entries.map(entry => [
            entry.fullUrl,
            entry.resource
        ])
    );

    const patientEntry = entries.find(
        entry => entry.resource.resourceType === "Patient"
    );

    const reportEntry = entries.find(
        entry => entry.resource.resourceType === "DiagnosticReport"
    );

    if (!patientEntry || !reportEntry) {
        throw new Error("Patient or DiagnosticReport missing from Bundle");
    }

    const patientReference = patientEntry.fullUrl;

    // Verify Observation references
    const observationEntries = entries.filter(
        entry => entry.resource.resourceType === "Observation"
    );

    for (const entry of observationEntries) {

        if (entry.resource.subject?.reference !== patientReference) {
            throw new Error("Observation-to-Patient reference is invalid");
        }
    }

    // Verify DiagnosticReport reference
    if (reportEntry.resource.subject?.reference !== patientReference) {
        throw new Error("DiagnosticReport-to-Patient reference is invalid");
    }

    // Verify all report result references
    for (const result of reportEntry.resource.result || []) {

        if (!resourcesByURL.has(result.reference)) {
            throw new Error(
                `DiagnosticReport result reference not found: ${result.reference}`
            );
        }

        const referencedResource = resourcesByURL.get(result.reference);

        if (referencedResource.resourceType !== "Observation") {
            throw new Error("DiagnosticReport result does not reference an Observation");
        }
    }

    return {
        patients: 1,
        observations: observationEntries.length,
        diagnosticReports: 1
    };
}


// =============================================
// 15. MAIN APPLICATION
// =============================================

async function main() {

    console.log("\n==================================");
    console.log(" HL7 ORU^R01 TO FHIR R4 CONVERTER");
    console.log("==================================\n");

    // Read input
    const message = await fs.readFile(INPUT_FILE, "utf8");

    const cleanMessage = message.replace(/^\uFEFF/, "");

    const segments = cleanMessage
        .split(/\r\n|\n|\r/)
        .filter(segment => segment.length > 0);

    // Find required segments
    const msh = findSegment(segments, "MSH");
    const pid = findSegment(segments, "PID");
    const obr = findSegment(segments, "OBR");

    const obxSegments = segments.filter(segment =>
        segment.startsWith("OBX|")
    );

    if (!msh) throw new Error("MSH segment not found");
    if (!pid) throw new Error("PID segment not found");
    if (!obr) throw new Error("OBR segment not found");

    if (obxSegments.length === 0) {
        throw new Error("No OBX result segments found");
    }

    // -----------------------------------------
    // Verify message type
    // -----------------------------------------

    const mshFields = msh.split("|");
    const messageType = (mshFields[8] || "").split("^");

    if (
        messageType[0] !== "ORU" ||
        messageType[1] !== "R01"
    ) {
        throw new Error("Expected an ORU^R01 message");
    }

    console.log("Message type:", messageType.join("^"));

    console.log("MSH found.");
    console.log("PID found.");
    console.log("OBR found.");

    console.log("OBX segments found:", obxSegments.length);

    // -----------------------------------------
    // Generate Patient
    // -----------------------------------------

    console.log("\nGenerating FHIR Patient...");

    const patient = convertPatient(pid);

    // -----------------------------------------
    // Generate Observations
    // -----------------------------------------

    console.log("Generating FHIR Observations...");

    const observations = obxSegments.map(segment =>
        convertObservation(segment)
    );

    // -----------------------------------------
    // Generate DiagnosticReport
    // -----------------------------------------

    console.log("Generating FHIR DiagnosticReport...");

    const report = convertDiagnosticReport(obr);

    // -----------------------------------------
    // Generate Bundles
    // -----------------------------------------

    console.log("Generating FHIR Bundles...");

    const {
        transactionBundle,
        collectionBundle
    } = createFHIRBundles(
        patient,
        observations,
        report
    );

    // -----------------------------------------
    // Verify transaction Bundle
    // -----------------------------------------

    const verification = verifyBundle(transactionBundle);

    // -----------------------------------------
    // Save files
    // -----------------------------------------

    await fs.mkdir(OUTPUT_DIR, {
        recursive: true
    });

    await writeJSON("lab-patient.json", patient);

    // Now a FHIR Collection Bundle, not a plain array.
    await writeJSON("observations.json", collectionBundle);

    await writeJSON("diagnostic-report.json", report);

    await writeJSON("lab-bundle.json", transactionBundle);

    // -----------------------------------------
    // Success
    // -----------------------------------------

    console.log("\n==================================");
    console.log(" LAB CONVERSION SUCCESSFUL");
    console.log("==================================");

    console.log("Patient MRN:", patient.identifier[0].value);

    console.log("Observation count:", verification.observations);

    observations.forEach((observation, index) => {

        const code = observation.code.text;

        const value = observation.valueQuantity
            ? observation.valueQuantity.value
            : observation.valueString;

        const unit = observation.valueQuantity?.unit || "";

        console.log(`${index + 1}. ${code}: ${value} ${unit}`);

    });

    console.log("DiagnosticReport status:", report.status);

    console.log("Transaction Bundle:", transactionBundle.type);

    console.log("Transaction resources:", transactionBundle.entry.length);

    console.log("Collection Bundle:", collectionBundle.type);

    console.log("Internal references: VALID");

    console.log("\nOutput files:");

    console.log("1. lab-patient.json");
    console.log("2. observations.json");
    console.log("3. diagnostic-report.json");
    console.log("4. lab-bundle.json");

    console.log("\nOutput directory:", OUTPUT_DIR);
}


// =============================================
// 16. EXECUTE
// =============================================

main().catch(error => {

    console.error("\nLAB CONVERSION FAILED!");

    console.error(error.message);

    process.exitCode = 1;

});
