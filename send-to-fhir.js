
const fs = require("node:fs/promises");
const path = require("node:path");

// =======================================
// 1. CONFIGURATION
// =======================================

const FHIR_BASE_URL = "https://hapi.fhir.org/baseR4";

const OUTPUT_DIR = path.join(__dirname, "output");

// =======================================
// 2. READ TRANSACTION BUNDLE
// =======================================

async function readBundle(fileName) {

    const filePath = path.join(OUTPUT_DIR, fileName);

    const fileContent = await fs.readFile(filePath, "utf8");

    const bundle = JSON.parse(fileContent);

    if (bundle.resourceType !== "Bundle") {
        throw new Error("Provided JSON is not a FHIR Bundle");
    }

    if (bundle.type !== "transaction") {
        throw new Error(
            "Only FHIR transaction Bundles can be submitted"
        );
    }

    if (!Array.isArray(bundle.entry) || bundle.entry.length === 0) {
        throw new Error("Bundle contains no entries");
    }

    return bundle;
}


// =======================================
// 3. SUBMIT BUNDLE TO FHIR SERVER
// =======================================

async function submitBundle(bundle) {

    console.log("\nConnecting to HAPI FHIR Server...");

    console.log("Server:", FHIR_BASE_URL);

    const response = await fetch(FHIR_BASE_URL, {

        method: "POST",

        headers: {
            "Content-Type": "application/fhir+json",
            "Accept": "application/fhir+json"
        },

        body: JSON.stringify(bundle)

    });

    const responseText = await response.text();

    let result;

    try {
        result = JSON.parse(responseText);
    } catch {
        throw new Error(
            `Server returned non-JSON response: ${responseText}`
        );
    }

    if (!response.ok) {

        console.error("\nFHIR Server rejected the request.");

        console.error("HTTP Status:", response.status);

        console.error(
            JSON.stringify(result, null, 2)
        );

        throw new Error("FHIR transaction failed");
    }

    if (
        result.resourceType !== "Bundle" ||
        result.type !== "transaction-response"
    ) {
        console.error(JSON.stringify(result, null, 2));

        throw new Error(
            "Unexpected response from FHIR transaction endpoint"
        );
    }

    return result;
}


// =======================================
// 4. DISPLAY SERVER RESPONSE
// =======================================

function displayServerResponse(result) {

    console.log("\n==================================");
    console.log(" FHIR TRANSACTION SUCCESSFUL");
    console.log("==================================");

    for (const entry of result.entry || []) {

        console.log("\nResource created:");

        console.log("Location:", entry.response?.location);

        console.log("HTTP Status:", entry.response?.status);

        console.log("Last Modified:", entry.response?.lastModified);
    }

    console.log("\nTotal resources processed:", result.entry?.length || 0);
}


// =======================================
// 5. RETRIEVE CREATED RESOURCE
// =======================================

async function retrieveResource(location) {

    if (!location) {
        console.log("No resource location returned.");
        return;
    }

    // Transaction response location normally looks like:
    // Patient/123/_history/1

    const segments = location.split("/");

    const resourceType = segments[0];
    const resourceId = segments[1];

    if (!resourceType || !resourceId) {
        throw new Error(`Invalid resource location: ${location}`);
    }

    const resourceURL =
        `${FHIR_BASE_URL}/${resourceType}/${resourceId}`;

    const response = await fetch(resourceURL, {

        method: "GET",

        headers: {
            "Accept": "application/fhir+json"
        }

    });

    const responseText = await response.text();

    let resource;

    try {
        resource = JSON.parse(responseText);
    } catch {
        throw new Error(
            `Invalid resource response: ${responseText}`
        );
    }

    if (!response.ok) {

        throw new Error(
            `Could not retrieve ${resourceType}/${resourceId}: ${response.status} ${responseText}`
        );

    }

    console.log("\nRetrieved successfully:");

    console.log("Resource Type:", resource.resourceType);

    console.log("Resource ID:", resource.id);

    return resource;
}


// =======================================
// 6. MAIN APPLICATION
// =======================================

async function main() {

    console.log("\n==================================");
    console.log(" LOCAL FHIR CLIENT APPLICATION");
    console.log("==================================");

    // File name from command line
    const fileName = process.argv[2] || "bundle.json";

    console.log("\nReading:", fileName);

    const bundle = await readBundle(fileName);

    console.log("Bundle type:", bundle.type);

    console.log("Entries:", bundle.entry.length);

    // Submit transaction
    const result = await submitBundle(bundle);

    // Display response
    displayServerResponse(result);

    // Retrieve each created resource
    console.log("\n==================================");
    console.log(" VERIFYING SERVER STORAGE");
    console.log("==================================");

    for (const entry of result.entry || []) {

        const location = entry.response?.location;

        if (location) {
            await retrieveResource(location);
        }

    }

    console.log("\nFHIR integration exercise completed!");

}


// =======================================
// 7. EXECUTE
// =======================================

main().catch(error => {

    console.error("\nFHIR INTEGRATION FAILED!");

    console.error(error.message);

    process.exitCode = 1;

});

