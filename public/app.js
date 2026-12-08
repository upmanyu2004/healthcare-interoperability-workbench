const elements = {
    query: document.getElementById("patient-query"),
    searchButton: document.getElementById("search-btn"),
    message: document.getElementById("message"),
    results: document.getElementById("search-results"),
    resultsList: document.getElementById("results-list"),
    dashboard: document.getElementById("dashboard"),
    status: document.getElementById("server-status"),
    statusDot: document.getElementById("status-dot")
};
const hl7 = { file: document.getElementById("hl7-file"), message: document.getElementById("hl7-message"), error: document.getElementById("hl7-error"), output: document.getElementById("hl7-output"), preview: document.getElementById("preview-btn"), convert: document.getElementById("convert-btn"), submit: document.getElementById("submit-btn") };
let convertedBundle = null;
let sourceFilename = "pasted-message.hl7";

// Protect the dashboard from HTML injection in FHIR data.
function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
    })[char]);
}

function displayName(patient) {
    const name = patient.name?.[0];

    if (!name) return "Unnamed Patient";

    return [
        ...(name.given || []),
        name.family || ""
    ].join(" ").trim() || "Unnamed Patient";
}

function getIdentifier(patient) {
    return patient.identifier?.find(item => item.value)?.value || "Not available";
}

function getCode(concept) {
    if (!concept) return "Not available";

    return concept.text ||
        concept.coding?.find(item => item.display)?.display ||
        concept.coding?.[0]?.code ||
        "Not available";
}

function formatDate(value) {
    if (!value) return "Not available";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) {
        return value;
    }

    return date.toLocaleString();
}

function showMessage(text, type = "") {
    elements.message.textContent = text;
    elements.message.className = `message ${type}`;
}

async function apiGet(url) {
    const response = await fetch(url);
    return readApiResponse(response, url);
}

async function readApiResponse(response, url) {
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); }
    catch {
        const page = `${location.hostname}${location.port ? `:${location.port}` : ""}`;
        throw new Error(`The workbench API returned a non-JSON response (HTTP ${response.status}, ${url}). Open the Node app at http://localhost:3000 (current page: ${location.origin}). Response: ${text.slice(0, 120).replace(/\s+/g, " ")}`);
    }
    if (!response.ok) throw new Error(data.error || `Request failed (HTTP ${response.status}).`);
    return data;
}

// -------------------------------
// CHECK FHIR SERVER CONNECTION
// -------------------------------

async function checkServer() {
    try {
        const data = await apiGet("/api/health");

        elements.status.textContent = `FHIR R4 Connected`;
        elements.statusDot.style.background = "#16a36a";

        console.log("FHIR server connected:", data.server);

    } catch (error) {
        elements.status.textContent = "FHIR Server Disconnected";
        elements.statusDot.style.background = "#dc2626";

        console.error(error.message);
    }
}

// ===================================================
// PHASE 1 UPDATE: NORMALIZE BOTH BACKEND SHAPES
// Accepts a full FHIR Patient resource (old route)
// OR a flat summary (new route) -> one client shape.
// ===================================================

function normalizePatient(p) {
    if (p.resourceType === "Patient") {
        return {
            id: p.id,
            name: displayName(p),
            gender: p.gender || "unknown",
            birthDate: p.birthDate || "—",
            identifiers: (p.identifier || []).map(item => ({
                system: item.system || "(none)",
                value: item.value || ""
            }))
        };
    }

    return {
        id: p.id,
        name: p.name || "Unnamed Patient",
        gender: p.gender || "unknown",
        birthDate: p.birthDate || "—",
        identifiers: p.identifiers || []
    };
}

// -------------------------------
// SEARCH PATIENT (PHASE 1 UPDATED)
// -------------------------------

async function searchPatient() {
    const query = elements.query.value.trim();

    if (!query) {
        showMessage("Please enter a Patient ID or MRN.", "error");
        return;
    }

    elements.searchButton.disabled = true;
    elements.searchButton.textContent = "Searching...";

    elements.dashboard.hidden = true;
    elements.results.hidden = true;
    elements.resultsList.innerHTML = "";

    showMessage("Searching FHIR server...");

    try {
        const data = await apiGet(
            `/api/patients?query=${encodeURIComponent(query)}`
        );

        const patients = (data.patients || []).map(normalizePatient);

        if (!patients.length) {
            showMessage(
                "No patient found. Check the Patient ID or MRN.",
                "error"
            );
            return;
        }

        // Exact FHIR ID hit -> guaranteed single resource -> open directly.
        // The id comparison is a second guard: never auto-open a patient
        // whose id does not equal what the user actually typed.
        const exactIdHit =
            data.mode === "id" ||
            (/^\d+$/.test(query) &&
             patients.length === 1 &&
             String(patients[0].id) === query);

        if (exactIdHit) {
            showMessage("Exact Patient ID match. Loading record...", "success");
            await loadPatient(patients[0].id);
            return;
        }

        // Identifier (MRN) search -> ALWAYS show the list, even for one
        // match. Identity confirmation stays with the human, not the code.
        const count = data.total ?? data.count ?? patients.length;

        showMessage(
            `${count} candidate patient record(s) found. Select the correct patient to view the record.`,
            "success"
        );

        renderSearchResults(patients);

    } catch (error) {
        showMessage(error.message, "error");
    } finally {
        elements.searchButton.disabled = false;
        elements.searchButton.textContent = "Search Patient";
    }
}

// ===================================================
// PHASE 1 UPDATE: DISAMBIGUATION TABLE
// DOB + gender + identifier system are the columns
// that actually distinguish same-MRN patients.
// ===================================================

function renderSearchResults(patients) {
    elements.results.hidden = false;

    elements.resultsList.innerHTML = `
        <table class="results-table">
            <thead>
                <tr>
                    <th>Name</th>
                    <th>FHIR ID</th>
                    <th>Date of Birth</th>
                    <th>Gender</th>
                    <th>Identifier system</th>
                    <th></th>
                </tr>
            </thead>
            <tbody>
                ${patients.map(patient => `
                    <tr>
                        <td><strong>${escapeHtml(patient.name)}</strong></td>
                        <td>${escapeHtml(patient.id)}</td>
                        <td>${escapeHtml(patient.birthDate)}</td>
                        <td>${escapeHtml(patient.gender)}</td>
                        <td class="system-cell">
                            ${escapeHtml(
                                patient.identifiers
                                    .map(item => item.system)
                                    .join(", ") || "—"
                            )}
                        </td>
                        <td>
                            <button
                                class="patient-result"
                                type="button"
                                data-patient-id="${escapeHtml(patient.id)}"
                            >
                                Open
                            </button>
                        </td>
                    </tr>
                `).join("")}
            </tbody>
        </table>
    `;

    elements.resultsList
        .querySelectorAll(".patient-result")
        .forEach(button => {
            button.addEventListener("click", () => {
                loadPatient(button.dataset.patientId);
            });
        });
}

// -------------------------------
// LOAD COMPLETE PATIENT RECORD
// -------------------------------

async function loadPatient(patientId) {
    elements.dashboard.hidden = true;
    showMessage("Retrieving complete patient record...");

    try {
        const data = await apiGet(
            `/api/patients/${encodeURIComponent(patientId)}`
        );

        renderPatient(data);

        elements.dashboard.hidden = false;
        elements.results.hidden = true;

        showMessage("Patient record retrieved successfully.", "success");

    } catch (error) {
        showMessage(error.message, "error");
    }
}

// -------------------------------
// RENDER PATIENT INFORMATION
// -------------------------------

function renderPatient(data) {
    const patient = data.patient;

    const name = displayName(patient);
    const identifier = getIdentifier(patient);

    document.getElementById("patient-name").textContent = name;
    document.getElementById("patient-avatar").textContent =
        name.charAt(0).toUpperCase();

    document.getElementById("patient-id").textContent =
        `FHIR ID: ${patient.id}`;

    document.getElementById("patient-mrn").textContent =
        `MRN: ${identifier}`;

    document.getElementById("patient-gender").textContent =
        patient.gender || "Not available";

    document.getElementById("patient-dob").textContent =
        patient.birthDate || "Not available";

    document.getElementById("encounter-count").textContent =
        data.summary.encounters;

    document.getElementById("observation-count").textContent =
        data.summary.observations;

    document.getElementById("report-count").textContent =
        data.summary.reports;

    renderEncounters(data.encounters);
    renderObservations(data.observations);
    renderReports(data.reports);
}

// -------------------------------
// RENDER ENCOUNTERS
// -------------------------------

function renderEncounters(encounters) {
    const table = document.getElementById("encounters-table");

    if (!encounters.length) {
        table.innerHTML = `
            <tr><td colspan="4" class="empty-row">
                No encounters found.
            </td></tr>
        `;
        return;
    }

    table.innerHTML = encounters.map(item => {
        const type = getCode(item.type?.[0]);

        return `
            <tr>
                <td>${escapeHtml(item.id)}</td>
                <td>${escapeHtml(type)}</td>
                <td><span class="status-label">
                    ${escapeHtml(item.status || "Unknown")}
                </span></td>
                <td>${escapeHtml(formatDate(item.period?.start))}</td>
            </tr>
        `;
    }).join("");
}

// -------------------------------
// RENDER OBSERVATIONS
// -------------------------------

function observationValue(item) {
    if (item.valueQuantity) {
        const value = item.valueQuantity.value ?? "Not available";
        const unit = item.valueQuantity.unit || "";

        return `${value} ${unit}`.trim();
    }

    if (item.valueString) {
        return item.valueString;
    }

    if (item.valueCodeableConcept) {
        return getCode(item.valueCodeableConcept);
    }

    if (item.valueBoolean !== undefined) {
        return String(item.valueBoolean);
    }

    return "Value not available";
}

function observationDate(item) {
    return item.effectiveDateTime ||
        item.effectivePeriod?.start ||
        item.issued ||
        null;
}

function renderObservations(observations) {
    const table = document.getElementById("observations-table");

    if (!observations.length) {
        table.innerHTML = `
            <tr><td colspan="4" class="empty-row">
                No laboratory observations found.
            </td></tr>
        `;
        return;
    }

    table.innerHTML = observations.map(item => `
        <tr>
            <td>${escapeHtml(getCode(item.code))}</td>
            <td><strong>
                ${escapeHtml(observationValue(item))}
            </strong></td>
            <td><span class="status-label">
                ${escapeHtml(item.status || "Unknown")}
            </span></td>
            <td>${escapeHtml(formatDate(observationDate(item)))}</td>
        </tr>
    `).join("");
}

// -------------------------------
// RENDER DIAGNOSTIC REPORTS
// -------------------------------

function reportDate(item) {
    return item.effectiveDateTime ||
        item.effectivePeriod?.start ||
        item.issued ||
        null;
}

function renderReports(reports) {
    const table = document.getElementById("reports-table");

    if (!reports.length) {
        table.innerHTML = `
            <tr><td colspan="4" class="empty-row">
                No diagnostic reports found.
            </td></tr>
        `;
        return;
    }

    table.innerHTML = reports.map(item => `
        <tr>
            <td>${escapeHtml(getCode(item.code))}</td>
            <td>${escapeHtml(item.id)}</td>
            <td><span class="status-label">
                ${escapeHtml(item.status || "Unknown")}
            </span></td>
            <td>${escapeHtml(formatDate(reportDate(item)))}</td>
        </tr>
    `).join("");
}

// -------------------------------
// EVENT LISTENERS
// -------------------------------

elements.searchButton.addEventListener("click", searchPatient);

elements.query.addEventListener("keydown", event => {
    if (event.key === "Enter") {
        searchPatient();
    }
});

// Start connection check.
checkServer();

// HL7 upload and inspection use JSON text with a strict size limit. Uploaded
// file contents stay in memory and are never written to disk.
function showHl7Error(message = "") { hl7.error.textContent = message; }
function showHl7Output() { hl7.output.hidden = false; }
function currentMessage() { const value = hl7.message.value; if (!value.trim()) throw new Error("Choose a file or paste an HL7 message first."); if (new Blob([value]).size > 1024 * 1024) throw new Error("Message exceeds the 1 MB upload limit."); return value; }
async function postHl7(endpoint, body) { const r = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return readApiResponse(r, endpoint); }
async function loadSample(type) { try { showHl7Error(""); const data = await apiGet(`/api/samples/${type}`); sourceFilename = data.filename; document.getElementById("file-name").textContent = `${data.filename} · built-in synthetic example`; hl7.message.value = data.message; convertedBundle = null; hl7.submit.disabled = true; document.getElementById("hl7-output").hidden = true; document.getElementById("transaction-result").textContent = ""; return true; } catch (error) { showHl7Error(error.message); return false; } }
document.getElementById("sample-adt-btn").addEventListener("click", async () => { if (await loadSample("adt")) hl7.convert.click(); });
document.getElementById("sample-oru-btn").addEventListener("click", async () => { if (await loadSample("oru")) hl7.convert.click(); });
hl7.file.addEventListener("change", async () => { const file = hl7.file.files?.[0]; if (!file) return; if (!/\.(hl7|txt)$/i.test(file.name)) { showHl7Error("Choose a .hl7 or .txt file."); return; } if (file.size > 1024 * 1024) { showHl7Error("File exceeds the 1 MB upload limit."); return; } sourceFilename = file.name; document.getElementById("file-name").textContent = file.name; hl7.message.value = await file.text(); showHl7Error(""); convertedBundle = null; hl7.submit.disabled = true; });
function renderSegments(segments) { document.getElementById("segment-list").innerHTML = segments.map(s => `<details class="segment"><summary><strong>${escapeHtml(s.name)}</strong><span>Segment ${s.index}</span></summary><code>${escapeHtml(s.raw)}</code></details>`).join(""); }
function renderMeta(info) { document.getElementById("message-meta").innerHTML = `<dl class="meta-grid"><dt>Type</dt><dd>${escapeHtml(info.messageType)}^${escapeHtml(info.triggerEvent)}</dd><dt>Control ID</dt><dd>${escapeHtml(info.controlId || "Not provided")}</dd><dt>Sending facility</dt><dd>${escapeHtml(info.sendingFacility || "Not provided")}</dd><dt>HL7 version</dt><dd>${escapeHtml(info.version || "Not provided")}</dd></dl>`; }
hl7.preview.addEventListener("click", async () => { try { showHl7Error(""); const data = await postHl7("/api/hl7/preview", { message: currentMessage() }); showHl7Output(); renderMeta(data.info); renderSegments(data.segments); document.getElementById("mapping-list").innerHTML = "<p class='empty-note'>Convert the supported message to inspect its field mappings.</p>"; document.getElementById("validation-result").innerHTML = data.supported ? "<span class='validation-ok'>Supported message structure</span>" : `<span class='validation-warning'>${escapeHtml(data.errors.join(" "))}</span>`; document.getElementById("bundle-json").textContent = "Convert the message to generate a transaction Bundle."; document.getElementById("transaction-result").textContent = ""; convertedBundle = null; hl7.submit.disabled = true; } catch (e) { showHl7Error(e.message); } });
hl7.convert.addEventListener("click", async () => { try { showHl7Error(""); hl7.convert.disabled = true; hl7.convert.textContent = "Converting…"; const data = await postHl7("/api/hl7/convert", { message: currentMessage(), filename: sourceFilename }); showHl7Output(); renderMeta(data.parsed.info); renderSegments(data.parsed.segments); document.getElementById("mapping-list").innerHTML = `<ul class="mapping-list">${data.mapping.map(m => `<li><strong>${escapeHtml(m.segment)} ${escapeHtml(m.field)}</strong><span>${escapeHtml(m.target)}</span></li>`).join("")}</ul>`; const errors = data.validation.errors || [], warnings = data.validation.warnings || []; document.getElementById("validation-result").innerHTML = `<span class="${data.validation.valid ? "validation-ok" : "validation-error"}">${data.validation.valid ? "FHIR structure and references valid" : "Validation errors found"}</span>${errors.length ? `<ul>${errors.map(e => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : ""}${warnings.length ? `<div class="validation-warning">${warnings.map(escapeHtml).join("<br>")}</div>` : ""}`; document.getElementById("bundle-json").textContent = JSON.stringify(data.bundle, null, 2); convertedBundle = data.bundle; hl7.submit.disabled = !data.validation.valid; document.getElementById("transaction-result").textContent = "Bundle ready. Submit only when a configured FHIR server is available."; await loadHistory(); } catch (e) { showHl7Error(e.message); } finally { hl7.convert.disabled = false; hl7.convert.textContent = "Validate & convert"; } });
hl7.submit.addEventListener("click", async () => { if (!convertedBundle) return; try { hl7.submit.disabled = true; document.getElementById("transaction-result").textContent = "Submitting transaction…"; const data = await postHl7("/api/fhir/transaction", { bundle: convertedBundle, messageType: "HL7 transaction" }); document.getElementById("transaction-result").textContent = `Transaction accepted (HTTP ${data.httpStatus}). ${JSON.stringify(data.response.entry?.map(e => e.response?.location || e.response?.status) || [])}`; await loadHistory(); } catch (e) { document.getElementById("transaction-result").textContent = `Transaction failed: ${e.message}`; } finally { hl7.submit.disabled = !convertedBundle; } });
async function loadHistory() { const list = document.getElementById("history-list"); const note = document.getElementById("history-note"); try { const data = await apiGet("/api/history"); note.hidden = data.enabled; if (!data.enabled) { list.textContent = "Processing history is disabled on this serverless deployment."; return; } list.innerHTML = data.items.length ? data.items.slice(0, 12).map(item => `<article class="history-item"><strong>${escapeHtml(item.messageType || "FHIR transaction")}</strong><span>${escapeHtml(item.filename || (item.transactionStatus === "not submitted" ? "Converted" : "Submitted"))}</span><span>${escapeHtml(formatDate(item.processedAt))}</span><span class="history-status">${escapeHtml(item.transactionStatus === "not submitted" ? (item.validation?.valid ? "Validated · not submitted" : "Validation failed") : `HTTP ${item.transactionStatus}`)}</span></article>`).join("") : "<p class='empty-note'>No messages processed yet.</p>"; } catch (error) { list.textContent = `Processing history unavailable: ${error.message}`; } }
document.getElementById("history-refresh").addEventListener("click", loadHistory);
loadHistory();
