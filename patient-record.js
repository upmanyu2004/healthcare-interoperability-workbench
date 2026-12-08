const FHIR_BASE_URL = "https://hapi.fhir.org/baseR4";

async function fhirGet(endpoint) {
    const response = await fetch(`${FHIR_BASE_URL}/${endpoint}`, {
        headers: {
            Accept: "application/fhir+json"
        }
    });

    const data = await response.json();

    if (!response.ok) {
        throw new Error(
            `FHIR API error ${response.status}: ${JSON.stringify(data)}`
        );
    }

    return data;
}

function getResources(bundle) {
    return (bundle.entry || []).map(entry => entry.resource);
}

function getConceptDisplay(concept) {
    return concept?.text ||
        concept?.coding?.[0]?.display ||
        "Not available";
}

async function main() {
    const patientId = process.argv[2];

    if (!patientId) {
        throw new Error(
            "Usage: node patient-record.js <patient-id>"
        );
    }

    console.log("\n================================");
    console.log("      FHIR PATIENT RECORD");
    console.log("================================");

    // 1. Retrieve Patient
    const patient = await fhirGet(`Patient/${patientId}`);

    const name = patient.name?.[0];

    console.log("\nPATIENT INFORMATION");
    console.log("-------------------------------");
    console.log(
        "Name:",
        name
            ? [...(name.given || []), name.family || ""].join(" ").trim()
            : "Not available"
    );
    console.log("Patient ID:", patient.id);
    console.log("Gender:", patient.gender || "Not available");
    console.log("Birth Date:", patient.birthDate || "Not available");

    // 2. Retrieve related resources
    const subject = `Patient/${patientId}`;
    const search = `subject=${encodeURIComponent(subject)}`;

    console.log("\nRetrieving related FHIR resources...");

    const [encounterBundle, observationBundle, reportBundle] =
        await Promise.all([
            fhirGet(`Encounter?${search}`),
            fhirGet(`Observation?${search}`),
            fhirGet(`DiagnosticReport?${search}`)
        ]);

    const encounters = getResources(encounterBundle);
    const observations = getResources(observationBundle);
    const reports = getResources(reportBundle);

    // 3. Display Encounters
    console.log("\nENCOUNTERS");
    console.log("-------------------------------");

    encounters.forEach(item => {
        console.log("ID:", item.id);
        console.log("Status:", item.status);
        console.log("Encounter:", getConceptDisplay(item.type?.[0]));
        console.log("Date:", item.period?.start || "Not available");
        console.log("");
    });

    // 4. Display Observations
    console.log("\nLABORATORY OBSERVATIONS");
    console.log("-------------------------------");

    observations.forEach(item => {
        const value = item.valueQuantity
            ? `${item.valueQuantity.value} ${item.valueQuantity.unit || ""}`
            : item.valueString ||
              item.valueCodeableConcept?.text ||
              "Value unavailable";

        console.log("ID:", item.id);
        console.log("Test:", getConceptDisplay(item.code));
        console.log("Result:", value);
        console.log(
            "Date:",
            item.effectiveDateTime || "Not available"
        );
        console.log("");
    });

    // 5. Display Diagnostic Reports
    console.log("\nDIAGNOSTIC REPORTS");
    console.log("-------------------------------");

    reports.forEach(item => {
        console.log("ID:", item.id);
        console.log("Report:", getConceptDisplay(item.code));
        console.log("Status:", item.status);
        console.log("Conclusion:", item.conclusion || "Not available");
        console.log("");
    });

    // 6. Summary
    console.log("\n================================");
    console.log("       PATIENT RECORD SUMMARY");
    console.log("================================");
    console.log("Patient ID:", patient.id);
    console.log("Encounters:", encounters.length);
    console.log("Observations:", observations.length);
    console.log("Diagnostic Reports:", reports.length);
    console.log("\nFHIR retrieval completed!");
}

main().catch(error => {
    console.error("\nFHIR ERROR:", error.message);
    process.exitCode = 1;
});