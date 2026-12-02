/**
 * Crop Advisor - Frontend Client Logic
 *
 * Modular, vanilla JavaScript architecture communicating with FastAPI endpoints
 * via fetch() and rendering charts via Chart.js.
 */

// ============================================================================
// 1. GLOBAL CONSTANTS & METADATA
// ============================================================================

/**
 * Validation limits, units, and defaults for the 7 soil and weather inputs
 * expected by the trained ML model and agronomic calculators.
 */
const FIELD_DEFINITIONS = {
    N: {
        label: "Nitrogen (N)",
        unit: "dataset units",
        min: 0,
        max: 300,
        defaultValue: 90,
        icon: "fa-flask",
        description: "Soil nitrogen content",
        group: "Soil Nutrients",
        step: 1
    },
    P: {
        label: "Phosphorus (P)",
        unit: "dataset units",
        min: 0,
        max: 300,
        defaultValue: 42,
        icon: "fa-flask",
        description: "Soil phosphorus content",
        group: "Soil Nutrients",
        step: 1
    },
    K: {
        label: "Potassium (K)",
        unit: "dataset units",
        min: 0,
        max: 400,
        defaultValue: 43,
        icon: "fa-flask",
        description: "Soil potassium content",
        group: "Soil Nutrients",
        step: 1
    },
    ph: {
        label: "Soil pH",
        unit: "0–14",
        min: 0,
        max: 14,
        defaultValue: 6.5,
        icon: "fa-droplet",
        description: "Acidity (7 = neutral)",
        group: "Soil Properties",
        step: 0.1
    },
    temperature: {
        label: "Temperature",
        unit: "°C",
        min: -5,
        max: 55,
        defaultValue: 20.9,
        icon: "fa-temperature-half",
        description: "Average temperature",
        group: "Weather Conditions",
        step: 0.1
    },
    humidity: {
        label: "Humidity",
        unit: "%",
        min: 0,
        max: 100,
        defaultValue: 82,
        icon: "fa-cloud",
        description: "Relative humidity",
        group: "Weather Conditions",
        step: 0.1
    },
    rainfall: {
        label: "Rainfall",
        unit: "mm",
        min: 0,
        max: 1000,
        defaultValue: 203,
        icon: "fa-cloud-rain",
        description: "Rainfall",
        group: "Weather Conditions",
        step: 0.1
    }
};

/** Shared color palette for Chart.js bar and line charts */
const CHART_COLORS = [
    "#174D32", "#4C956C", "#9BC53D", "#DCECCB",
    "#B7791F", "#5B8E7D", "#8A9A5B", "#C9A227"
];

/** Nutrient row mapping used when rendering the Fertilizer Plan table */
const FERTILIZER_ROWS = [
    { label: "Nitrogen (N)", soilKey: "N", doseKey: "N", needKey: "N" },
    { label: "Phosphorus (P₂O₅)", soilKey: "P", doseKey: "P2O5", needKey: "P2O5" },
    { label: "Potassium (K₂O)", soilKey: "K", doseKey: "K2O", needKey: "K2O" }
];

/** Active Chart.js instances keyed by canvas ID so redraws destroy old charts */
const activeChartInstances = {};

/** In-memory caches to avoid redundant /crops and /states network calls */
let cachedCropsList = null;
let cachedStatesList = null;


// ============================================================================
// 2. UTILITY & UI HELPER FUNCTIONS
// ============================================================================

/** Selects the first DOM element matching `selector` within `root`. */
function getElement(selector, root = document) {
    return root.querySelector(selector);
}

/** Selects all DOM elements matching `selector` within `root` as an Array. */
function getAllElements(selector, root = document) {
    return Array.from(root.querySelectorAll(selector));
}

/** Capitalizes the first character of a string (e.g. "rice" -> "Rice"). */
function capitalizeFirstLetter(str) {
    if (!str) return "";
    return str.charAt(0).toUpperCase() + str.slice(1);
}

/** Escapes HTML special characters to prevent XSS and broken markup. */
function escapeHtml(text) {
    return String(text ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}
window.escapeHtml = escapeHtml;

/** Formats nullable numbers with a fallback dash. */
function formatValue(value, fallback = "–") {
    return value === null || value === undefined ? fallback : value;
}

/** Formats a number as Indian Rupees (e.g. "₹2,369"). */
function formatRupees(amount) {
    if (isNaN(amount) || amount === null) return "₹0";
    return "₹" + Math.round(amount).toLocaleString("en-IN");
}

/** Maps prediction verdicts/status codes to badge color keys ('ok', 'low', 'out'). */
function getStatusBadgeClass(statusOrVerdict) {
    const code = String(statusOrVerdict || "").toUpperCase();
    if (["SUITABLE", "OK", "FAVOURABLE"].includes(code)) return "ok";
    if (["OUT_OF_RANGE", "NOT_SUITABLE", "HIGH_WATER_RISK"].includes(code)) return "out";
    return "low";
}

/** Displays a temporary toast message in the bottom-right toast container. */
function showToast(message, type = "ok") {
    const toastContainer = getElement("#toasts");
    if (!toastContainer) return;

    const toastElement = document.createElement("div");
    toastElement.className = "toast " + (type === "error" ? "error" : "");
    toastElement.setAttribute("role", "status");
    toastElement.textContent = message;

    toastContainer.appendChild(toastElement);
    setTimeout(() => toastElement.remove(), 4200);
}

/**
 * Calls a FastAPI endpoint (GET when requestBody is null, POST JSON otherwise)
 * and throws a readable Error message if the request fails.
 */
async function fetchApi(url, requestBody = null, method = null) {
    let response;
    try {
        const httpMethod = method || (requestBody ? "POST" : "GET");
        const fetchOptions = { method: httpMethod };
        if (requestBody !== null) {
            fetchOptions.headers = { "Content-Type": "application/json" };
            fetchOptions.body = JSON.stringify(requestBody);
        }

        response = await fetch(url, fetchOptions);
    } catch {
        throw new Error("Cannot reach the server. Please check your network connection.");
    }

    const jsonResponse = await response.json().catch(() => ({}));

    if (!response.ok) {
        let errorMessage = jsonResponse.detail;
        if (Array.isArray(errorMessage)) {
            errorMessage = errorMessage
                .map(err => `${(err.loc || []).slice(-1)[0]}: ${err.msg}`)
                .join("; ");
        }
        throw new Error(errorMessage || `Request failed with status ${response.status}`);
    }

    return jsonResponse;
}

/** Renders or replaces a responsive Chart.js chart on the given canvas ID. */
function renderChart(canvasId, chartConfig) {
    const canvasElement = document.getElementById(canvasId);
    if (!canvasElement) return;

    if (activeChartInstances[canvasId]) {
        activeChartInstances[canvasId].destroy();
    }

    chartConfig.options = Object.assign(
        { responsive: true, maintainAspectRatio: false },
        chartConfig.options || {}
    );

    activeChartInstances[canvasId] = new Chart(canvasElement, chartConfig);
}

/**
 * Runs an async submit handler while managing button spinner/disabled state
 * and displaying any thrown error in toast + target container.
 */
async function executeWithLoadingState(submitButton, asyncAction, errorContainerSelector = "#result") {
    if (!submitButton) {
        await asyncAction();
        return;
    }

    submitButton.classList.add("loading");
    submitButton.disabled = true;

    try {
        await asyncAction();
    } catch (error) {
        showToast(error.message, "error");
        const resultContainer = errorContainerSelector ? getElement(errorContainerSelector) : null;
        if (resultContainer) {
            resultContainer.innerHTML = `
                <div class="alert bad">
                    <b>Something went wrong:</b> ${escapeHtml(error.message)}
                </div>
            `;
        }
    } finally {
        submitButton.classList.remove("loading");
        submitButton.disabled = false;
    }
}

/** Renders a styled status badge span. */
function renderBadge(status, text = null) {
    const normalizedStatus = String(status).toLowerCase();
    const displayText = text || String(status).replace("_", " ");
    return `<span class="badge b-${normalizedStatus}">${displayText}</span>`;
}

/** Renders a centered empty/loading state block with a FontAwesome icon. */
function renderEmptyPlaceholder(iconClass, messageText) {
    return `<div class="empty"><i class="fa-solid ${iconClass}"></i>${messageText}</div>`;
}

/** Reads previously saved form field values from localStorage ("ca_last"). */
function getLastSavedFormValues() {
    try {
        return JSON.parse(localStorage.getItem("ca_last")) || {};
    } catch {
        return {};
    }
}

/** Merges and saves latest form field values into localStorage ("ca_last"). */
function saveFormValues(values) {
    try {
        localStorage.setItem("ca_last", JSON.stringify({ ...getLastSavedFormValues(), ...values }));
    } catch (e) {
        console.warn("Could not save to localStorage", e);
    }
}


// ============================================================================
// 3. SHARED DATA LOADERS, FORM READERS & AUTOCOMPLETE
// ============================================================================

/** Fetches and caches the full crop catalog from /crops. */
async function getCropsList() {
    if (!cachedCropsList) {
        cachedCropsList = await fetchApi("/crops");
    }
    return cachedCropsList;
}

/** Fetches and caches the Indian States/UTs list from /states. */
async function getStatesList() {
    if (!cachedStatesList) {
        const response = await fetchApi("/states");
        cachedStatesList = response.states || [];
    }
    return cachedStatesList;
}

/** Populates a <select> dropdown with crops from /crops. */
async function populateCropDropdown(selectElement, includeBlankOption = false) {
    if (!selectElement) return;
    const crops = await getCropsList();
    const optionsHtml = crops.map(item => `<option value="${item.crop}">${capitalizeFirstLetter(item.crop)}</option>`).join("");
    selectElement.innerHTML = (includeBlankOption ? `<option value="">Select crop…</option>` : "") + optionsHtml;
}

/** Populates a <select> dropdown with Indian States from /states. */
async function populateStateDropdown(selectElement, blankLabel = "All India") {
    if (!selectElement) return;
    let statesList = [];

    try {
        statesList = await getStatesList();
    } catch {
        showToast("Could not load states list", "error");
    }

    const optionsHtml = statesList.map(stateName => `<option>${stateName}</option>`).join("");
    selectElement.innerHTML = `<option value="">${blankLabel}</option>` + optionsHtml;
}

/** Validates numeric inputs for `featureKeys` against FIELD_DEFINITIONS and saves them. */
function readFormFeatures(featureKeys, prefix = "f-") {
    const extractedValues = {};
    let hasValidationErrors = false;

    featureKeys.forEach(key => {
        const inputElement = getElement("#" + prefix + key);
        const errorElement = getElement("#e-" + prefix + key);
        const definition = FIELD_DEFINITIONS[key];

        if (!inputElement) return;

        const numericValue = parseFloat(inputElement.value);
        const isOutOfRange = isNaN(numericValue) || numericValue < definition.min || numericValue > definition.max;

        inputElement.classList.toggle("bad", isOutOfRange);
        if (errorElement) {
            errorElement.textContent = isOutOfRange ? `Enter between ${definition.min} and ${definition.max}` : "";
        }
        if (isOutOfRange) hasValidationErrors = true;

        extractedValues[key] = numericValue;
    });

    if (hasValidationErrors) {
        throw new Error("Please correct the highlighted fields with valid ranges.");
    }

    saveFormValues(extractedValues);
    return extractedValues;
}

/** Restores saved numeric input values from localStorage into matching form fields. */
function restoreFieldInputs(featureKeys, prefix = "f-") {
    const saved = getLastSavedFormValues();
    featureKeys.forEach(key => {
        const inputElement = getElement("#" + prefix + key);
        if (inputElement && saved[key] !== undefined) {
            inputElement.value = saved[key];
        }
    });
}

/**
 * Shared accessible dropdown autocomplete binder for an input + <ul class="ac-list">.
 * Handles input filtering, focus/click opening, mousedown selection, keyboard navigation, and outside clicks.
 */
function bindAutocompleteList({ inputEl, listEl, iconClass, iconColor = "var(--fresh)", getItems, onSelect, limit = 10, filterItems = true }) {
    if (!inputEl || !listEl) return { hide: () => {}, render: () => {}, open: () => {} };
    let activeIndex = -1;

    const hide = () => {
        listEl.hidden = true;
        listEl.innerHTML = "";
        activeIndex = -1;
        inputEl.setAttribute("aria-expanded", "false");
    };

    const showStatusItem = text => {
        listEl.innerHTML = `<li class="ac-item" data-value="none" style="color:var(--muted);cursor:default">${escapeHtml(text)}</li>`;
        listEl.hidden = false;
        inputEl.setAttribute("aria-expanded", "true");
    };

    const render = items => {
        activeIndex = -1;
        if (!items.length) return hide();
        listEl.innerHTML = items.map((item, idx) => {
            const value = typeof item === "string" ? item : item.value;
            const label = typeof item === "string" ? item : item.label;
            const badgeHtml = typeof item === "string" ? "" : (item.badgeHtml || "");
            return `
                <li class="ac-item" role="option" data-value="${escapeHtml(value)}" data-index="${idx}">
                    <span><i class="fa-solid ${iconClass}" style="color:${iconColor};margin-right:6px"></i>${escapeHtml(label)}</span>
                    ${badgeHtml}
                </li>
            `;
        }).join("");
        listEl.hidden = false;
        inputEl.setAttribute("aria-expanded", "true");
    };

    const openList = async (overrideQuery = null) => {
        const rawQuery = typeof overrideQuery === "string" ? overrideQuery : (inputEl.value || "").trim();
        const items = await getItems(showStatusItem, rawQuery);
        if (!items) return;
        if (!filterItems) {
            render(items.slice(0, limit));
            return;
        }
        const query = rawQuery.toLowerCase();
        const filtered = query ? items.filter(item => item.toLowerCase().includes(query)) : items;
        render(filtered.slice(0, limit));
    };

    ["input", "focus", "click"].forEach(evt => inputEl.addEventListener(evt, () => openList()));

    listEl.addEventListener("mousedown", event => {
        const item = event.target.closest(".ac-item");
        if (!item) return;
        event.preventDefault();
        const val = item.dataset.value;
        if (val && val !== "none") {
            hide();
            onSelect(val);
        }
    });

    inputEl.addEventListener("keydown", event => {
        if (listEl.hidden) return;
        const items = getAllElements(".ac-item", listEl);
        if (!items.length) return;

        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const delta = event.key === "ArrowDown" ? 1 : -1;
            activeIndex = (activeIndex + delta + items.length) % items.length;
            items.forEach((el, i) => el.classList.toggle("active", i === activeIndex));
        } else if (event.key === "Enter" && activeIndex >= 0) {
            event.preventDefault();
            const val = items[activeIndex].dataset.value;
            if (val && val !== "none") {
                hide();
                onSelect(val);
            }
        } else if (event.key === "Escape") {
            hide();
        }
    });

    document.addEventListener("click", event => {
        if (!event.target.closest(".city-ac")) hide();
    });

    return { hide, render, open: openList };
}

/**
 * Sets up paired State / UT and District autocomplete pickers for Recommendation and Land Suitability.
 * Returns helpers to hide suggestions, load districts, validate selection, and pre-fill values.
 */
function setupLocationAutocomplete({ stateInput, stateSuggestions, districtInput, districtSuggestions }) {
    let currentDistricts = [];

    // Fetches districts for the selected state from /districts
    async function loadDistricts(stateName) {
        if (!stateName) {
            currentDistricts = [];
            return [];
        }
        try {
            currentDistricts = await fetchApi(`/districts?state=${encodeURIComponent(stateName)}`);
            return currentDistricts;
        } catch {
            currentDistricts = [];
            return [];
        }
    }

    // Handles state selection and pre-loads its districts
    async function selectState(st) {
        if (!st) return;
        if (stateInput) stateInput.value = st;
        if (districtInput) {
            districtInput.value = "";
            districtInput.placeholder = `Loading districts for ${st}…`;
        }
        showToast(`Loading districts for ${st}…`);
        const dists = await loadDistricts(st);
        if (districtInput) {
            districtInput.placeholder = `Type or click to search District (e.g. Hyderabad)`;
            districtInput.focus();
            districtAc.render(dists.slice(0, 15));
        }
    }

    // Bind State autocomplete
    const stateAc = bindAutocompleteList({
        inputEl: stateInput,
        listEl: stateSuggestions,
        iconClass: "fa-location-dot",
        iconColor: "var(--fresh)",
        limit: 10,
        getItems: async () => {
            try {
                return await getStatesList();
            } catch {
                return [];
            }
        },
        onSelect: selectState
    });

    // Bind District autocomplete (depends on selected State)
    const districtAc = bindAutocompleteList({
        inputEl: districtInput,
        listEl: districtSuggestions,
        iconClass: "fa-map-pin",
        iconColor: "var(--forest)",
        limit: 15,
        getItems: async showStatusItem => {
            const st = (stateInput?.value || "").trim();
            if (!st) {
                showStatusItem("Please select a State / UT first");
                return null;
            }
            if (!currentDistricts.length) {
                showStatusItem("Loading districts…");
                await loadDistricts(st);
            }
            return currentDistricts;
        },
        onSelect: dst => {
            if (districtInput) districtInput.value = dst;
        }
    });

    return {
        hideAll: () => {
            stateAc.hide();
            districtAc.hide();
        },
        loadDistricts,
        // Verifies typed state and district match valid backend entries
        validateSelection: async ({ allowEmpty = false, requireDistrict = true } = {}) => {
            const typedState = (stateInput?.value || "").trim();
            const typedDistrict = (districtInput?.value || "").trim();

            if (allowEmpty && !typedState && !typedDistrict) {
                return { state: null, district: null };
            }

            const allStates = await getStatesList();
            const selectedState = allStates.find(s => s.toLowerCase() === typedState.toLowerCase());
            if (!selectedState) {
                throw new Error("Choose a State / UT from the suggestions.");
            }
            if (!typedDistrict && !requireDistrict) {
                if (stateInput) stateInput.value = selectedState;
                return { state: selectedState, district: null };
            }
            if (!currentDistricts.length || stateInput?.value !== selectedState) {
                await loadDistricts(selectedState);
            }
            const selectedDistrict = currentDistricts.find(d => d.toLowerCase() === typedDistrict.toLowerCase());
            if (!selectedDistrict) {
                throw new Error("Choose a complete District from the suggestions.");
            }
            if (stateInput) stateInput.value = selectedState;
            if (districtInput) districtInput.value = selectedDistrict;
            return { state: selectedState, district: selectedDistrict };
        },
        setStateAndDistrict: async (st, dst) => {
            if (stateInput) stateInput.value = st;
            await loadDistricts(st);
            if (districtInput) districtInput.value = dst;
        }
    };
}


// ============================================================================
// 4. PAGE CONTROLLER IMPLEMENTATIONS
// ============================================================================

const pageControllers = {};

// ----------------------------------------------------------------------------
// 4.1 Home Page: Loads crop count badge for the hero stats bar
// ----------------------------------------------------------------------------
pageControllers.index = async function () {
    try {
        const metadata = await fetchApi("/meta");
        const cropsElement = getElement("#h-crops");
        if (cropsElement) cropsElement.textContent = metadata.n_crops;
    } catch (e) {
        console.warn("Could not load homepage metadata", e);
    }
};

// ----------------------------------------------------------------------------
// 4.2 Dashboard Page: Static quick-tool links (no client hydration required)
// ----------------------------------------------------------------------------
pageControllers.dashboard = function () { };

// ----------------------------------------------------------------------------
// 4.3 Crop Recommendation Page: Soil + location submit, charts, and inline What-If
// ----------------------------------------------------------------------------
pageControllers.recommendation = async function () {
    const stateInput = getElement("#state");
    const stateSuggestions = getElement("#state-suggestions");
    const districtInput = getElement("#district");
    const districtSuggestions = getElement("#district-suggestions");
    const fillExampleBtn = getElement("#fill-example");
    const formElement = getElement("#predict-form");

    // Restore previously entered soil inputs and initialize location pickers
    restoreFieldInputs(["N", "P", "K", "ph"]);
    const locationPicker = setupLocationAutocomplete({
        stateInput,
        stateSuggestions,
        districtInput,
        districtSuggestions
    });

    // "Use example" button: loads sample Rice soil values and Hyderabad, Telangana
    if (fillExampleBtn) {
        fillExampleBtn.onclick = async function () {
            ["N", "P", "K", "ph"].forEach(key => {
                const input = getElement("#f-" + key);
                if (input) input.value = FIELD_DEFINITIONS[key].defaultValue;
            });
            await locationPicker.setStateAndDistrict("Telangana", "Hyderabad");
            showToast("Example values loaded (Rice in Hyderabad, Telangana)");
        };
    }

    // "Recommend crop" submit: validates inputs, calls /predict, renders results + What-If trigger
    formElement.onsubmit = function (event) {
        event.preventDefault();
        locationPicker.hideAll();
        const submitButton = getElement("#go");

        executeWithLoadingState(submitButton, async function () {
            const wiWrapper = getElement("#what-if-wrapper");
            if (wiWrapper) wiWrapper.hidden = true;

            const location = await locationPicker.validateSelection();
            const conditionsPayload = readFormFeatures(["N", "P", "K", "ph"]);
            conditionsPayload.location = { state: location.state, district: location.district };

            const predictionResult = await fetchApi("/predict", conditionsPayload);
            const weather = predictionResult.weather || {};
            const baseConditions = {
                N: conditionsPayload.N,
                P: conditionsPayload.P,
                K: conditionsPayload.K,
                ph: conditionsPayload.ph,
                temperature: Number(weather.temperature ?? FIELD_DEFINITIONS.temperature.defaultValue),
                humidity: Number(weather.humidity ?? FIELD_DEFINITIONS.humidity.defaultValue),
                rainfall: Number(weather.rainfall ?? FIELD_DEFINITIONS.rainfall.defaultValue),
                state: location.state
            };

            displayRecommendationResult(predictionResult, baseConditions);
            setupSaveAdvisory(conditionsPayload, predictionResult);
            getElement("#result").scrollIntoView({ behavior: "smooth", block: "start" });
        });
    };
};

/**
 * Renders the Crop Recommendation result cards (weather, crop card, groundwater + water risk,
 * top-3 and explanation charts, and diagnostics) and initializes the inline What-If panel.
 */
function displayRecommendationResult(result, baseConditions = null) {
    const status = result.status;
    let htmlContent = "";

    // Block A: Automatic weather summary fetched for the chosen district
    if (result.weather && result.location) {
        htmlContent += `
            <div class="panel">
                <h3><i class="fa-solid fa-cloud-sun"></i> Weather used for ${result.location.district}, ${result.location.state}</h3>
                <div class="kv">
                    <div><b>${result.weather.temperature.toFixed(1)}°C</b><span>Current temperature</span></div>
                    <div><b>${result.weather.humidity.toFixed(0)}%</b><span>Current humidity</span></div>
                    <div><b>${result.weather.annual_rainfall ? result.weather.annual_rainfall.toFixed(1) : result.weather.rainfall.toFixed(1)} mm</b><span>Annual rainfall (365 days)</span></div>
                    <div><b>${(result.weather.seasonal_rainfall || result.weather.rainfall).toFixed(1)} mm</b><span>Seasonal rainfall</span></div>
                </div>
            </div>
        `;
    }

    // Block B1: Out-of-distribution alert when inputs lie outside the training envelope
    if (status === "OUT_OF_RANGE") {
        htmlContent += `
            <div class="alert bad">
                <b><i class="fa-solid fa-triangle-exclamation"></i> Out of range – no crop recommended.</b>
                <p>These values are unlike anything the model was trained on, so any ML recommendation would be unreliable.</p>
                <ul>
                    ${result.reasons.map(r => `<li>${r}</li>`).join("")}
                </ul>
            </div>
        `;
    }
    // Block B2: Recommended crop, schemes link, groundwater monitoring, and chart placeholders
    else {
        const topCrop = result.top_k[0];
        const displayScore = result.suitability_score !== undefined ? result.suitability_score : Math.round(topCrop.probability * 100);
        const displayVerdict = result.verdict || (status === "OK" ? "SUITABLE" : "MARGINAL");
        const statusBadgeClass = getStatusBadgeClass(displayVerdict);

        htmlContent += `
            <div class="result-top">
                <span class="badge b-${statusBadgeClass}">${displayVerdict.replace("_", " ")}</span>
                <div style="margin-top:8px;opacity:.85">Recommended crop</div>
                <h2>${capitalizeFirstLetter(topCrop.crop)}</h2>
                <div class="meter">
                    <i style="width:${displayScore}%"></i>
                </div>
                <div style="margin-top:8px;font-size:1.05rem">
                    Land Suitability <b>${displayScore}%</b> · Confidence <b>${result.confidence_label}</b>
                </div>
                ${result.schemes && result.schemes.length > 0 ? `
                    <div style="margin-top:14px">
                        <a class="btn sm" href="/government-schemes?crop=${encodeURIComponent(topCrop.crop)}&state=${encodeURIComponent(result.location?.state || '')}&district=${encodeURIComponent(result.location?.district || '')}" target="_blank" style="cursor:pointer;background:var(--fresh);color:#fff;text-decoration:none">
                            <i class="fa-solid fa-building-columns"></i> View Government Schemes (${result.schemes.length}) <i class="fa-solid fa-arrow-up-right-from-square" style="font-size:0.8em;margin-left:4px"></i>
                        </a>
                    </div>
                ` : ""}
            </div>
        `;

        if (result.reasons && result.reasons.length > 0) {
            htmlContent += `
                <div class="alert">
                    <b>Why confidence is not high:</b>
                    <ul>
                        ${result.reasons.map(reason => `<li>${reason}</li>`).join("")}
                    </ul>
                    <div>Consider the top 3 options below as a shortlist.</div>
                </div>
            `;
        }

        // Groundwater Monitoring panel including integrated water-risk badge & summary
        if (result.groundwater?.available) {
            const groundwater = result.groundwater;
            const outlook = result.water_outlook;
            const signalHtml = outlook?.available
                ? `<p>${renderBadge(getStatusBadgeClass(outlook.signal), outlook.signal.replace(/_/g, " "))} ${escapeHtml(outlook.reason)}</p>`
                : "";

            htmlContent += `
                <div class="panel">
                    <h3><i class="fa-solid fa-water"></i> Groundwater Monitoring</h3>
                    ${signalHtml}
                    <div class="kv">
                        <div><b>${groundwater.median_dtwl_mbgl.toFixed(2)} mbgl</b><span>Median depth to water level</span></div>
                        <div><b>${groundwater.monitoring_wells}</b><span>Monitored wells</span></div>
                        <div><b>${groundwater.minimum_dtwl_mbgl.toFixed(2)}–${groundwater.maximum_dtwl_mbgl.toFixed(2)} mbgl</b><span>Observed range</span></div>
                        <div><b>${escapeHtml(groundwater.evidence)}</b><span>Monitoring evidence</span></div>
                    </div>
                    <p><b>${escapeHtml(groundwater.condition)} depth:</b> water was measured this far below ground at the monitored wells.</p>
                    <p class="note">Source: ${escapeHtml(groundwater.source)}. Observations dated ${escapeHtml(groundwater.observation_date)}.${groundwater.match_method !== "Exact" ? ` District matched as ${escapeHtml(groundwater.matched_district)} (${escapeHtml(groundwater.match_method.toLowerCase())}).` : ""} ${escapeHtml(groundwater.note)}</p>
                </div>
            `;
        } else if (result.groundwater) {
            htmlContent += `<div class="alert"><b><i class="fa-solid fa-water"></i> Groundwater monitoring unavailable.</b> ${escapeHtml(result.groundwater.message || "No monitoring data found.")}</div>`;
        }

        htmlContent += `
            <div class="panel">
                <h3><i class="fa-solid fa-ranking-star"></i> Top 3 Recommended Crops</h3>
                <div class="chart-box" style="height:200px">
                    <canvas id="c-top"></canvas>
                </div>
            </div>
            <div class="panel">
                <h3><i class="fa-solid fa-magnifying-glass-chart"></i> What Drove This Prediction</h3>
                <div class="chart-box" style="height:260px">
                    <canvas id="c-exp"></canvas>
                </div>
                <div class="note">
                    Positive values push towards ${capitalizeFirstLetter(topCrop.crop)}. Feature effect estimated via model-agnostic random permutation occlusion.
                </div>
            </div>
        `;
    }

    // Block C: Model reliability, margin, stability, and OOD diagnostics
    htmlContent += `
        <div class="kv">
            <div>
                <b>${result.normalized_entropy ?? "–"}</b>
                <span>Normalised entropy (0 sure – 1 unsure)</span>
            </div>
            <div>
                <b>${result.margin !== undefined && result.margin !== null ? (result.margin * 100).toFixed(1) + "%" : "–"}</b>
                <span>Top-2 probability margin</span>
            </div>
            <div>
                <b>${result.stability_change_rate !== undefined && result.stability_change_rate !== null ? (result.stability_change_rate * 100).toFixed(0) + "%" : "–"}</b>
                <span>Changed in ${result.stability_runs ?? 20} noisy re-runs</span>
            </div>
            <div>
                <b>${result.out_of_range_check?.distance ?? "–"}</b>
                <span>Unusualness (limit ${result.out_of_range_check?.threshold ?? "–"})</span>
            </div>
        </div>
        <p class="note">${result.note} Out-of-range detection is statistical (Mahalanobis distance vs 99th percentile).</p>
    `;

    getElement("#result").innerHTML = htmlContent;

    // Reveal the What-If Analysis button below "Recommend crop"
    if (baseConditions) {
        setupInlineWhatIf(baseConditions, result);
    }

    // Block D: Draw Top-3 Suitability and Feature Attribution charts
    if (status !== "OUT_OF_RANGE") {
        if (Array.isArray(result.top_k)) {
            renderChart("c-top", {
                type: "bar",
                data: {
                    labels: result.top_k.map(item => capitalizeFirstLetter(item.crop)),
                    datasets: [{
                        data: result.top_k.map(item => item.suitability !== undefined ? item.suitability : Math.round(item.probability * 100)),
                        backgroundColor: CHART_COLORS
                    }]
                },
                options: {
                    indexAxis: "y",
                    plugins: { legend: { display: false } },
                    scales: { x: { max: 100, title: { display: true, text: "Land Suitability (%)" } } }
                }
            });
        }

        if (Array.isArray(result.explanation)) {
            renderChart("c-exp", {
                type: "bar",
                data: {
                    labels: result.explanation.map(item => `${item.feature} = ${item.value}`),
                    datasets: [{
                        data: result.explanation.map(item => item.effect),
                        backgroundColor: result.explanation.map(item => item.effect >= 0 ? "#4C956C" : "#B3392F")
                    }]
                },
                options: { indexAxis: "y", plugins: { legend: { display: false } } }
            });
        }
    }
}

// ----------------------------------------------------------------------------
// 4.4 Ideal Conditions Explorer & Shared Range Renderer
// ----------------------------------------------------------------------------

/**
 * Renders tags, ideal/acceptable range table, and reference economics for a crop.
 * Shared by Ideal Conditions Explorer and the Crop Rotation expandable panel.
 */
function renderIdealConditionsDetailsHtml(c) {
    return `
        <div class="tags">
            ${c.seasons ? `<span>${escapeHtml(c.seasons)}</span>` : ""}
            ${c.family ? `<span>${escapeHtml(c.family)}</span>` : ""}
            ${c.soil ? `<span>${escapeHtml(c.soil)}</span>` : ""}
        </div>
        <table class="rng">
            <tr><th>Feature</th><th>Ideal</th><th>Acceptable</th></tr>
            ${Object.entries(c.ranges || {}).map(([feat, rng]) => `
                <tr>
                    <td>${FIELD_DEFINITIONS[feat] ? FIELD_DEFINITIONS[feat].label.replace(/ \(.*/, "") : escapeHtml(feat)}</td>
                    <td>${rng.ideal[0]}–${rng.ideal[1]}</td>
                    <td>${rng.acceptable[0]}–${rng.acceptable[1]}</td>
                </tr>
            `).join("")}
        </table>
        <div class="note">
            Ref. price ${formatRupees(c.ref_price)}/q · yield ${c.yield_q_ha} q/ha · cost ${formatRupees(c.cost_ha)}/ha · N-P₂O₅-K₂O ${c.N}-${c.P2O5}-${c.K2O} kg/ha
        </div>
    `;
}

/** Loads all 22 crops' agronomic details and filters cards by search query and season. */
pageControllers.ideal_conditions = async function () {
    const searchInput = getElement("#q");
    const seasonFilter = getElement("#season");
    const cardsContainer = getElement("#cards");

    const baseCrops = await getCropsList();
    const detailedCrops = await Promise.all(baseCrops.map(c => fetchApi("/crops/" + c.crop)));

    function renderFilteredCards() {
        const query = searchInput.value.toLowerCase().trim();
        const selectedSeason = seasonFilter.value;

        const filtered = detailedCrops.filter(c =>
            c.crop.toLowerCase().includes(query) && (!selectedSeason || c.seasons.includes(selectedSeason))
        );

        if (filtered.length === 0) {
            cardsContainer.innerHTML = renderEmptyPlaceholder("fa-leaf", "No crops match your filter.");
            return;
        }

        cardsContainer.innerHTML = filtered.map(c => `
            <div class="card crop-card">
                <h3>${capitalizeFirstLetter(c.crop)} <span class="badge b-ideal">${c.duration_days} days</span></h3>
                ${renderIdealConditionsDetailsHtml(c)}
            </div>
        `).join("");
    }

    searchInput.oninput = renderFilteredCards;
    seasonFilter.onchange = renderFilteredCards;
    renderFilteredCards();
};

// ----------------------------------------------------------------------------
// 4.5 Land Suitability Checker (with Integrated Fertilizer Plan)
// ----------------------------------------------------------------------------

/** Renders the Fertilizer Plan panel (Urea/DAP/MOP totals, nutrient table, schedule, sponsors). */
function renderFertilizerPlanHtml(result, switchActionHtml = "") {
    const quantities = result.quantity;
    const soilBadge = level => level === "LOW" ? "low" : level === "HIGH" ? "ideal" : "medium";

    return `
        <div class="panel">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
                <h3 style="margin:0"><i class="fa-solid fa-flask"></i> Fertilizer Plan for ${capitalizeFirstLetter(result.crop)}</h3>
                ${switchActionHtml}
            </div>
            <div class="kv">
                <div><b>${Math.round(quantities.urea_kg)} kg</b><span>Total Urea</span></div>
                <div><b>${Math.round(quantities.dap_kg)} kg</b><span>Total DAP</span></div>
                <div><b>${Math.round(quantities.mop_kg)} kg</b><span>Total MOP</span></div>
                <div><b>${formatRupees(result.estimated_cost_inr)}</b><span>Estimated Fertilizer Cost</span></div>
            </div>

            <div class="tw" style="margin-top:14px">
                <table>
                    <tr><th>Nutrient</th><th>Soil Class</th><th>Crop Dose</th><th>Adjusted Need</th></tr>
                    ${FERTILIZER_ROWS.map(row => `
                        <tr>
                            <td>${row.label}</td>
                            <td>${renderBadge(soilBadge(result.soil_class[row.soilKey]), result.soil_class[row.soilKey])}</td>
                            <td>${result.recommended_dose_kg_ha[row.doseKey]} kg/ha</td>
                            <td>${result.nutrient_need_kg_ha[row.needKey]} kg/ha (${result.adjustment[row.soilKey]})</td>
                        </tr>
                    `).join("")}
                </table>
            </div>

            <div style="margin-top:14px">
                <p><b>Application Schedule (for ${result.area_ha} ha):</b></p>
                <p><b>Basal Dressing (at sowing):</b> ${result.basal.urea_kg} kg Urea + ${result.basal.dap_kg} kg DAP + ${result.basal.mop_kg} kg MOP</p>
                ${result.top_dressing.map(split => `<p><b>Top-Dressing:</b> ${split.urea_kg} kg Urea (${split.when})</p>`).join("")}
            </div>

            <div class="sponsor">
                <span class="badge b-low">SPONSORED</span>
                ${result.sponsored.items.map(item => `<p style="margin:6px 0"><b>${item.name}</b> – ${item.product}</p>`).join("")}
                <div class="note">${result.sponsored.note}</div>
            </div>

            <div class="note">
                <b>Calculations & Assumptions:</b>
                <ul>
                    ${result.assumptions.map(a => `<li>${a}</li>`).join("")}
                </ul>
            </div>
        </div>
    `;
}

/** Handles Land Suitability form submission, suitability breakdown, ML opinion, and Fertilizer Plan. */
pageControllers.land_check = async function () {
    const cropSelect = getElement("#crop");
    const areaInput = getElement("#area");
    const formElement = getElement("#form");
    const stateInput = getElement("#state");
    const stateSuggestions = getElement("#state-suggestions");
    const districtInput = getElement("#district");
    const districtSuggestions = getElement("#district-suggestions");

    await populateCropDropdown(cropSelect, false);
    restoreFieldInputs(["N", "P", "K", "ph"]);

    const locationPicker = setupLocationAutocomplete({
        stateInput,
        stateSuggestions,
        districtInput,
        districtSuggestions
    });

    formElement.onsubmit = function (event) {
        event.preventDefault();
        locationPicker.hideAll();
        const submitButton = getElement("#go");

        executeWithLoadingState(submitButton, async function () {
            const location = await locationPicker.validateSelection();
            const soilNutrients = readFormFeatures(["N", "P", "K", "ph"]);
            const areaValue = areaInput ? parseFloat(areaInput.value) : 1;
            if (!(areaValue > 0)) {
                throw new Error("Land area must be greater than 0");
            }

            // 1. Evaluate crop land suitability and live district weather via /land-check
            const result = await fetchApi("/land-check", {
                crop: cropSelect.value,
                N: soilNutrients.N,
                P: soilNutrients.P,
                K: soilNutrients.K,
                ph: soilNutrients.ph,
                location: { state: location.state, district: location.district }
            });

            // 2. Fetch Fertilizer Plan for the ML recommended crop (falling back to selected crop if OOD)
            const recommendedCrop = result.ml && result.ml.status !== "OUT_OF_RANGE" && result.ml.predicted_crop
                ? result.ml.predicted_crop
                : null;
            const defaultPlanCrop = recommendedCrop || result.crop;

            const fertilizerResult = await fetchApi("/fertilizer", {
                crop: defaultPlanCrop,
                N: soilNutrients.N,
                P: soilNutrients.P,
                K: soilNutrients.K,
                area_ha: areaValue
            });

            // Builds a toggle button when selected crop and ML recommended crop differ
            function buildSwitchButtonHtml(activeCrop) {
                if (!recommendedCrop || recommendedCrop === result.crop) return "";
                const targetCrop = activeCrop === recommendedCrop ? result.crop : recommendedCrop;
                const label = activeCrop === recommendedCrop
                    ? `Show plan for selected crop (${capitalizeFirstLetter(result.crop)})`
                    : `Show plan for recommended crop (${capitalizeFirstLetter(recommendedCrop)})`;
                return `<button type="button" class="btn ghost sm" id="switch-fert-crop" data-target-crop="${escapeHtml(targetCrop)}"><i class="fa-solid fa-repeat"></i> ${label}</button>`;
            }

            // 3. Render Weather, Suitability Gauge, Feature Ranges Table, Fertilizer Plan, and ML Opinion
            getElement("#result").innerHTML = `
                ${result.weather ? `
                    <div class="weather-box" style="margin-bottom:16px">
                        <div class="weather-head">
                            <span class="city-name"><i class="fa-solid fa-location-dot"></i> Weather for ${escapeHtml(result.location?.district || '')}, ${escapeHtml(result.location?.state || '')}</span>
                            <span class="badge b-ok"><i class="fa-solid fa-cloud-sun"></i> Live Weather</span>
                        </div>
                        <div class="weather-metrics">
                            <div class="metric">
                                <span class="metric-val">${result.weather.temperature}°C</span>
                                <span class="metric-lbl"><i class="fa-solid fa-temperature-half"></i> Temperature</span>
                            </div>
                            <div class="metric">
                                <span class="metric-val">${result.weather.humidity}%</span>
                                <span class="metric-lbl"><i class="fa-solid fa-droplet"></i> Humidity</span>
                            </div>
                            <div class="metric">
                                <span class="metric-val">${result.weather.rainfall} mm</span>
                                <span class="metric-lbl"><i class="fa-solid fa-cloud-rain"></i> Rainfall</span>
                            </div>
                        </div>
                    </div>
                ` : ""}

                <div class="panel" style="text-align:center">
                    <div class="gauge" style="--p:${result.score}">
                        <span>${result.score}%</span>
                    </div>
                    <p style="margin:12px 0 0">Suitability score for <b>${capitalizeFirstLetter(result.crop)}</b></p>
                    ${renderBadge(result.verdict)}
                </div>

                <div class="panel tw">
                    <table>
                        <tr><th>Feature</th><th>Your Land / Climate Value</th><th>Ideal Range</th><th>Status</th></tr>
                        ${result.features.map(f => `
                            <tr>
                                <td>${FIELD_DEFINITIONS[f.feature] ? FIELD_DEFINITIONS[f.feature].label : f.feature}</td>
                                <td>${f.value}</td>
                                <td>${f.ideal.join(" – ")}</td>
                                <td>${renderBadge(f.status)}</td>
                            </tr>
                        `).join("")}
                    </table>
                </div>

                <div id="land-fertilizer-plan">
                    ${renderFertilizerPlanHtml(fertilizerResult, buildSwitchButtonHtml(defaultPlanCrop))}
                </div>

                <div class="panel">
                    <h3><i class="fa-solid fa-brain"></i> Machine Learning Opinion</h3>
                    ${result.ml.status === "OUT_OF_RANGE"
                    ? `<div class="alert bad">Inputs are out of the model's range – no ML opinion available.</div>`
                    : `
                            <p>
                                Model's top recommendation for this land: <b>${capitalizeFirstLetter(result.ml.predicted_crop)}</b> 
                                (${renderBadge(getStatusBadgeClass(result.ml.predicted_crop_verdict || "SUITABLE"), result.ml.predicted_crop_verdict || "SUITABLE")} · <b>${result.ml.predicted_crop_suitability}% suitability</b>).
                            </p>
                            <p>
                                Suitability score for <b>${capitalizeFirstLetter(result.crop)}</b>: 
                                <b>${result.score}%</b> (${renderBadge(getStatusBadgeClass(result.verdict), result.verdict)}).
                            </p>
                        `
                }
                    <div class="note">${result.note}</div>
                </div>
            `;

            // 4. Bind in-place Fertilizer Plan crop switching
            function bindSwitchFertCrop() {
                const switchBtn = getElement("#switch-fert-crop");
                if (!switchBtn) return;
                switchBtn.onclick = function () {
                    const targetCrop = switchBtn.dataset.targetCrop;
                    executeWithLoadingState(switchBtn, async function () {
                        const updatedFert = await fetchApi("/fertilizer", {
                            crop: targetCrop,
                            N: soilNutrients.N,
                            P: soilNutrients.P,
                            K: soilNutrients.K,
                            area_ha: areaValue
                        });
                        const fertContainer = getElement("#land-fertilizer-plan");
                        if (fertContainer) {
                            fertContainer.innerHTML = renderFertilizerPlanHtml(updatedFert, buildSwitchButtonHtml(targetCrop));
                            bindSwitchFertCrop();
                        }
                    }, "#land-fertilizer-plan");
                };
            }
            bindSwitchFertCrop();

            getElement("#result").scrollIntoView({ behavior: "smooth", block: "start" });
        });
    };
};

// ----------------------------------------------------------------------------
// 4.6 Profit Estimation (with Integrated Live Market Prices)
// ----------------------------------------------------------------------------
pageControllers.profit = async function () {
    const cropSelect = getElement("#crop");
    const stateInput = getElement("#state");
    const stateToggleBtn = getElement("#state-toggle");
    const stateSuggestions = getElement("#state-suggestions");
    const areaInput = getElement("#area");
    const yieldInput = getElement("#yld");
    const costInput = getElement("#cost");
    const formElement = getElement("#form");
    const liveStatesByCrop = {};

    await populateCropDropdown(cropSelect, false);

    // Loads and caches the list of states currently returning live Agmarknet records for a crop
    async function loadLiveStatesForCrop(crop) {
        if (!crop) return [];
        if (liveStatesByCrop[crop]) return liveStatesByCrop[crop];
        try {
            const marketResp = await fetchApi("/market/" + encodeURIComponent(crop));
            const uniqueStates = Array.from(
                new Set((marketResp.records || []).map(r => (r.state || "").trim()).filter(Boolean))
            ).sort((a, b) => a.localeCompare(b));
            liveStatesByCrop[crop] = uniqueStates;
            return uniqueStates;
        } catch {
            return [];
        }
    }

    // Searchable dropdown: shows only live-market states initially; typing searches all states (live + not live)
    const stateAc = bindAutocompleteList({
        inputEl: stateInput,
        listEl: stateSuggestions,
        iconClass: "fa-location-dot",
        iconColor: "var(--fresh)",
        limit: 20,
        filterItems: false,
        getItems: async (showStatusItem, rawQuery) => {
            const crop = cropSelect.value;
            if (!liveStatesByCrop[crop]) {
                showStatusItem("Loading live market states…");
            }
            const [liveStates, allStates] = await Promise.all([
                loadLiveStatesForCrop(crop),
                getStatesList().catch(() => [])
            ]);
            const liveSet = new Set(liveStates.map(s => s.toLowerCase()));
            const query = (rawQuery || "").trim().toLowerCase();

            // When not searching, display ONLY states that have live market prices
            if (!query) {
                if (!liveStates.length) {
                    showStatusItem(`No live market states for ${capitalizeFirstLetter(crop)} — type to search any state`);
                    return null;
                }
                return liveStates.map(st => ({
                    value: st,
                    label: st,
                    badgeHtml: `<span class="badge b-live">Live</span>`
                }));
            }

            // When typing a search query, search across ALL states (live first, then not-live reference states)
            const seen = new Set();
            const combined = [];
            [...liveStates, ...allStates].forEach(st => {
                const key = st.toLowerCase();
                if (!seen.has(key) && key.includes(query)) {
                    seen.add(key);
                    const hasLive = liveSet.has(key);
                    combined.push({
                        value: st,
                        label: st,
                        badgeHtml: hasLive
                            ? `<span class="badge b-live">Live</span>`
                            : `<span class="badge b-ref">Not live</span>`
                    });
                }
            });

            if (!combined.length) {
                showStatusItem("No matching states found");
                return null;
            }
            return combined;
        },
        onSelect: val => {
            if (stateInput) stateInput.value = val;
        }
    });

    if (stateToggleBtn) {
        stateToggleBtn.addEventListener("mousedown", event => event.preventDefault());
        stateToggleBtn.addEventListener("click", () => {
            if (!stateSuggestions.hidden) {
                stateAc.hide();
            } else {
                stateAc.open("");
                stateInput?.focus();
            }
        });
    }

    // Syncs Yield/Cost placeholders and preloads live-market states whenever selected crop changes
    async function handleCropChange() {
        const crop = cropSelect.value;
        const [cropDetails] = await Promise.all([
            fetchApi("/crops/" + crop),
            loadLiveStatesForCrop(crop)
        ]);
        yieldInput.placeholder = cropDetails.yield_q_ha;
        costInput.placeholder = cropDetails.cost_ha;
    }

    cropSelect.onchange = handleCropChange;
    await handleCropChange();

    // Fetches average live market price for crop/state and displays Current Market Price above Estimated Profit
    formElement.onsubmit = function (event) {
        event.preventDefault();
        stateAc.hide();
        const submitButton = getElement("#go");

        executeWithLoadingState(submitButton, async function () {
            const areaValue = parseFloat(areaInput.value);
            if (!(areaValue > 0)) {
                throw new Error("Area must be greater than 0 hectares.");
            }

            const typedState = (stateInput?.value || "").trim();
            let selectedState = null;
            if (typedState) {
                const [allStates, liveStates] = await Promise.all([
                    getStatesList().catch(() => []),
                    loadLiveStatesForCrop(cropSelect.value)
                ]);
                const candidates = [...liveStates, ...allStates];
                selectedState = candidates.find(s => s.toLowerCase() === typedState.toLowerCase()) || null;
                if (!selectedState) {
                    throw new Error("Choose a State / UT from the suggestions.");
                }
                if (stateInput) stateInput.value = selectedState;
            }

            const payload = {
                crop: cropSelect.value,
                area_ha: areaValue,
                state: selectedState
            };

            [
                ["yield_q_ha", yieldInput],
                ["cost_per_ha", costInput]
            ].forEach(([key, input]) => {
                const parsed = parseFloat(input.value);
                if (!isNaN(parsed)) payload[key] = parsed;
            });

            const result = await fetchApi("/profit", payload);
            const scenarios = result.scenarios;
            const marketData = result.market || {};
            const isLive = marketData.type === "live";
            const locationLabel = selectedState || "";
            const hasLiveRecords = isLive && Array.isArray(marketData.records) && marketData.records.length > 0;

            // 1. Current Market Price block (average across all prices in selected state, shown first)
            const marketHtml = `
                <div class="panel">
                    <div class="inl" style="justify-content:space-between">
                        <h3 style="margin:0"><i class="fa-solid fa-chart-line"></i> Current Market Price — ${escapeHtml(capitalizeFirstLetter(result.crop))}${locationLabel ? ` (${escapeHtml(locationLabel)})` : ""}</h3>
                        ${renderBadge(isLive ? "live" : "ref", isLive ? "LIVE STATE AVERAGE" : "REFERENCE PRICE (not live)")}
                    </div>
                    <div class="kv">
                        <div><b>${formatRupees(result.price_per_q)} / q</b><span>Average Market Price (${escapeHtml(result.price_source)})</span></div>
                        ${hasLiveRecords ? `<div><b>${marketData.records.length}</b><span>Mandi prices averaged</span></div>` : ""}
                    </div>
                    <p class="note" style="margin-top:0">
                        ${escapeHtml(marketData.message || "")}
                        ${marketData.retrieved_on ? ` · Retrieved: ${escapeHtml(marketData.retrieved_on)}` : ""}
                        ${marketData.latest_market_date ? ` · Latest: ${escapeHtml(marketData.latest_market_date)}` : ""}
                    </p>
                    ${hasLiveRecords ? `
                        <div class="chart-box" style="margin-top:12px"><canvas id="c-mk"></canvas></div>
                        <div class="tw" style="margin-top:14px">
                            <table>
                                <tr><th>State</th><th>District</th><th>Market (Mandi)</th><th>Arrival Date</th><th>Min</th><th>Max</th><th>Modal Price</th></tr>
                                ${marketData.records.map(rec => `
                                    <tr>
                                        <td>${escapeHtml(rec.state || "–")}</td>
                                        <td>${escapeHtml(rec.district || "–")}</td>
                                        <td>${escapeHtml(rec.market || "–")}</td>
                                        <td>${escapeHtml(rec.date || "–")}</td>
                                        <td>₹${rec.min}</td>
                                        <td>₹${rec.max}</td>
                                        <td><b>₹${rec.modal}</b></td>
                                    </tr>
                                `).join("")}
                            </table>
                            <div class="note">All prices in ₹ per quintal. Source: Agmarknet via data.gov.in.</div>
                        </div>
                    ` : ""}
                </div>
            `;

            // 2. Estimated Profit block (shown directly below Current Market Price)
            const typicalProfit = scenarios.typical?.profit ?? 0;
            const profitColor = typicalProfit < 0 ? "#B3392F" : "#12623a";
            const profitHtml = `
                <div class="panel">
                    <h3><i class="fa-solid fa-indian-rupee-sign"></i> Estimated Profit — ${escapeHtml(capitalizeFirstLetter(result.crop))} (${result.area_ha} ha)</h3>
                    <div class="kv">
                        <div><b style="color:${profitColor}">${formatRupees(typicalProfit)}</b><span>Estimated Net Profit (Typical)</span></div>
                        <div><b>${formatRupees(scenarios.typical?.revenue ?? 0)}</b><span>Expected Revenue (Typical)</span></div>
                        <div><b>${formatRupees(result.total_cost)}</b><span>Total Cultivation Cost</span></div>
                        <div><b>${result.break_even_yield_q_ha} q/ha · ${formatRupees(result.break_even_price_per_q)}/q</b><span>Break-even Yield &amp; Price</span></div>
                    </div>

                    <div class="tw" style="margin-top:14px">
                        <table>
                            <tr><th>Scenario</th><th>Yield (q/ha)</th><th>Total Yield (q)</th><th>Revenue</th><th>Estimated Net Profit</th></tr>
                            ${Object.entries(scenarios).map(([level, data]) => `
                                <tr>
                                    <td>${capitalizeFirstLetter(level)}</td>
                                    <td>${data.yield_q_ha}</td>
                                    <td>${data.total_yield_q}</td>
                                    <td>${formatRupees(data.revenue)}</td>
                                    <td><b style="color:${data.profit < 0 ? '#B3392F' : '#12623a'}">${formatRupees(data.profit)}</b></td>
                                </tr>
                            `).join("")}
                        </table>
                    </div>

                    <div class="chart-box" style="height:240px;margin-top:14px">
                        <canvas id="c-pf"></canvas>
                    </div>
                    <div class="note">${escapeHtml(result.note)}</div>
                </div>
            `;

            getElement("#result").innerHTML = marketHtml + profitHtml;

            if (hasLiveRecords) {
                const sampleRecords = marketData.records.slice(0, 15);
                renderChart("c-mk", {
                    type: "bar",
                    data: {
                        labels: sampleRecords.map(r => r.market),
                        datasets: [
                            { label: "Min Price", data: sampleRecords.map(r => r.min), backgroundColor: "#DCECCB" },
                            { label: "Modal (Typical)", data: sampleRecords.map(r => r.modal), backgroundColor: "#4C956C" },
                            { label: "Max Price", data: sampleRecords.map(r => r.max), backgroundColor: "#174D32" }
                        ]
                    },
                    options: { scales: { y: { title: { display: true, text: "₹ / quintal" } } } }
                });
            }

            renderChart("c-pf", {
                type: "bar",
                data: {
                    labels: Object.keys(scenarios).map(capitalizeFirstLetter),
                    datasets: [
                        { label: "Gross Revenue", data: Object.values(scenarios).map(s => s.revenue), backgroundColor: "#4C956C" },
                        { label: "Net Profit", data: Object.values(scenarios).map(s => s.profit), backgroundColor: "#174D32" }
                    ]
                },
                options: { scales: { y: { title: { display: true, text: "Indian Rupees (₹)" } } } }
            });

            getElement("#result").scrollIntoView({ behavior: "smooth", block: "start" });
        });
    };
};

// ----------------------------------------------------------------------------
// 4.8 Inline What-If Analysis & Feature Sweep (Merged into Crop Recommendation)
// ----------------------------------------------------------------------------

/**
 * Reveals the What-If Analysis button below "Recommend crop" and binds the
 * collapsible Changes comparison form (/what-if) and Sweep form (/what-if/sweep).
 */
function setupInlineWhatIf(baseConditions, normalPrediction = null) {
    const keys = Object.keys(FIELD_DEFINITIONS);
    const whatIfWrapper = getElement("#what-if-wrapper");
    const toggleBtn = getElement("#toggle-what-if");
    const whatIfSection = getElement("#what-if-section");
    const baseSummary = getElement("#wi-base-summary");
    const featureSelect = getElement("#sw-f");
    const changesContainer = getElement("#changes");
    const addChangeBtn = getElement("#add-change");
    const whatIfForm = getElement("#wi-form");
    const sweepForm = getElement("#sweep-form");
    const wiResult = getElement("#wi-result");
    const sweepResult = getElement("#sweep-result");

    if (!whatIfWrapper || !toggleBtn || !whatIfSection) return;

    // Formats crop name + suitability/probability score for comparison cards
    function formatComparisonCrop(cropObj) {
        if (!cropObj || !cropObj.crop) return "No recommendation (Out of range)";
        const score = cropObj.suitability_score !== undefined && cropObj.suitability_score !== null
            ? `${cropObj.suitability_score}% suitability`
            : `${(cropObj.top_k[0].probability * 100).toFixed(0)}%`;
        return `<b>${capitalizeFirstLetter(cropObj.crop)}</b> (${score})`;
    }

    // Renders a consistent verdict/status badge for Normal and What-If cards
    function renderComparisonBadge(cropObj) {
        if (!cropObj) return "";
        const label = (cropObj.verdict || cropObj.status || "").replace(/_/g, " ");
        return renderBadge(getStatusBadgeClass(cropObj.verdict || cropObj.status), label);
    }

    // Show the What-If toggle button while keeping Changes collapsed until clicked
    whatIfWrapper.hidden = false;
    whatIfSection.hidden = true;
    toggleBtn.setAttribute("aria-expanded", "false");
    changesContainer.innerHTML = "";
    if (sweepResult) sweepResult.innerHTML = "";
    if (wiResult) {
        wiResult.innerHTML = normalPrediction ? `
            <div class="grid g2" style="margin-top:12px">
                <div class="card">
                    <div class="note">Normal Prediction</div>
                    <h3>${formatComparisonCrop(normalPrediction)}</h3>
                    ${renderComparisonBadge(normalPrediction)}
                </div>
                <div class="card">
                    <div class="note">What-If Analysis Prediction</div>
                    <p class="note" style="margin:6px 0 0">Adjust values above and click <b>Compare</b> to see the comparison.</p>
                </div>
            </div>
        ` : "";
    }

    if (baseSummary) {
        baseSummary.textContent =
            `Base conditions (${baseConditions.state || "Selected location"}): N=${baseConditions.N}, P=${baseConditions.P}, K=${baseConditions.K}, ` +
            `pH=${baseConditions.ph}, Temp=${baseConditions.temperature.toFixed(1)}°C, ` +
            `Humidity=${baseConditions.humidity.toFixed(0)}%, Rainfall=${baseConditions.rainfall.toFixed(1)} mm`;
    }

    // Toggles visibility of the What-If Changes & Sweep box
    toggleBtn.onclick = function () {
        const isOpening = whatIfSection.hidden;
        whatIfSection.hidden = !isOpening;
        toggleBtn.setAttribute("aria-expanded", String(isOpening));
        if (isOpening) {
            whatIfSection.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
    };

    featureSelect.innerHTML = keys.map(k => `<option value="${k}">${FIELD_DEFINITIONS[k].label}</option>`).join("");

    // Appends a dynamic feature modification row (Feature, Mode, Value, Remove)
    function createChangeRow() {
        const row = document.createElement("div");
        row.className = "inl chg";
        row.style.marginBottom = "8px";

        row.innerHTML = `
            <div>
                <label>Feature</label>
                <select class="c-f">
                    ${keys.map(k => `<option value="${k}">${FIELD_DEFINITIONS[k].label}</option>`).join("")}
                </select>
            </div>
            <div>
                <label>Mode</label>
                <select class="c-m">
                    <option value="set">Set to exact</option>
                    <option value="add">Add value</option>
                    <option value="pct">Change by %</option>
                </select>
            </div>
            <div>
                <label>Value</label>
                <input type="number" class="c-v" step="any" value="0">
            </div>
            <button type="button" class="btn ghost sm" aria-label="Remove change">
                <i class="fa-solid fa-xmark"></i>
            </button>
        `;

        row.querySelector("button").onclick = () => row.remove();
        changesContainer.appendChild(row);
    }

    createChangeRow();
    addChangeBtn.onclick = createChangeRow;

    // Runs /what-if and renders Normal vs What-If comparison cards, bar chart, and delta table
    whatIfForm.onsubmit = function (event) {
        event.preventDefault();
        const submitButton = getElement("#wi-go");

        executeWithLoadingState(submitButton, async function () {
            const changes = {};
            getAllElements(".chg", changesContainer).forEach(row => {
                const featureKey = row.querySelector(".c-f").value;
                const mode = row.querySelector(".c-m").value;
                const value = parseFloat(row.querySelector(".c-v").value);
                if (!isNaN(value)) {
                    changes[featureKey] = { mode, value };
                }
            });

            if (Object.keys(changes).length === 0) {
                throw new Error("Please specify at least one change.");
            }

            const response = await fetchApi("/what-if", { base: baseConditions, changes });
            const orig = response.original;
            const mod = response.modified;
            const metricLabel = response.uses_suitability_scale ? "Land Suitability (%)" : "Probability (%)";

            getElement("#wi-result").innerHTML = `
                <div class="grid g2" style="margin-top:12px">
                    <div class="card">
                        <div class="note">Normal Prediction</div>
                        <h3>${formatComparisonCrop(orig)}</h3>
                        ${renderComparisonBadge(orig)}
                    </div>
                    <div class="card">
                        <div class="note">What-If Analysis Prediction</div>
                        <h3>${formatComparisonCrop(mod)}</h3>
                        ${renderComparisonBadge(mod)}
                    </div>
                </div>

                ${response.top_crop_changed
                    ? `<div class="alert"><b>Recommended crop changed:</b> ${capitalizeFirstLetter(orig.crop || "None")} → ${capitalizeFirstLetter(mod.crop || "None")}</div>`
                    : `<div class="alert"><b>Top crop remains ${capitalizeFirstLetter(mod.crop || orig.crop || "None")}</b> under these modifications.</div>`}

                <div class="panel">
                    <h3><i class="fa-solid fa-chart-column"></i> Normal vs What-If Comparison</h3>
                    <div class="chart-box"><canvas id="c-wi"></canvas></div>
                </div>

                <div class="panel tw">
                    <table>
                        <tr><th>Modified Feature</th><th>Normal Value</th><th>What-If Value</th></tr>
                        ${response.influential_changes.map(ch => `
                            <tr>
                                <td>${FIELD_DEFINITIONS[ch.feature].label}</td>
                                <td>${ch.from}</td>
                                <td>${ch.to}</td>
                            </tr>
                        `).join("")}
                    </table>
                    <div class="note">${response.note}</div>
                </div>
            `;

            renderChart("c-wi", {
                type: "bar",
                data: {
                    labels: response.probability_changes.map(p => capitalizeFirstLetter(p.crop)),
                    datasets: [
                        { label: "Normal (%)", data: response.probability_changes.map(p => p.before * 100), backgroundColor: "#DCECCB" },
                        { label: "What-If (%)", data: response.probability_changes.map(p => p.after * 100), backgroundColor: "#174D32" }
                    ]
                },
                options: { scales: { y: { max: 100, title: { display: true, text: metricLabel } } } }
            });
        }, "#wi-result");
    };

    // Runs /what-if/sweep across a single feature range and plots tipping points
    sweepForm.onsubmit = function (event) {
        event.preventDefault();
        const sweepButton = getElement("#sw-go");

        executeWithLoadingState(sweepButton, async function () {
            const sweepResponse = await fetchApi("/what-if/sweep", {
                base: baseConditions,
                feature: featureSelect.value,
                start: parseFloat(getElement("#sw-a").value),
                end: parseFloat(getElement("#sw-b").value),
                steps: parseInt(getElement("#sw-n").value, 10)
            });
            const distinctTopCrops = Array.from(new Set(sweepResponse.points.map(p => p.top_crop)));

            getElement("#sweep-result").innerHTML = `
                <div class="panel">
                    <h3><i class="fa-solid fa-chart-line"></i> Sensitivity Sweep: ${FIELD_DEFINITIONS[sweepResponse.feature].label}</h3>
                    <div class="chart-box"><canvas id="c-sw"></canvas></div>
                    ${sweepResponse.tipping_points.length > 0
                    ? `
                            <div class="alert">
                                <b>Tipping Points Identified:</b>
                                <ul>
                                    ${sweepResponse.tipping_points.map(t => `
                                        <li>Between ${t.between[0]} and ${t.between[1]}: Top crop switches from <b>${capitalizeFirstLetter(t.from)}</b> → <b>${capitalizeFirstLetter(t.to)}</b></li>
                                    `).join("")}
                                </ul>
                            </div>
                        `
                    : `<p class="note">The recommended top crop remains constant across this entire range.</p>`
                }
                </div>
            `;

            renderChart("c-sw", {
                type: "line",
                data: {
                    labels: sweepResponse.points.map(p => p.value),
                    datasets: distinctTopCrops.map((cropName, idx) => ({
                        label: capitalizeFirstLetter(cropName),
                        data: sweepResponse.points.map(p => p.probabilities[cropName] * 100),
                        borderColor: CHART_COLORS[idx % CHART_COLORS.length],
                        backgroundColor: CHART_COLORS[idx % CHART_COLORS.length],
                        tension: 0.25
                    }))
                },
                options: {
                    scales: {
                        y: { title: { display: true, text: "Probability (%)" } },
                        x: { title: { display: true, text: FIELD_DEFINITIONS[sweepResponse.feature].label } }
                    }
                }
            });
        }, "#sweep-result");
    };

    // Sets sensible From/To defaults whenever the swept feature changes
    function autoSetSweepBounds() {
        const featDef = FIELD_DEFINITIONS[featureSelect.value];
        getElement("#sw-a").value = featDef.min === 0 ? 0 : featDef.min;
        getElement("#sw-b").value = Math.min(featDef.max, featDef.defaultValue * 2 || featDef.max);
    }

    featureSelect.onchange = autoSetSweepBounds;
    featureSelect.value = "rainfall";
    autoSetSweepBounds();
}

// ----------------------------------------------------------------------------
// 4.9 Crop Rotation Suggestions (with Click-to-View Ideal Conditions)
// ----------------------------------------------------------------------------
pageControllers.rotation = async function () {
    const cropSelect = getElement("#crop");
    const seasonSelect = getElement("#season");
    const useMlCheckbox = getElement("#use-ml");
    const mlBox = getElement("#ml-box");
    const formElement = getElement("#form");

    await populateCropDropdown(cropSelect, false);
    restoreFieldInputs(Object.keys(FIELD_DEFINITIONS));

    // Toggle optional next-season soil & climate inputs for ML ranking
    useMlCheckbox.onchange = function () {
        mlBox.hidden = !useMlCheckbox.checked;
    };

    // Queries /rotation and renders suggested next crops with expandable Ideal Conditions
    formElement.onsubmit = function (event) {
        event.preventDefault();
        const submitButton = getElement("#go");

        executeWithLoadingState(submitButton, async function () {
            const payload = {
                previous_crop: cropSelect.value,
                next_season: seasonSelect.value || null
            };
            if (useMlCheckbox.checked) {
                payload.conditions = readFormFeatures(Object.keys(FIELD_DEFINITIONS));
            }

            const response = await fetchApi("/rotation", payload);

            if (!response.suggestions || response.suggestions.length === 0) {
                getElement("#result").innerHTML = renderEmptyPlaceholder("fa-rotate", "No suitable crop rotations found for that season. Try another.");
                return;
            }

            getElement("#result").innerHTML = response.suggestions.map((sug, index) => `
                <div class="card rotation-card" style="margin-bottom:14px">
                    <h3 style="text-transform:capitalize;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span>${index + 1}. ${escapeHtml(sug.crop)}</span>
                        <span class="badge b-ideal">Agronomic Score: ${sug.score}</span>
                        ${sug.ideal_conditions ? `
                            <button type="button" class="btn ghost sm rotation-ideal-toggle" aria-expanded="false" style="margin-left:auto">
                                <i class="fa-solid fa-ruler-combined"></i> Ideal Conditions
                            </button>
                        ` : ""}
                    </h3>
                    <div class="tags">
                        <span>Season: ${escapeHtml(sug.seasons)}</span>
                        <span>Duration: ${sug.duration_days} days</span>
                    </div>
                    <ul>
                        ${sug.reasons.map(reason => `<li>${escapeHtml(reason)}</li>`).join("")}
                    </ul>
                    ${sug.ideal_conditions ? `
                        <div class="rotation-ideal-panel" hidden>
                            <h4><i class="fa-solid fa-ruler-combined"></i> Ideal Conditions for ${escapeHtml(capitalizeFirstLetter(sug.crop))}</h4>
                            ${renderIdealConditionsDetailsHtml({ ...sug.ideal_conditions, seasons: sug.seasons })}
                        </div>
                    ` : ""}
                </div>
            `).join("") + `<div class="note">${escapeHtml(response.disclaimer)}</div>`;

            // Bind click-to-toggle Ideal Conditions on each suggested crop card
            getAllElements(".rotation-card", getElement("#result")).forEach(card => {
                const panel = card.querySelector(".rotation-ideal-panel");
                const toggleBtn = card.querySelector(".rotation-ideal-toggle");
                if (!panel || !toggleBtn) return;

                card.onclick = function (event) {
                    if (window.getSelection && window.getSelection().toString()) return;
                    if (event.target.closest(".rotation-ideal-panel")) return;
                    const isOpening = panel.hidden;
                    panel.hidden = !isOpening;
                    card.classList.toggle("open", isOpening);
                    toggleBtn.setAttribute("aria-expanded", String(isOpening));
                    toggleBtn.innerHTML = isOpening
                        ? `<i class="fa-solid fa-chevron-up"></i> Hide Ideal Conditions`
                        : `<i class="fa-solid fa-ruler-combined"></i> Ideal Conditions`;
                };
            });
        });
    };
};

// ----------------------------------------------------------------------------
// 4.10 Model Performance & Surrogate Decision Tree Rules
// ----------------------------------------------------------------------------
pageControllers.model_performance = async function () {
    const [metrics, classwiseMetrics, robustnessData, decisionRules] = await Promise.all([
        fetchApi("/metrics"),
        fetchApi("/metrics/classwise"),
        fetchApi("/metrics/robustness"),
        fetchApi("/metrics/decision-rules")
    ]);

    // 1. Selected best model banner
    getElement("#best").innerHTML = `
        ${metrics.best_model} 
        <small>(selected among ${metrics.tied_models.join(", ")} – tied within ±${metrics.tie_tolerance} CV accuracy)</small>
    `;

    // 2. 8-model comparison table
    getElement("#cmp").innerHTML = `
        <thead>
            <tr>
                <th>Model</th>
                <th>5-Fold CV Accuracy</th>
                <th>Test Accuracy</th>
                <th>Precision</th>
                <th>Recall</th>
                <th>F1-Score</th>
                <th>Macro F1</th>
                <th>Top-3 Accuracy</th>
            </tr>
        </thead>
        <tbody>
            ${metrics.comparison.map(m => `
                <tr ${m.Model === metrics.best_model ? 'style="background:#eef6e8;font-weight:600"' : ''}>
                    <td>${m.Model}</td>
                    <td>${(m["CV Accuracy"] * 100).toFixed(2)}% ± ${(m["CV Std"] * 100).toFixed(2)}%</td>
                    <td>${(m["Test Accuracy"] * 100).toFixed(2)}%</td>
                    <td>${m.Precision.toFixed(4)}</td>
                    <td>${m.Recall.toFixed(4)}</td>
                    <td>${m["F1-score"].toFixed(4)}</td>
                    <td>${m["Macro F1"].toFixed(4)}</td>
                    <td>${(m["Top-3 Accuracy"] * 100).toFixed(1)}%</td>
                </tr>
            `).join("")}
        </tbody>
    `;

    // 3. Per-crop F1-score bar chart
    const cropClasses = Object.keys(classwiseMetrics).filter(
        k => !["accuracy", "macro avg", "weighted avg"].includes(k)
    );

    renderChart("c-cw", {
        type: "bar",
        data: {
            labels: cropClasses.map(capitalizeFirstLetter),
            datasets: [{
                label: "F1-score",
                data: cropClasses.map(c => classwiseMetrics[c]["f1-score"]),
                backgroundColor: "#4C956C"
            }]
        },
        options: {
            scales: { y: { min: 0.90, max: 1.01, title: { display: true, text: "F1-Score" } } },
            plugins: { legend: { display: false } }
        }
    });

    // 4. Feature noise and missing-feature robustness chart
    renderChart("c-rb", {
        type: "bar",
        data: {
            labels: Object.keys(robustnessData.single_feature).map(k => FIELD_DEFINITIONS[k].label.replace(/ \(.*/, "")),
            datasets: [
                { label: "Noise on Single Feature", data: Object.values(robustnessData.single_feature).map(v => v * 100), backgroundColor: "#174D32" },
                { label: "Feature Missing (Mean-Imputed)", data: Object.values(robustnessData.missing_feature).map(v => v * 100), backgroundColor: "#B7791F" }
            ]
        },
        options: { scales: { y: { title: { display: true, text: "% Predictions Changed" } } } }
    });

    // 5. Global noise summary and decision tree rules text
    getElement("#rb-all").textContent = Object.entries(robustnessData.all_features)
        .map(([level, val]) => `${level} noise → ${(val * 100).toFixed(1)}% prediction change`)
        .join(" · ");

    getElement("#rules").textContent = decisionRules.rules;
};

// ----------------------------------------------------------------------------
// 4.11 Government Agricultural Schemes Page
// ----------------------------------------------------------------------------
pageControllers.schemes = async function () {
    const cropSelect = getElement("#scheme-crop");
    const stateInput = getElement("#scheme-state");
    const stateSuggestions = getElement("#scheme-state-suggestions");
    const formElement = getElement("#schemes-form");
    const submitBtn = getElement("#schemes-go");
    const resultContainer = getElement("#schemes-result");

    if (!formElement || !resultContainer) return;

    await populateCropDropdown(cropSelect);

    // Pre-fill crop and state from URL query parameters (?crop=...&state=...)
    const urlParams = new URLSearchParams(window.location.search);
    const initialCrop = (urlParams.get("crop") || "rice").toLowerCase();
    const initialState = urlParams.get("state") || "Telangana";

    if (cropSelect) cropSelect.value = initialCrop;
    if (stateInput) stateInput.value = initialState;

    // Bind State autocomplete using the shared autocomplete helper
    const stateAutocomplete = bindAutocompleteList({
        inputEl: stateInput,
        listEl: stateSuggestions,
        iconClass: "fa-location-dot",
        iconColor: "var(--fresh)",
        limit: 10,
        getItems: async () => {
            try {
                return await getStatesList();
            } catch {
                return [];
            }
        },
        onSelect: val => {
            if (stateInput) stateInput.value = val;
        }
    });

    // Fetches and renders matching Central and State schemes for (cropName, stateName)
    async function loadAndDisplaySchemes(cropName, stateName) {
        resultContainer.innerHTML = `
            <div class="panel">
                ${renderEmptyPlaceholder("fa-spinner fa-spin", `Loading government schemes for ${escapeHtml(capitalizeFirstLetter(cropName))} in ${escapeHtml(stateName)}...`)}
            </div>
        `;

        try {
            const data = await fetchApi(`/schemes?crop=${encodeURIComponent(cropName)}&state=${encodeURIComponent(stateName)}`);
            const schemes = data.schemes || [];
            const locationNotice = data.notice ? `<div class="alert" style="margin-top:12px;margin-bottom:0"><b><i class="fa-solid fa-circle-info"></i> Important:</b> ${escapeHtml(data.notice)}</div>` : "";

            if (!schemes.length) {
                resultContainer.innerHTML = `
                    <div class="panel">
                        ${renderEmptyPlaceholder("fa-circle-info", `No specific government schemes found for ${escapeHtml(capitalizeFirstLetter(cropName))} in ${escapeHtml(stateName)}.`)}
                    </div>
                `;
                return;
            }

            const cardsHtml = schemes.map(s => `
                <div class="card" style="border:1px solid var(--line);background:#fff;border-radius:12px;padding:18px;margin-bottom:14px;box-shadow:0 2px 8px rgba(0,0,0,0.03)">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px;margin-bottom:10px">
                        <h3 style="margin:0;font-size:1.15rem;color:var(--forest)">
                            <i class="fa-solid fa-award" style="color:var(--fresh);margin-right:8px"></i>${escapeHtml(s.name)}
                        </h3>
                        <span class="badge ${s.level === 'Central' ? 'b-ok' : 'b-ideal'}">
                            ${escapeHtml(s.badge || s.level + ' Scheme')}
                        </span>
                    </div>

                    <p style="margin:0 0 10px 0;font-size:0.95rem;line-height:1.55;color:var(--text)">
                        <b>Financial Assistance / Benefits:</b> ${escapeHtml(s.benefits)}
                    </p>

                    <div style="font-size:0.9rem;color:var(--muted);margin-bottom:14px;line-height:1.45;background:#f9fbf9;border-radius:8px;padding:10px 14px">
                        <div><b>Eligibility:</b> ${escapeHtml(s.eligibility)}</div>
                        <div style="margin-top:6px"><b>How to Apply:</b> ${escapeHtml(s.how_to_apply)}</div>
                    </div>

                    <div style="display:flex;justify-content:flex-end">
                        <a class="btn sm ghost" href="${escapeHtml(s.portal_link)}" target="_blank" rel="noopener noreferrer">
                            Visit Official Portal <i class="fa-solid fa-arrow-up-right-from-square" style="margin-left:4px"></i>
                        </a>
                    </div>
                </div>
            `).join("");

            resultContainer.innerHTML = `
                <div class="panel">
                    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
                        <h2 style="margin:0;font-size:1.35rem">
                            <i class="fa-solid fa-building-columns"></i> ${escapeHtml(capitalizeFirstLetter(cropName))} Schemes for ${escapeHtml(stateName)}
                        </h2>
                        <span class="badge b-ideal">${schemes.length} Schemes Available</span>
                    </div>
                    <p class="note" style="margin-top:6px;margin-bottom:0">
                        Possible subsidies, financial grants, crop insurance, and farmer support programs for cultivating <b>${escapeHtml(capitalizeFirstLetter(cropName))}</b> in <b>${escapeHtml(stateName)}</b>. Confirm current eligibility and seasonal notifications with the official department before applying.
                    </p>
                    ${locationNotice}
                </div>
                <div class="schemes-list" style="margin-top:16px">
                    ${cardsHtml}
                </div>
            `;
        } catch (err) {
            resultContainer.innerHTML = `
                <div class="panel">
                    <div class="alert bad">
                        <b>Error loading schemes:</b> ${escapeHtml(err.message)}
                    </div>
                </div>
            `;
        }
    }

    await loadAndDisplaySchemes(initialCrop, initialState);

    formElement.onsubmit = function (event) {
        event.preventDefault();
        stateAutocomplete.hide();
        const selectedCrop = cropSelect?.value || "rice";
        const selectedState = stateInput?.value.trim() || "Telangana";
        executeWithLoadingState(submitBtn, () => loadAndDisplaySchemes(selectedCrop, selectedState));
    };
};

// ----------------------------------------------------------------------------
// 4.10 Save Advisory Helper (Recommendation Page) & Saved Advisories Page (CRUD)
// ----------------------------------------------------------------------------

function setupSaveAdvisory(conditionsPayload, predictionResult) {
    const wrapper = getElement("#save-advisory-wrapper");
    const form = getElement("#save-advisory-form");
    const feedback = getElement("#save-advisory-feedback");
    const submitBtn = getElement("#save-advisory-btn");
    if (!wrapper || !form) return;

    if (!predictionResult || predictionResult.status === "OUT_OF_RANGE") {
        wrapper.hidden = true;
        return;
    }

    wrapper.hidden = false;
    if (feedback) feedback.innerHTML = "";

    form.onsubmit = function (event) {
        event.preventDefault();
        const farmerName = getElement("#save-farmer-name")?.value.trim();
        const plotName = getElement("#save-plot-name")?.value.trim();
        const acres = parseFloat(getElement("#save-acres")?.value);
        const notes = getElement("#save-notes")?.value.trim() || "";

        if (!farmerName || farmerName.length < 2) {
            showToast("Please enter a valid Farmer Name (at least 2 characters).", "error");
            return;
        }
        if (!plotName || plotName.length < 2) {
            showToast("Please enter a Plot / Field Name.", "error");
            return;
        }
        if (!acres || acres <= 0) {
            showToast("Enter a valid farm area in Acres (> 0).", "error");
            return;
        }

        const weather = predictionResult.weather || {};
        const payload = {
            farmer_name: farmerName,
            state: conditionsPayload.location?.state || "Telangana",
            district: conditionsPayload.location?.district || "",
            plot_name: plotName,
            acres,
            N: conditionsPayload.N,
            P: conditionsPayload.P,
            K: conditionsPayload.K,
            ph: conditionsPayload.ph,
            recommended_crop: predictionResult.crop,
            suitability_score: predictionResult.suitability_score,
            verdict: predictionResult.verdict,
            temperature: weather.temperature ?? 26.5,
            humidity: weather.humidity ?? 68.0,
            rainfall: weather.rainfall ?? 185.0,
            notes
        };

        executeWithLoadingState(submitBtn, async () => {
            const res = await fetchApi("/advisories", payload, "POST");
            const saved = res.advisory;
            showToast(`Saved advisory #${saved.id} for ${saved.farmer_name} in MySQL!`);
            if (feedback) {
                feedback.innerHTML = `
                    <div class="alert ok">
                        <b><i class="fa-solid fa-circle-check"></i> Saved to MySQL (#${saved.id}):</b>
                        ${escapeHtml(saved.farmer_name)} · ${escapeHtml(saved.plot_name)} (${saved.acres} acres) &rarr;
                        <b>${escapeHtml(capitalizeFirstLetter(saved.recommended_crop))}</b> (${saved.suitability_score}%).
                        <a href="/saved-advisories" style="margin-left:6px;font-weight:700">Open Saved Plans &rarr;</a>
                    </div>
                `;
            }
        });
    };
}

pageControllers.saved_advisories = async function () {
    const dbHealthText = getElement("#db-health-text");
    const listBox = getElement("#advisories-list");
    const farmersBox = getElement("#farmers-list");
    const filterForm = getElement("#advisory-filter-form");
    const resetBtn = getElement("#q-reset-btn");
    const createToggle = getElement("#toggle-create-advisory");
    const createPanel = getElement("#create-advisory-panel");
    const createClose = getElement("#close-create-advisory");
    const createForm = getElement("#create-advisory-form");
    const editModal = getElement("#edit-advisory-modal");
    const editForm = getElement("#edit-advisory-form");

    let currentItems = [];

    const createLocationPicker = setupLocationAutocomplete({
        stateInput: getElement("#c-state"),
        stateSuggestions: getElement("#c-state-suggestions"),
        districtInput: getElement("#c-district"),
        districtSuggestions: getElement("#c-district-suggestions")
    });

    if (createToggle && createPanel) {
        createToggle.onclick = () => { createPanel.hidden = !createPanel.hidden; };
    }
    if (createClose && createPanel) {
        createClose.onclick = () => { createPanel.hidden = true; };
    }

    function openEditModal(item) {
        if (!editModal) return;
        getElement("#edit-rec-id").value = item.id;
        getElement("#edit-rec-id-label").innerText = `#${item.id} (${item.farmer_name})`;
        getElement("#e-plot").value = item.plot_name;
        getElement("#e-acres").value = item.acres;
        getElement("#e-N").value = item.N;
        getElement("#e-P").value = item.P;
        getElement("#e-K").value = item.K;
        getElement("#e-ph").value = item.ph;
        getElement("#e-notes").value = item.notes || "";
        editModal.style.display = "flex";
    }

    function closeEditModal() {
        if (editModal) editModal.style.display = "none";
    }

    if (getElement("#close-edit-modal")) getElement("#close-edit-modal").onclick = closeEditModal;
    if (getElement("#cancel-edit-btn")) getElement("#cancel-edit-btn").onclick = closeEditModal;

    async function loadDbHealth() {
        if (!dbHealthText) return;
        try {
            const h = await fetchApi("/db/health");
            dbHealthText.innerHTML = `
                ${renderBadge("ok", `${h.engine} Connected`)}
                <b>${escapeHtml(h.database)}</b> on <code>${escapeHtml(h.host)}:${h.port}</code> ·
                Crops: <b>${h.tables.crops}</b> · Schemes: <b>${h.tables.government_schemes}</b> ·
                Farmers: <b>${h.tables.farmers}</b> · Saved Advisories: <b>${h.tables.saved_recommendations}</b>
            `;
        } catch (err) {
            dbHealthText.innerHTML = `${renderBadge("out", "MySQL Unavailable")} ${escapeHtml(err.message)}`;
        }
    }

    async function loadFarmers() {
        if (!farmersBox) return;
        try {
            const data = await fetchApi("/farmers");
            const farmers = data.farmers || [];
            if (!farmers.length) {
                farmersBox.innerHTML = `<div class="note">No farmers saved yet. Create an advisory above to register a farmer automatically.</div>`;
                return;
            }
            farmersBox.innerHTML = `
                <div class="tw" style="overflow-x:auto">
                    <table style="width:100%;border-collapse:collapse;text-align:left">
                        <thead>
                            <tr>
                                <th>Farmer ID</th>
                                <th>Farmer Name</th>
                                <th>State</th>
                                <th>District</th>
                                <th>Saved Advisories</th>
                                <th style="text-align:right">Action (Cascade Delete)</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${farmers.map(f => `
                                <tr>
                                    <td><b>#${f.id}</b></td>
                                    <td>${escapeHtml(f.farmer_name)}</td>
                                    <td>${escapeHtml(f.state)}</td>
                                    <td>${escapeHtml(f.district || "–")}</td>
                                    <td><span class="badge b-low">${f.advisory_count}</span></td>
                                    <td style="text-align:right">
                                        <button type="button" class="btn ghost sm" data-del-farmer="${f.id}" style="color:#b91c1c">
                                            <i class="fa-solid fa-trash"></i> Delete Farmer
                                        </button>
                                    </td>
                                </tr>
                            `).join("")}
                        </tbody>
                    </table>
                </div>
            `;
            farmersBox.querySelectorAll("[data-del-farmer]").forEach(btn => {
                btn.onclick = async () => {
                    const fid = btn.getAttribute("data-del-farmer");
                    if (!confirm(`Delete Farmer #${fid}? All linked advisories will also be deleted via ON DELETE CASCADE.`)) return;
                    await fetchApi(`/farmers/${fid}`, null, "DELETE");
                    showToast(`Farmer #${fid} and linked advisories deleted from MySQL.`);
                    await refreshAll();
                };
            });
        } catch (err) {
            farmersBox.innerHTML = `<div class="alert bad">${escapeHtml(err.message)}</div>`;
        }
    }

    async function loadAdvisories() {
        if (!listBox) return;
        const farmer = getElement("#q-farmer")?.value.trim() || "";
        const state = getElement("#q-state")?.value.trim() || "";
        const crop = getElement("#q-crop")?.value.trim() || "";
        const params = new URLSearchParams();
        if (farmer) params.set("farmer_name", farmer);
        if (state) params.set("state", state);
        if (crop) params.set("crop", crop);
        const query = params.toString() ? `?${params.toString()}` : "";

        try {
            const res = await fetchApi(`/advisories${query}`);
            currentItems = res.advisories || [];
            if (!currentItems.length) {
                listBox.innerHTML = `
                    <div class="panel">
                        <div class="empty">
                            <i class="fa-solid fa-database"></i>No saved farm advisories found in MySQL. Click <b>Add New Advisory</b> or save one from <a href="/recommendation">Recommend</a>.
                        </div>
                    </div>
                `;
                return;
            }

            listBox.innerHTML = currentItems.map(item => `
                <div class="panel" style="margin-bottom:14px">
                    <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:12px;margin-bottom:12px">
                        <div>
                            ${renderBadge(getStatusBadgeClass(item.verdict), `${item.verdict} · ${item.suitability_score}%`)}
                            <span class="badge b-low" style="margin-left:6px">Record #${item.id} · Farmer #${item.farmer_id}</span>
                            <h3 style="margin:8px 0 2px">
                                ${escapeHtml(capitalizeFirstLetter(item.recommended_crop))} &mdash; ${escapeHtml(item.plot_name)}
                            </h3>
                            <div class="note" style="margin:0">
                                <b>Farmer:</b> ${escapeHtml(item.farmer_name)} ·
                                <b>Location:</b> ${escapeHtml(item.district ? item.district + ", " : "")}${escapeHtml(item.state)} ·
                                <b>Area:</b> ${item.acres} Acres
                                ${item.notes ? ` · <b>Notes:</b> ${escapeHtml(item.notes)}` : ""}
                            </div>
                        </div>
                        <div class="inl">
                            <button type="button" class="btn ghost sm" data-edit-id="${item.id}">
                                <i class="fa-solid fa-pen-to-square"></i> Edit / Recalculate
                            </button>
                            <a class="btn ghost sm" href="/government-schemes?crop=${encodeURIComponent(item.recommended_crop)}&state=${encodeURIComponent(item.state)}">
                                <i class="fa-solid fa-building-columns"></i> Schemes
                            </a>
                            <button type="button" class="btn ghost sm" data-del-id="${item.id}" style="color:#b91c1c">
                                <i class="fa-solid fa-trash"></i> Delete
                            </button>
                        </div>
                    </div>
                    <div class="kv">
                        <div><b>N:${item.N} · P:${item.P} · K:${item.K} · pH:${item.ph}</b><span>Saved Soil Inputs</span></div>
                        <div><b>${item.urea_kg} kg Urea · ${item.dap_kg} kg DAP · ${item.mop_kg} kg MOP</b><span>Fertilizer Plan (${item.acres} ac)</span></div>
                        <div><b>₹${Number(item.estimated_cost_inr).toLocaleString("en-IN")}</b><span>Est. Fertilizer Cost</span></div>
                        <div><b>${item.temperature}°C · ${item.humidity}% · ${item.rainfall} mm</b><span>Climate Snapshot</span></div>
                    </div>
                </div>
            `).join("");

            listBox.querySelectorAll("[data-edit-id]").forEach(btn => {
                btn.onclick = () => {
                    const id = Number(btn.getAttribute("data-edit-id"));
                    const found = currentItems.find(x => x.id === id);
                    if (found) openEditModal(found);
                };
            });

            listBox.querySelectorAll("[data-del-id]").forEach(btn => {
                btn.onclick = async () => {
                    const id = Number(btn.getAttribute("data-del-id"));
                    if (!confirm(`Delete Saved Advisory #${id} from MySQL?`)) return;
                    await fetchApi(`/advisories/${id}`, null, "DELETE");
                    showToast(`Advisory #${id} deleted from MySQL.`);
                    await refreshAll();
                };
            });
        } catch (err) {
            listBox.innerHTML = `<div class="alert bad"><b>Error loading advisories:</b> ${escapeHtml(err.message)}</div>`;
        }
    }

    async function refreshAll() {
        await Promise.all([loadDbHealth(), loadAdvisories(), loadFarmers()]);
    }

    if (filterForm) {
        filterForm.onsubmit = event => {
            event.preventDefault();
            executeWithLoadingState(getElement("#q-submit-btn"), loadAdvisories);
        };
    }

    if (resetBtn) {
        resetBtn.onclick = () => {
            getElement("#q-farmer").value = "";
            getElement("#q-state").value = "";
            getElement("#q-crop").value = "";
            loadAdvisories();
        };
    }

    if (createForm) {
        createForm.onsubmit = event => {
            event.preventDefault();
            createLocationPicker.hideAll();
            executeWithLoadingState(getElement("#c-submit-btn"), async () => {
                const loc = await createLocationPicker.validateSelection();
                const payload = {
                    farmer_name: getElement("#c-farmer").value.trim(),
                    plot_name: getElement("#c-plot").value.trim(),
                    acres: parseFloat(getElement("#c-acres").value),
                    state: loc.state,
                    district: loc.district,
                    N: parseFloat(getElement("#c-N").value),
                    P: parseFloat(getElement("#c-P").value),
                    K: parseFloat(getElement("#c-K").value),
                    ph: parseFloat(getElement("#c-ph").value),
                    notes: getElement("#c-notes").value.trim()
                };
                const res = await fetchApi("/advisories", payload, "POST");
                showToast(`Created Advisory #${res.advisory.id} (${capitalizeFirstLetter(res.advisory.recommended_crop)})!`);
                createPanel.hidden = true;
                createForm.reset();
                getElement("#c-acres").value = "2.5";
                getElement("#c-N").value = "90";
                getElement("#c-P").value = "42";
                getElement("#c-K").value = "43";
                getElement("#c-ph").value = "6.5";
                await refreshAll();
            });
        };
    }

    if (editForm) {
        editForm.onsubmit = event => {
            event.preventDefault();
            const recId = Number(getElement("#edit-rec-id").value);
            const payload = {
                plot_name: getElement("#e-plot").value.trim(),
                acres: parseFloat(getElement("#e-acres").value),
                N: parseFloat(getElement("#e-N").value),
                P: parseFloat(getElement("#e-P").value),
                K: parseFloat(getElement("#e-K").value),
                ph: parseFloat(getElement("#e-ph").value),
                notes: getElement("#e-notes").value.trim()
            };
            executeWithLoadingState(getElement("#save-edit-btn"), async () => {
                const res = await fetchApi(`/advisories/${recId}`, payload, "PUT");
                closeEditModal();
                showToast(`Updated Advisory #${recId} -> ${capitalizeFirstLetter(res.advisory.recommended_crop)} (${res.advisory.suitability_score}%)`);
                await refreshAll();
            });
        };
    }

    await refreshAll();
};


// ============================================================================
// 5. APPLICATION BOOTSTRAPPER
// ============================================================================

/**
 * Initializes mobile navigation burger toggle, Tools dropdown toggle,
 * and the pageController matching <body data-page="..."> once the DOM is ready.
 */
document.addEventListener("DOMContentLoaded", () => {
    const burgerButton = getElement(".burger");
    if (burgerButton) {
        burgerButton.addEventListener("click", () => {
            const menu = getElement(".menu");
            if (menu) menu.classList.toggle("open");
        });
    }

    getAllElements(".dd > button").forEach(btn => {
        btn.addEventListener("click", event => {
            event.currentTarget.parentElement.classList.toggle("open");
        });
    });

    const currentPageName = document.body.dataset.page;
    const controller = pageControllers[currentPageName];

    if (typeof controller === "function") {
        Promise.resolve(controller()).catch(err => {
            console.error(`Error initializing page '${currentPageName}':`, err);
            showToast(err.message, "error");
        });
    }
});
