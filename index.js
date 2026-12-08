
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

// =============================================
// 1. CONFIGURATION
// =============================================

const INPUT_FILE = path.join(
    __dirname,
    "input",
    "patient-registration.hl7"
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


// Add human-readable FHIR narrative
function createNarrative(description) {
    return {
        status: "generated",
        div: `<div xmlns="http://www.w3.org/1999/xhtml"><p>${escapeXml(description)}</p></div>`
    };
}


// Find a particular HL7 segment
function findSegment(segments, segmentName) {
    return segments.find(segment =>
        segment.startsWith(`${segmentName}|`)
    );
}


// Convert HL7 date to FHIR date
// Supports YYYY, YYYYMM and YYYYMMDD
function convertDate(rawDate) {
    if (!rawDate) return undefined;

    const value = rawDate.trim();

    if (/^\d{4}$/.test(value)) {
        return value;
    }

    if (/^\d{6}$/.test(value)) {
        const month = Number(value.slice(4, 6));

        if (month < 1 || month > 12) {
            throw new Error(`Invalid HL7 month: ${value}`);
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
            throw new Error(`Invalid HL7 calendar date: ${value}`);
        }

        return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
    }

    throw new Error(`Unsupported HL7 date format: ${value}`);
}


// Create standard Identifier.type coding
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
// 3. HL7 PID -> FHIR PATIENT
// =============================================

function convertToFHIRPatient(pidSegment) {

    const fields = pidSegment.split("|");

    // PID-3: Patient Identifier
    const identifierParts = (fields[3] || "").split("^");

    // PID-5: Patient Name
    const nameParts = (fields[5] || "").split("^");

    // PID-7: Date of Birth
    const birthDate = convertDate(fields[7]);

    // PID-8: Administrative Sex
    const genderMap = {
        M: "male",
        F: "female",
        O: "other",
        U: "unknown"
    };

    const rawGender = fields[8];
    const gender = genderMap[rawGender];

    // PID-11: Patient Address
    const addressParts = (fields[11] || "").split("^");

    // PID-13: Telephone Number
    const phone = (fields[13] || "").split("^")[0];

    const mrn = identifierParts[0];
    const identifierType = identifierParts[4];

    // Extract name
    const familyName = nameParts[0];

    const givenNames = nameParts
        .slice(1, 3)
        .filter(Boolean);

    const displayName = [
        ...givenNames,
        familyName
    ].join(" ");

    // Basic validation
    if (!mrn) {
        throw new Error("PID-3: Patient MRN is missing");
    }

    if (!familyName) {
        throw new Error("PID-5: Patient family name is missing");
    }

    if (rawGender && !gender) {
        throw new Error(`Unsupported PID-8 gender code: ${rawGender}`);
    }

    // Build Patient resource
    const patient = {
        resourceType: "Patient",

        text: createNarrative(
            `Patient: ${displayName}. Medical record number: ${mrn}.`
        ),

        identifier: [
            {
                use: "usual",

                // Actual hospital identifier namespace is not yet known.
                // Therefore, do not invent Identifier.system.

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

    // Map address
    if (addressParts.some(Boolean)) {

        const addressLines = [
            addressParts[0],
            addressParts[1]
        ].filter(Boolean);

        patient.address = [
            {
                ...(addressLines.length > 0 && {
                    line: addressLines
                }),

                ...(addressParts[2] && {
                    city: addressParts[2]
                }),

                ...(addressParts[3] && {
                    state: addressParts[3]
                }),

                ...(addressParts[4] && {
                    postalCode: addressParts[4]
                }),

                ...(addressParts[5] && {
                    country: addressParts[5]
                })
            }
        ];
    }

    // Map telephone
    if (phone) {
        patient.telecom = [
            {
                system: "phone",
                value: phone
            }
        ];
    }

    return patient;
}


// =============================================
// 4. READ MSH MESSAGE INFORMATION
// =============================================

function readMessageInformation(mshSegment) {

    const fields = mshSegment.split("|");

    // MSH-9: Message Type
    const messageType = (fields[8] || "").split("^");

    return {
        type: messageType[0],
        triggerEvent: messageType[1],
        version: fields[11]
    };
}


// =============================================
// 5. HL7 PV1 -> FHIR ENCOUNTER
// =============================================

function convertToFHIREncounter(
    pv1Segment,
    patient,
    triggerEvent
) {

    const fields = pv1Segment.split("|");

    // PV1-2: Patient Class
    const patientClass = fields[2];

    // PV1-3: Assigned Patient Location
    const locationParts = (fields[3] || "").split("^");

    // PV1-19: Visit Number
    const visitParts = (fields[19] || "").split("^");

    const visitNumber = visitParts[0];
    const visitIdentifierType = visitParts[4];

    // HL7 Patient Class -> FHIR Encounter.class
    const classMap = {
        I: {
            code: "IMP",
            display: "inpatient encounter"
        },

        O: {
            code: "AMB",
            display: "ambulatory"
        },

        E: {
            code: "EMER",
            display: "emergency"
        }
    };

    const encounterClass = classMap[patientClass];

    if (!encounterClass) {
        throw new Error(
            `Unsupported PV1-2 patient class: ${patientClass}`
        );
    }

    // Simplified ADT event mapping.
    const statusMap = {
        A04: "arrived",
        A01: "in-progress",
        A03: "finished"
    };

    const status = statusMap[triggerEvent];

    if (!status) {
        throw new Error(
            `No Encounter.status mapping defined for ADT^${triggerEvent}`
        );
    }

    const patientName = patient.name[0];

    const displayName = [
        ...(patientName.given || []),
        patientName.family
    ].filter(Boolean).join(" ");

    const encounter = {
        resourceType: "Encounter",

        text: createNarrative(
            `Healthcare encounter for ${displayName}. Status: ${status}. Class: ${encounterClass.display}.`
        ),

        status,

        class: {
            system:
                "http://terminology.hl7.org/CodeSystem/v3-ActCode",
            code: encounterClass.code,
            display: encounterClass.display
        },

        subject: {
            display: displayName
        }
    };

    // Map visit identifier
    if (visitNumber) {

        encounter.identifier = [
            {
                use: "official",

                // No invented hospital identifier namespace.
                value: visitNumber,

                ...(visitIdentifierType && {
                    type: createIdentifierType(
                        visitIdentifierType,
                        "Visit number"
                    )
                })
            }
        ];
    }

    // Map hospital location
    const locationDisplay = locationParts
        .filter(Boolean)
        .join(" / ");

    if (locationDisplay) {
        encounter.location = [
            {
                location: {
                    display: locationDisplay
                }
            }
        ];
    }

    return encounter;
}


// =============================================
// 6. CREATE FHIR TRANSACTION BUNDLE
// =============================================

function createFHIRBundle(patient, encounter) {

    // Temporary unique resource identities
    const patientFullUrl = `urn:uuid:${randomUUID()}`;
    const encounterFullUrl = `urn:uuid:${randomUUID()}`;

    // Link Encounter to its Patient
    encounter.subject.reference = patientFullUrl;

    return {
        resourceType: "Bundle",
        type: "transaction",

        entry: [
            {
                fullUrl: patientFullUrl,

                resource: patient,

                request: {
                    method: "POST",
                    url: "Patient"
                }
            },

            {
                fullUrl: encounterFullUrl,

                resource: encounter,

                request: {
                    method: "POST",
                    url: "Encounter"
                }
            }
        ]
    };
}


// =============================================
// 7. WRITE JSON FILE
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
// 8. MAIN APPLICATION
// =============================================

async function main() {

    console.log("\n==================================");
    console.log(" HL7 ADT TO FHIR R4 CONVERTER");
    console.log("==================================\n");

    // Read the HL7 file
    const message = await fs.readFile(INPUT_FILE, "utf8");

    // Remove UTF-8 BOM if present
    const cleanMessage = message.replace(/^\uFEFF/, "");

    // Split message into segments
    const segments = cleanMessage
        .split(/\r\n|\n|\r/)
        .filter(segment => segment.length > 0);

    // Find segments
    const msh = findSegment(segments, "MSH");
    const pid = findSegment(segments, "PID");
    const pv1 = findSegment(segments, "PV1");

    if (!msh) throw new Error("MSH segment not found");
    if (!pid) throw new Error("PID segment not found");
    if (!pv1) throw new Error("PV1 segment not found");

    console.log("MSH segment found.");
    console.log("PID segment found.");
    console.log("PV1 segment found.");

    // Read message header
    const messageInfo = readMessageInformation(msh);

    console.log("\nMessage information:");
    console.log(messageInfo);

    if (messageInfo.type !== "ADT") {
        throw new Error("This converter accepts ADT messages only");
    }

    // Convert Patient
    console.log("\nGenerating Patient...");

    const patient = convertToFHIRPatient(pid);

    // Convert Encounter
    console.log("Generating Encounter...");

    const encounter = convertToFHIREncounter(
        pv1,
        patient,
        messageInfo.triggerEvent
    );

    // Generate FHIR Bundle
    console.log("Generating Transaction Bundle...");

    const bundle = createFHIRBundle(
        patient,
        encounter
    );

    // Check internal reference
    const patientURL = bundle.entry[0].fullUrl;

    const encounterPatientURL =
        bundle.entry[1].resource.subject.reference;

    if (patientURL !== encounterPatientURL) {
        throw new Error("Encounter-to-Patient reference is invalid");
    }

    // Create output directory
    await fs.mkdir(OUTPUT_DIR, {
        recursive: true
    });

    // Save resources
    await writeJSON("patient.json", patient);
    await writeJSON("encounter.json", encounter);
    await writeJSON("bundle.json", bundle);

    console.log("\n==================================");
    console.log(" ADT CONVERSION SUCCESSFUL");
    console.log("==================================");

    console.log("Patient:", patient.name[0].given.join(" "),
        patient.name[0].family);

    console.log("MRN:", patient.identifier[0].value);

    console.log("Encounter status:", encounter.status);

    console.log("Visit number:", encounter.identifier?.[0]?.value || "Not provided");

    console.log("Bundle type:", bundle.type);

    console.log("Total resources:", bundle.entry.length);

    console.log("Patient reference: VALID");

    console.log("\nOutput folder:", OUTPUT_DIR);
}


// =============================================
// 9. EXECUTE
// =============================================

main().catch(error => {
    console.error("\nADT CONVERSION FAILED!");
    console.error(error.message);

    process.exitCode = 1;
});
