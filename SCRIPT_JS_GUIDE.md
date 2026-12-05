# Crop Advisor JavaScript walkthrough

This guide follows the current `static/js/script.js` on the `refactor/simplify-javascript` branch. It covers the shared functions, the code for each page, and the separate script inside the Model Performance page. Use it to trace a click from the HTML form to FastAPI and back to the result the user sees.

## Contents

- [How the frontend fits together](#how-the-frontend-fits-together)
- [Shared constants and functions](#shared-constants-and-functions)
- [Page-by-page walkthrough](#page-by-page-walkthrough)
- [Model Performance script](#model-performance-script)
- [API and data-source reference](#api-and-data-source-reference)
- [How to explain the project to a judge](#how-to-explain-the-project-to-a-judge)

## How the frontend fits together

| Part | Job |
| --- | --- |
| [Page HTML](templates/base.html) | Jinja2 renders the existing page layout on the server. Individual pages supply forms, input IDs, buttons, empty result areas, and sometimes canvas elements. |
| [Shared form markup](templates/_macros.html) | Gives soil inputs the same ID pattern, limits, labels, and default values across pages. The HTML is the source of the input limits used by `readFormFeatures`. |
| [CSS](static/css/style.css) | Styles classes such as `panel`, `badge`, `loading`, `bad`, `open`, and `chart-box`. JavaScript adds or removes these classes to show UI state. |
| [Shared JavaScript](static/js/script.js) | Reads form values, attaches events, sends HTTP requests, handles errors, builds results, and gives Chart.js the data to draw. |
| [Chart.js](static/js/chart.umd.js) | Draws charts inside an HTML `<canvas>`. The app supplies the labels, numbers, colors, and options. |
| [FastAPI](src/crop_advisor/main.py) | Serves the pages and assets, validates requests, runs the application logic, and returns JSON or image files. |
| [Predictor](src/crop_advisor/predictor.py) and [MySQL code](src/crop_advisor/mysql_db.py) | Python loads and runs the trained model, and separately reads or writes saved advisories and farmers through MySQL. |

### What runs when a page opens

1. A URL such as `GET /recommendation` matches the `PAGES` table in `main.py`. FastAPI renders the matching HTML with a `page` value such as `recommendation`.
2. `base.html` places that value in `<body data-page="recommendation">`. It loads Chart.js and then `script.js`. Each normal page gets the same shared script.
3. The `DOMContentLoaded` listener waits for the HTML elements to exist. It looks up `document.body.dataset.page` in `pageControllers` and runs the matching controller. That is why several pages can reuse IDs such as `#form`, `#crop`, and `#result`.
4. A controller selects its own page's elements and registers events, such as submit, click, or change. A form submit is intercepted so JavaScript can send JSON and replace the result panel on the same page.
5. Model Performance registers its own `DOMContentLoaded` listener in its HTML. It still uses functions from the shared script. There is no `pageControllers.model_performance` entry in the current version.

### Follow one request from start to finish

For Crop Recommendation, the HTML supplies `#predict-form` and its soil and location inputs. The user types values and submits. The controller reads those fields and calls `fetchApi("/predict", conditionsPayload)`. The request body has this shape:

```json
{
  "N": 90,
  "P": 42,
  "K": 43,
  "ph": 6.5,
  "location": {"state": "Telangana", "district": "Hyderabad"}
}
```

These are example input values. The app resolves the selected district, adds weather, and computes a recommendation in Python. The browser receives fields such as `crop`, `top_k`, `weather`, and `groundwater`. It adds the results to `#result` and passes the chart arrays to Chart.js.

JavaScript communicates with Python through **HTTP routes on the same app**. It never imports `main.py` into the browser. It sends JSON request bodies to endpoints and reads JSON responses. Page links and image `src` attributes also generate HTTP requests, handled by the browser.

### Syntax worth knowing before the demo

| Syntax or browser API | What it means here |
| --- | --- |
| `#result`, `.ac-item` | CSS selectors used by JavaScript. `#` selects an ID. `.` selects a class. The selector must match a rendered HTML element. |
| `async`, `await` | Wait for work such as a network response while the browser can keep updating the interface. `Promise.all` starts independent requests together and waits for all of them. |
| `{ crop, ...soil, location }` | Build a request object from a selected crop, the individual fields in `soil`, and the location object. |
| `const { N, P, K } = soil` | Pull named properties out of an object so the next line can use them directly. |
| `?.` and `??` | Optional chaining avoids reading a property from a missing object. Nullish coalescing uses the fallback only if the value is `null` or `undefined`, so a valid zero survives. |
| `||` | Falls back for any falsy value, including zero and an empty string. The two fallback operators have different effects. |
| `map`, `filter`, `find`, `join("")` | Convert items into labels or rows, retain matches, get the first match, and join HTML fragments into one string without commas. |
| `textContent`, `innerText`, `innerHTML` | The first two put text into an element. `innerHTML` parses tags to create things such as cards and tables. Values inserted into HTML strings may need escaping. |
| `dataset` | Reads HTML `data-*` attributes. For example, `data-target-crop` becomes `dataset.targetCrop`. |
| `encodeURIComponent`, `URLSearchParams` | Safely build or read URL query values such as state names with spaces. These are separate from JSON request bodies. |

## Shared constants and functions

### Constants and state at the top of the file

| Name | Contents and purpose |
| --- | --- |
| `FIELD_DEFINITIONS` | Labels, min/max values, and example defaults for N, P, K, pH, temperature, humidity, and rainfall. These entries label charts and tables and help set the What-If sweep defaults. The normal form reader uses the rendered input's actual `min` and `max`. |
| `CHART_COLORS` | Palette for charts such as the recommendation shortlist and feature-sweep lines. These colors affect presentation only. |
| `FERTILIZER_ROWS` | Maps browser labels and soil keys `N`, `P`, and `K` to server-side dose keys `N`, `P2O5`, and `K2O`. This lets one loop draw all three nutrient rows. |
| `SOIL_FIELDS` and `MODEL_FIELDS` | The first lists the four soil inputs. The second derives all seven model fields from `FIELD_DEFINITIONS`. This matters because Recommendation gets weather from the backend, while Rotation with optional ML asks the user for all seven values. |
| `activeChartInstances` | An object keyed by canvas ID. It holds the current chart instances so a new result can destroy and replace an old chart cleanly. |
| `cachedCropsList` and `cachedStatesList` | Variables that start at `null`. They hold the returned lists for the lifetime of the current page. A full reload resets them. |
| `pageControllers` | An object that holds the setup functions for individual pages. Its keys match the page names returned by FastAPI. |

### DOM, formatting, and display helpers

| Function | What it does and why |
| --- | --- |
| `getElement(selector, root = document)` | Calls `root.querySelector` to get the first match or `null`. Passing a root limits the search, such as finding a submit button inside one form. |
| `getAllElements(selector, root = document)` | Calls `querySelectorAll` and converts the result into an array. Callers can loop over options, dropdown buttons, or all What-If change rows. |
| `capitalizeFirstLetter(str)` | Returns an empty string for a missing value. Otherwise it uppercases the first character and keeps the remainder. The underlying crop key, such as `rice`, can still be used in URLs and requests. |
| `escapeHtml(text)` | Converts a value to a string and escapes ampersands, angle brackets, and double quotes before interpolation into HTML. It processes ampersands first so later escapes are preserved. It is used for names, notes, locations, and other dynamic text in many HTML strings. |
| `formatRupees(amount)` | Uses `₹0` for null or invalid values, rounds the amount, and applies Indian number separators with `toLocaleString("en-IN")`. The server supplies the amount. |
| `getStatusBadgeClass(statusOrVerdict)` | Converts the value to uppercase, maps favorable codes such as `SUITABLE` and `OK` to `ok`, maps unfavorable codes such as `OUT_OF_RANGE` and `NOT_SUITABLE` to `out`, and uses `low` for the rest. The return value tells CSS which badge color to use. |
| `showToast(message, type)` | Finds `#toasts` from `base.html`, builds a small `div`, adds the error class when needed, and uses `textContent` for the message. `role="status"` helps assistive technology report updates. The element removes itself after 4.2 seconds. |
| `renderErrorAlert(message, title)` | Returns the HTML for an inline error box. It escapes the title and message, and defaults to “Something went wrong.” |
| `createBadge(status, text)` | Builds a `span` with a class such as `badge b-ok`. Its text is the supplied label or a readable version of the status. This returns a DOM element so a table row can append it safely. |
| `renderBadge(status, text)` | Calls `createBadge` and returns its `outerHTML` string, so callers can embed it in a larger card string. |
| `boldText(text, style)` | Builds a `b` element and sets its text safely. An optional style is used, for instance, to color a profit value. |
| `renderTableRow(values, options)` | Builds one `tr` and one cell per value. It uses `th` when `header` is true and `td` otherwise, and can style the row. A badge or bold DOM node is appended as an element. Ordinary values use `textContent`. The row's `outerHTML` is inserted into the page's table. This lets each page specify its own columns and data while sharing the repetitive row-building code. |
| `renderEmptyPlaceholder(iconClass, messageText)` | Returns a small empty or loading state with an icon. Callers provide explanatory text, such as “No crops match your filter.” Scheme code escapes the dynamic crop and state before inserting them into this helper's HTML. |

### Network requests and form events

**`fetchApi(url, requestBody = null, method = null)`** is the common route from browser code to FastAPI.

1. It uses an explicit method if the caller supplies one. Otherwise, the calls in the app use GET for reads with no body and POST for requests with a payload.
2. For a non-null body it sets `Content-Type: application/json` and calls `JSON.stringify`. A call like `fetchApi("/advisories/12", null, "DELETE")` sends a DELETE with no JSON body.
3. It calls the browser's `fetch`. If that call throws, it raises a readable server or network error.
4. It tries to parse the returned JSON. A response that fails JSON parsing falls back to an empty object.
5. If `response.ok` is false, it reads FastAPI's `detail`. A validation array becomes a list of field names and messages. Otherwise it uses the provided detail or the HTTP status. On success it returns the parsed data.

**`executeWithLoadingState(submitButton, asyncAction, errorContainerSelector)`** wraps a UI action. It adds `loading` and disables the button during the request, which gives feedback and limits repeat clicks. If the action throws, it displays a toast and an alert in the selected container, normally `#result`. In `finally` it removes the loading class and re-enables the button. When no button was supplied, it awaits the action directly.

**`bindSubmit(form, action, { beforeSubmit, errorTarget })`** connects a form to that wrapper. It cancels normal browser form navigation with `preventDefault()`, optionally runs a small action first, and finds the form's submit button. Several pages pass `hideAll` so suggestions close when the user submits. What-If and sweep supply separate error targets so an error appears beside the form that caused it.

### Charts

- **`renderChart(canvasId, chartConfig)`** finds the canvas by ID. If it exists, it destroys the previous chart registered for that ID, adds responsive defaults, and constructs a new `Chart`. Callers insert the canvas into the DOM before calling it. Otherwise there would be no drawing surface.
- **`renderBarChart(id, labels, datasets, options)`** packages those values into a Chart.js bar chart configuration and delegates to `renderChart`. A dataset is one series of values, such as the F1-scores or the after-change suitability scores.
- **`renderGroupedBars(id, labels, values, series, yTitle, yLimits)`** builds one dataset per series. Each series supplies a label, a function that extracts a number from an item, and a background color. The helper applies those extractors with `map` and sets the y-axis title and optional limits. Profit, What-If, and Model Performance use it.

### Browser-stored values, lists, and numeric forms

| Function | What it reads or writes |
| --- | --- |
| `getLastSavedFormValues()` | Reads `localStorage["ca_last"]`, parses JSON, and returns an empty object if storage is unavailable or contains invalid JSON. |
| `saveFormValues(values)` | Merges the previous saved values with new values and writes one JSON object back to `ca_last`. A storage error is logged so filling the form can still work. This storage contains the validated form feature values, not MySQL advisory records. |
| `getCropsList()` | Calls `GET /crops` if its in-page cache is empty. FastAPI supplies crop identifiers and basic crop metadata from `crop_data.py`. |
| `getStatesList()` | Calls `GET /states` and caches `response.states`. The backend supplies the country state and UT list. |
| `populateCropDropdown(select)` | Clears existing options and adds one browser `Option` for each crop. The visible text is capitalized, and the option value keeps the backend's crop key. |
| `readFormFeatures(keys)` | For each key, finds `#f-KEY` and its `#e-f-KEY` message element, parses the input as a float, and reads the HTML `min` and `max`. It highlights every empty or out-of-range input and then throws one message if any field is invalid. On valid input it saves the feature values to `ca_last` and returns the object for the request. A missing input is skipped. FastAPI still validates values received over HTTP. |
| `restoreFieldInputs(keys)` | Reads `ca_last` and fills the matching existing fields when a saved value is defined. This carries useful inputs between Recommendation, Land Suitability, and Rotation in the same browser and site. |

### Autocomplete and location selection

**`bindAutocompleteList(options)`** powers the suggestion boxes for states, districts, and the Profit market-state picker. The caller supplies an input, a list, icons, a function to load options, a selection callback, and optional filtering rules. The function remembers the active keyboard option. If the required elements are missing it returns harmless empty functions.

- **`hide()`** hides and empties the list, resets the keyboard index, and sets `aria-expanded="false"`.
- **`showList()`** opens the list and updates `aria-expanded` for assistive technology.
- **`showStatusItem(text)`** draws a nonselectable row such as “Loading districts…”. It uses `data-value="none"` to distinguish a message from a real choice.
- **`render(items)`** turns text items or objects with `value`, `label`, and optional `badgeHtml` into list entries. It adds the icon, escapes names, and assigns `data-value` for selection. An empty array hides the list.
- **`openList(overrideQuery)`** reads the override or the box value, awaits the caller's loader, and performs a case-insensitive substring filter if enabled. It renders only the first `limit` options. A null loader result leaves the status message in place.
- **`select(value)`** ignores an empty value and the status row, closes the list, and calls `onSelect` with the chosen value.
- **Event handlers.** Typing, focus, and clicking can open the suggestions. A list-item `mousedown` selects before the input loses focus. Up/down keys wrap through the options, Enter selects the active one, and Escape hides the list on the key branch when the list contains items. An outside click closes suggestions. The caller gets `hide`, `render`, and `open` to reuse.
- **`safeGetStates()`** returns the regular state list or an empty array when a request fails. The autocomplete can stay usable without the promise rejection reaching the whole page setup.
- **`bindStateAutocomplete(inputEl, listEl, onSelect)`** configures the generic helper with state options, the location icon, and `safeGetStates`.

**`setupLocationAutocomplete(prefix = "")`** binds the paired state and district fields. Recommendation and Land Suitability use IDs like `#state`. Saved Advisories passes `"c-"` to match `#c-state` and `#c-district`.

1. **`loadDistricts(state)`** requests `GET /districts?state=...` with an encoded state. It keeps the returned list in the picker. With an empty state or failed request it leaves an empty list.
2. **`selectState(st)`** fills the state input, clears the old district to avoid reusing an incompatible combination, shows loading feedback, loads the new district list, and focuses the district box.
3. **District loader and selection callbacks** show a prompt if no state is selected, request districts if there is no current list, and write the selected district into the field. The district list shows up to 15 choices.
4. **`hideAll()`** closes both suggestion boxes before forms start validation.
5. **`validateSelection()`** matches the typed state and district case-insensitively to complete known names. It loads districts when needed, writes the canonical names back, and returns `{ state, district }`. Unmatched values raise actionable errors. The backend validates the location independently when resolving weather.
6. **`setStateAndDistrict(st, dst)`** sets a programmatic choice for the Recommendation example button. It sets the state, awaits the district list, then fills the example district.

### Shared startup code

The last block of `script.js` registers the `DOMContentLoaded` listener. It binds the mobile burger to the menu's `open` class, toggles the desktop dropdown using each clicked button's parent, and prevents the wheel from changing a focused numeric field accidentally. The wheel handler uses `{ passive: false }` because it may call `preventDefault()`. Finally, it reads `data-page` and invokes the matched controller, if present. The promise error handler logs startup failures and displays an error toast.

## Page-by-page walkthrough

| Page route | HTML file | Startup code |
| --- | --- | --- |
| `/` | [index.html](templates/index.html) | `pageControllers.index` |
| `/recommendation` | [recommendation.html](templates/recommendation.html) | `pageControllers.recommendation`, with What-If and Save Advisory helpers |
| `/ideal-conditions` | [ideal_conditions.html](templates/ideal_conditions.html) | `pageControllers.ideal_conditions` |
| `/land-check` | [land_check.html](templates/land_check.html) | `pageControllers.land_check` |
| `/profit` | [profit.html](templates/profit.html) | `pageControllers.profit` |
| `/rotation` | [rotation.html](templates/rotation.html) | `pageControllers.rotation` |
| `/government-schemes` | [schemes.html](templates/schemes.html) | `pageControllers.schemes` |
| `/saved-advisories` | [saved_advisories.html](templates/saved_advisories.html) | `pageControllers.saved_advisories` |
| `/model-performance` | [model_performance.html](templates/model_performance.html) | Inline script examined in its own section |

### Home — `pageControllers.index`

The controller calls `GET /meta` to retrieve application metadata. It puts `metadata.n_crops` in the hero statistic with ID `#h-crops`. The server gets that count from the fitted model's class list. If the API call fails, the controller logs a warning and leaves the rest of the page usable. The feature cards and navigation links are regular HTML links.

### Crop Recommendation — `pageControllers.recommendation`

**Setup and example button.** The controller finds `#predict-form` and `#fill-example`, restores the four soil values if they were saved locally, and sets up the state/district picker. The example button takes the original `defaultValue` from each soil input, so it still works after the user types or restores other values. It fills Telangana and Hyderabad through `setStateAndDistrict` and shows a toast. The user still submits the form to request a prediction.

**Form submission.** `bindSubmit` first closes the suggestion lists. The action hides any previous What-If panel, validates the selected location, and reads the four soil fields. It sends `{ N, P, K, ph, location: { state, district } }` to `POST /predict`. State and district are used by the server to resolve weather and supply location context. The ML model receives seven numeric features.

**Preparing the response for other tools.** The controller builds `baseConditions` from the submitted soil values, the weather in the result, and the state. It selects temperature, humidity, and rainfall from the server response and uses `FIELD_DEFINITIONS` defaults if those individual response values are absent. This object is the starting point for What-If. It calls `displayRecommendationResult`, calls `setupSaveAdvisory` with the original payload and result, and scrolls to `#result`.

#### `displayRecommendationResult(result, baseConditions)`

It builds a result HTML string in the following blocks. Calculations such as suitability and groundwater statistics arrive already computed from the backend.

| Block | What the JavaScript does | Where the data comes from |
| --- | --- | --- |
| **A. Weather summary** | If weather and location are present, shows district, state, temperature, humidity, annual rainfall, and seasonal rainfall. It rounds values for presentation and can fall back to `weather.rainfall` for the rainfall display. | `/predict` includes `weather` from Python. The backend uses Open-Meteo and has weather fallbacks. Seasonal rainfall in the live calculation is a proxy based on annual rainfall divided by three. |
| **B1. Out-of-range alert** | If `status === "OUT_OF_RANGE"`, shows the backend's reasons and leaves out the crop card and recommendation charts. | `predictor.py` checks each numeric feature against training bounds and checks the combination against the saved unusualness threshold. |
| **B2. Recommended crop** | Reads the first entry of `top_k`, shows name, verdict, score bar, and confidence. Uses `suitability_score` when present and otherwise formats the returned probability. It can display a list of reasons and a shortlist suggestion. | `recommend_with_agronomics` in `main.py` ranks crops using agronomic suitability, regional viability, and model scores. |
| **Schemes link** | If matching schemes exist, displays the count and links to `/government-schemes` with encoded crop, state, and district parameters. The destination currently reads crop and state for filtering. | `/predict` includes scheme matches from the scheme lookup backend. The schemes page asks again through `GET /schemes`. |
| **Groundwater panel** | If data is available, shows median depth, well count, observed range, evidence, date, and the matched district when an alias or other matching method was used. If the backend returns an unavailable record, shows its explanation. | `groundwater_observation` in `main.py` summarizes the bundled January 2026 monitoring CSV. `mbgl` means metres below ground level. It describes water depth, which is different from groundwater volume or irrigation supply. |
| **C. Diagnostics** | Displays entropy, the top-two margin, the fraction of changed noisy runs, and unusualness with its threshold. Converts fractions to percentages and uses a dash if a field is missing. This block also appears with the out-of-range alert. | Entropy, stability, and unusualness come from the predictor. For a normal recommendation, `main.py` computes the margin between the first two normalized composite scores among the leading five. When the backend returns an out-of-range predictor result directly, its diagnostic fields come from that underlying model response. |
| **D. Charts** | Adds `#c-top` and `#c-exp` canvas elements for a valid result, then draws after placing the HTML in `#result`. The first chart uses up to three crops and a 0–100 suitability axis. The second labels each feature with its value and colors positive effects green and negative effects red. | `top_k` and `explanation` come from `/predict`. The predictor estimates feature effects by replacing one feature at a time with sampled training values and comparing the selected crop's score. |

The entropy describes how spread out the Random Forest's probabilities are across crops. The margin compares the first and second ranked candidates. Stability tests the raw model's first pick over 40 slightly perturbed input sets. Unusualness is a Mahalanobis distance compared with the training-data threshold. These are different measures. The recommendation's suitability percentage is a separate agronomic score.

For example, if the panel shows **0.6445**, **3.9%**, **18%**, and **2.784 (limit 4.392)**, the model spread its scores across several crops, the top two combined ranking scores were 3.9 percentage points apart, and the raw model changed its first pick in about 7 of 40 noisy tests. The input combination was below the unusualness cutoff. Python derives that cutoff from the 99th percentile of distances in its training samples. It also checks the individual input ranges.

The function calls `setupInlineWhatIf` after placing the result if base conditions were supplied. What-If can therefore show and compare the current case even when the original model marked it out of range. The Save Advisory helper handles its own visibility check.

### Inline What-If and sensitivity sweep — `setupInlineWhatIf`

This lives in `script.js` and uses the What-If markup in [recommendation.html](templates/recommendation.html). It does not have its own page route.

**Opening and resetting the section.** The function looks up `#what-if-wrapper`, the toggle, the base summary, the change rows, two forms, and their result boxes. It returns early if the necessary wrapper elements are missing. On each new prediction it reveals the toggle, collapses the section, resets `aria-expanded`, clears old changes and sweep output, and fills the Normal Prediction card and baseline text. The toggle's callback changes the section's `hidden` state and scrolls it into view when opened.

| Function | What it does |
| --- | --- |
| `formatComparisonCrop(cropObj)` | Shows the crop name and suitability if available, otherwise its first returned probability. A missing crop becomes “No recommendation (Out of range).” |
| `renderComparisonBadge(cropObj)` | Chooses the crop result's verdict or status, replaces underscores in the label, and uses the common badge functions for the color and text. |
| `populateFeatures(select)` | Clears a feature dropdown and adds options from `MODEL_FIELDS`. The user sees a readable label and the request uses the original feature key. |
| `createChangeRow()` | Creates one `.chg` row with a feature selector, a mode selector, a numeric value, and a remove button. It fills the feature list before adding the row to `#changes`. One row is made immediately, and the Add Change button can create more. The remove callback deletes only its row. |
| `autoSetSweepBounds()` | Uses the selected feature's metadata to set From to the minimum and To to twice the default, capped at the feature maximum. The sweep begins on rainfall and resets the bounds whenever a different feature is selected. |

**Compare form — `POST /what-if`.**

1. The submit callback reads `.c-f`, `.c-m`, and `.c-v` from each `.chg` row. It skips values that cannot be parsed and builds an object such as `{ "N": { "mode": "add", "value": 10 } }`. If two rows modify the same feature, the later row supplies that feature's value. It raises an input error if no numeric changes were supplied.
2. The request is `{ base: baseConditions, changes }`. Python handles `set` by replacing the value, `add` by adding a number, and `pct` by multiplying by `1 + value / 100`. It validates and recomputes the normal and modified cases.
3. The UI shows two crop cards, reports whether the leading crop changed, lists the old and new feature values, and draws `#c-wi`. The server's `uses_suitability_scale` determines whether the comparison bars are suitability or model probability. The response field is called `probability_changes` for both cases. Each returned fraction is multiplied by 100 for the chart.
4. Errors appear in `#wi-result`. The original soil/location form and saved advisories are unaffected by a simulation.

**Sweep form — `POST /what-if/sweep`.**

1. The browser sends the same base conditions plus one feature, `start`, `end`, and integer `steps` from `#sw-f`, `#sw-a`, `#sw-b`, and `#sw-n`. Python produces equally spaced values and evaluates the classifier across the range. It checks that the start is below the end and validates the input values.
2. A set collects each distinct crop that wins at least one sweep point. For each of those crops, the line chart uses its probability at **every** point on the range. The x-axis is the selected input value, and the y-axis is the raw model's probability in percent.
3. The backend returns `tipping_points` wherever adjacent sampled values have different top crops. The UI lists those intervals and indicates when none were found. The API also returns an out-of-range flag per point. The current chart plots the probabilities and does not mark the individual flagged points.
4. The line chart goes in `#c-sw` inside `#sweep-result`. Errors are displayed in that sweep result box, separate from the Compare result.

### Ideal Conditions — `pageControllers.ideal_conditions`

The controller selects the search box `#q`, season selector `#season`, and card container `#cards`. It loads the crop list using `GET /crops` and asks for each crop's details at `GET /crops/{crop}` in parallel. The browser keeps this detail list for the page session, so searching and changing the season do not trigger more requests.

- **`renderFilteredCards()`** lowercases and trims the search. It keeps crops whose names contain the search text and whose seasons match the current filter. When nothing matches, it shows the empty-state helper.
- For every match the renderer builds a card with the crop name, duration badge, and a local image at `/static/images/crops/{crop}.jpg`. The browser may delay fetching images outside the viewport because the images use lazy loading.
- **`renderIdealConditionsDetailsHtml(c)`** adds family, seasons, and soil tags, then puts the ideal and acceptable ranges into a table using `renderTableRow`. It also displays indicative price, yield, cost, and N–P₂O₅–K₂O reference values.
- `searchInput.oninput` and `seasonFilter.onchange` both rerun the renderer. It is also called once on load to show the unfiltered results.

FastAPI gets the crop facts from [crop_data.py](src/crop_advisor/crop_data.py). It derives the ideal ranges from the 10th–90th percentiles and the acceptable ranges from the 2.5th–97.5th percentiles of that crop's dataset entries. These are useful reference ranges from the dataset. Crop Rotation has its own result cards and does not show an Ideal Conditions control.

### Land Suitability and Fertilizer — `pageControllers.land_check`

**Inputs and first request.** The controller loads the crop dropdown, restores the soil values, and binds the location picker. On submit it validates the district and soil, reads area in hectares, and rejects an area that is zero or less. It sends `{ crop, N, P, K, ph, location }` to `POST /land-check`. Python looks up the weather and scores the selected crop against agronomic ranges. The same response also includes a model-based alternative under `ml`. Area is used by the fertilizer request.

**Selecting which fertilizer plan to show.**

- The code uses the returned recommended crop if a crop exists and `result.ml.status` is usable. Otherwise it falls back to the crop the user selected.
- **`getFertilizerPlan(crop)`** sends `{ crop, N, P, K, area_ha }` to `POST /fertilizer`. This helper lives inside the submit action because it uses that submission's soil and area. Both the initial and alternate plan call it.
- **`buildSwitchButtonHtml(activeCrop)`** returns an empty string when there is no distinct alternative. Otherwise it creates a button with `data-target-crop` containing the other crop. The label tells the user which plan will be shown next.

**What appears in `#result`.** The result builder shows a weather panel if the server provided one, a gauge for the selected crop's suitability, a table of feature values and status, the fertilizer plan, and the model's opinion. The CSS custom property `--p` sets the gauge level. The feature table pairs each input value with its ideal range and badge. The model opinion has a dedicated out-of-range message. The weather panel currently uses a “Live Weather” heading even if Python returned fallback data. The source field in the JSON is the way to distinguish the two during a demo.

**`renderFertilizerPlanHtml(result, switchActionHtml)`.** This helper lays out the returned Urea, DAP, and MOP amounts, total cost, nutrient class table, basal and top-dressing schedule, sponsors, and calculation assumptions. Its nested **`soilBadge(level)`** maps `LOW`, `HIGH`, and the remaining level to visual badge names. `FERTILIZER_ROWS` supplies the keys for the nutrient table. Python does the fertilizer math. It compares the soil values to the crop's ranges, adjusts nutrient needs by the nutrient class, converts nutrients to fertilizer quantities, accounts for nitrogen supplied by DAP, scales by hectares, and estimates cost.

**`bindSwitchFertCrop()`.** This attaches the click handler to the switch button if it exists. Clicking reads `dataset.targetCrop`, makes one fertilizer request for the other crop, and replaces only `#land-fertilizer-plan`. The new HTML contains a new button element, so the handler is attached again. The land assessment held in the surrounding page remains visible. The first successful submission scrolls to `#result`.

### Profit Estimation — `pageControllers.profit`

The HTML supplies `#crop`, the state picker and its dropdown toggle, area `#area`, yield `#yld`, cost `#cost`, and `#form`. The controller fills the crop list and keeps a separate object called `liveStatesByCrop` so reopening a picker can reuse the list already loaded for that crop.

#### Crop and market-state selection

- **`loadLiveStatesForCrop(crop)`** returns an empty list if no crop is selected. Otherwise it calls `GET /market/{crop}` when a cache entry is missing. It extracts state names from `records`, trims empty values, removes duplicates with a `Set`, sorts the names, and saves them under the crop key. On failure it returns an empty list. This identifies the states represented by the returned mandi records. It does not independently verify the market coverage for every state.
- The generic autocomplete receives a **custom `getItems` callback** with `filterItems: false` because this page needs more than a substring filter. It loads the market states and general state list together. With the search box empty it shows only states represented by live records. With a query it combines live states first and then general states, removes repeated names case-insensitively, filters by the query, and marks each row “Live” or “Not live.” It has status messages for loading, empty live results, and no search matches. The suggestion list is limited to 20 results.
- The **`onSelect` callback** fills the state field. The toggle button prevents its `mousedown` from shifting focus. Its click handler closes an open list or opens the list with an empty query and focuses the box.
- **`handleCropChange()`** loads `GET /crops/{crop}` and the live-state list at the same time. The crop details set the yield and cost **placeholders**. A placeholder suggests a reference value and does not submit it as typed input. The handler runs on crop changes and once on page load.

#### Submit, response, and display

1. The form action closes suggestions and makes sure the area is greater than zero. A blank state is allowed. When the user types a state, it is matched to a full name from the live and general lists before submission.
2. The payload to `POST /profit` always has `crop`, `area_ha`, and `state`. It only includes `yield_q_ha` and `cost_per_ha` when the corresponding form values parse as numbers. The page does not supply a price override. The server chooses a live average when available, or the crop reference price otherwise. It computes low, typical, and high scenarios, the total cost, and break-even figures.
3. **`marketHtml`** displays the server's price per quintal, source and dates, and a live/reference badge. If the response has live records, it also inserts `#c-mk` and a mandi table. In that case the table lists source rows with location, arrival date, and minimum, maximum, and modal prices. The chart uses up to the first 15 records, with one series for each price type. A reference-only response still produces a profit estimate.
4. **`profitHtml`** displays the typical net profit and revenue, cost, break-even values, and a scenario table. Negative profits are displayed in red. `#c-pf` compares gross revenue and net profit for the scenarios. The bars are formatted from the API numbers, and the backend computes the revenue and profit.
5. The controller inserts both panels into `#result`, creates any available market chart and the scenario chart, then scrolls to the result. A live market price requires server-side configuration and usable external data from Agmarknet through `data.gov.in`. Reference values come from [crop_data.py](src/crop_advisor/crop_data.py).

### Crop Rotation — `pageControllers.rotation`

- On startup the controller fills the previous-crop dropdown `#crop` and restores the optional seven numeric inputs. The checkbox `#use-ml` has a change callback that shows or hides `#ml-box`. The season comes from `#season`. All values are read from [rotation.html](templates/rotation.html) and its shared input markup.
- When the form submits, it sends `previous_crop` and a `next_season` value or `null`. If the checkbox is checked it also sends `conditions` from `readFormFeatures(MODEL_FIELDS)`. Checking the box therefore adds a user-supplied soil and climate snapshot to the API request.
- `POST /rotation` applies crop rotation rules in Python. It considers the previous crop, related crop families, legumes, heavy feeders, common sequences, and the requested season. When conditions are supplied it adds the model's crop probabilities to the ranking score.
- The browser checks `response.suggestions`. For an empty list it uses the empty-state helper. Otherwise it builds cards under `#result` with ranks starting at 1, an agronomic score, season, duration, and the server's reasons, then appends the disclaimer. JavaScript displays the returned order. The current cards do not use the API's nested `ideal_conditions` data.

### Government Agricultural Schemes — `pageControllers.schemes`

The controller selects `#scheme-crop`, `#scheme-state`, `#scheme-state-suggestions`, `#schemes-form`, and `#schemes-result`. It checks that the form and output exist, then fills the crop dropdown. `URLSearchParams(window.location.search)` preselects the crop and state from an incoming link. Without those parameters the defaults are rice and Telangana. The state picker writes its chosen value to the input.

**`loadAndDisplaySchemes(cropName, stateName)`** handles both the first load and later form submits.

1. It inserts a loading panel naming the crop and state.
2. It calls `GET /schemes?crop=...&state=...`. Values are URL-encoded to support spaces and punctuation. The backend uses [schemes_db.py](src/crop_advisor/schemes_db.py) for matches based on the named crop, crop category, and selected state. Matching data comes from MySQL or the bundled seed schemes when MySQL is unavailable.
3. It reads `data.schemes` and the optional `data.notice`. Empty results show a specific message. Otherwise each item becomes a card with name, level, benefits, eligibility, application steps, and an official portal link. The result heading shows the count and the page displays any returned notice.
4. Portal links open in a separate tab, with `rel="noopener noreferrer"`. The page displays information and provides a link for the user to follow. It does not submit a scheme application.
5. Its catch block replaces the loading panel with a readable error.
6. The controller loads the initial pair once and binds the filter form to the same function. Submitting closes suggestions and uses the current crop/state or their defaults. This controller sends no advisory or farmer data.

### Saving from Recommendation — `setupSaveAdvisory`

The helper connects the latest recommendation to the separate save form. It finds `#save-advisory-wrapper`, `#save-advisory-form`, `#save-advisory-feedback`, and its button. It hides the save panel when the prediction is absent or out of range. For a usable result it reveals the form and clears any feedback from a previous submission.

1. The submit callback prevents a page reload and reads farmer name, plot name, acres, and notes. It trims text, checks that both names contain at least two characters, and requires positive acreage. An invalid field shows a toast before any API request.
2. It combines **the original soil and location** with **the returned crop, score, verdict, and weather** and the newly entered farmer and plot fields. This reuses the climate and recommendation the user just saw.
3. `POST /advisories` sends the flattened payload. Python handles validation, resolves any missing recommendation inputs, computes the fertilizer plan, and stores the record in MySQL. Saved-plan acreage is converted to hectares for the fertilizer calculation.
4. On success the UI uses `res.advisory` to display the saved ID and details, and provides a link to Saved Plans. An API failure is handled by `executeWithLoadingState` and shown in the save feedback area.

### Saved Advisories — `pageControllers.saved_advisories`

This is the main create, read, update, and delete (CRUD) page. Its HTML supplies separate create, filter, and edit forms. The initial setup stores DOM references, starts with an empty `currentItems` array, and configures `setupLocationAutocomplete("c-")` for the create form. The Add button toggles the create panel, and its Cancel button hides it.

| Function or event | What it does and why |
| --- | --- |
| **`readAdvisoryInputs(p)`** | Reads the form with prefix `c` or `e`. It returns `plot_name`, `acres`, `N`, `P`, `K`, `ph`, and `notes`. Text is trimmed and numbers are parsed. The same reader avoids repeating selectors for the create and edit forms. FastAPI applies the request schema to those values. |
| **`openEditModal(item)`** | Takes a record already in `currentItems`. It writes the row ID into `#edit-rec-id`, sets its label, fills the plot, soil, acreage, and notes, and displays the modal. This is why clicking Edit can open immediately without a request for that one record. |
| **`closeEditModal()`** | Hides the modal. Both close controls and a successful update call it. |
| **`loadDbHealth()`** | Calls `GET /db/health` and shows the database engine, host, port, and row counts for crops, schemes, farmers, and saved recommendations. An error produces a MySQL Unavailable badge in `#db-health-text`. |
| **`loadFarmers()`** | Calls `GET /farmers` and uses `data.farmers` to show farmer name, state, district, and the number of saved plans. It shows an empty message when needed. Each row's delete handler reads `data-del-farmer`, asks for confirmation, sends `DELETE /farmers/{id}`, and refreshes the page sections on success. MySQL's foreign key cascade deletes that farmer's saved plans. |
| **`loadAdvisories()`** | Reads `#q-farmer`, `#q-state`, and `#q-crop`. Nonempty values become encoded `farmer_name`, `state`, and `crop` query parameters. It requests `GET /advisories`, saves the returned array in `currentItems`, and shows the result cards or an empty-state message. |
| **Advisory card rendering and actions** | A card shows the crop and suitability, record and farmer IDs, plot and location, acreage, notes, soil values, fertilizer quantities and cost, and saved weather. Text such as farmer names and notes is escaped before incorporation into the card's HTML. The Schemes link uses encoded crop and state. Edit finds the item in `currentItems` by the ID on the clicked button. Delete confirms, calls `DELETE /advisories/{id}`, and refreshes all three sections. |
| **`refreshAll()`** | Starts `loadDbHealth`, `loadAdvisories`, and `loadFarmers` together with `Promise.all`. It runs at startup and after successful writes so the cards and database counts stay in sync with MySQL. |
| **Filter form and Reset** | The filter form calls `loadAdvisories`. Reset clears the filter form and calls the same read function. Neither action writes records. |
| **Create form** | Closes suggestions, validates the selected state and district, combines `farmer_name`, location, and `readAdvisoryInputs("c")`, then sends `POST /advisories`. Since there is no previous crop result in this flow, the server looks up weather and calculates the recommendation and fertilizer plan. Success shows a toast, closes and resets the create form, and refreshes the lists. |
| **Edit form** | Reads the hidden advisory ID and sends the fields from `readAdvisoryInputs("e")` to `PUT /advisories/{id}`. The current form submits soil values and acreage along with the text fields, so the server's recalculation branch runs and uses the **stored** weather. A direct API update containing only notes or plot name skips recalculation. On success the UI closes the modal, shows the returned crop and score, and refreshes the lists. |

The database joins saved recommendations to farmers and crops. The browser never handles SQL or DB credentials. The delete confirmation is a browser safety prompt. The current app does not implement login or per-user ownership checks on these routes.

## Model Performance script

The script in [model_performance.html](templates/model_performance.html) keeps page-specific code with its own markup. The shared JS still provides `fetchApi`, `getElement`, `renderTableRow`, `renderBarChart`, `renderGroupedBars`, `FIELD_DEFINITIONS`, `capitalizeFirstLetter`, and `showToast`.

1. **Startup.** The inline listener attaches to `DOMContentLoaded`, so it calls the shared helpers after the page and the shared script are loaded.
2. **Four requests together.** `Promise.all` waits for `GET /metrics`, `GET /metrics/classwise`, `GET /metrics/robustness`, and `GET /metrics/decision-rules`. The page uses a common catch block that logs a failure and displays a toast.
3. **Selected model and benchmark table.** `#best` displays the chosen model, tied models, and tolerance. `#cmp` gets a table head and rows built with `renderTableRow`. The chosen model row has a highlight. Cross-validation and accuracy fractions are formatted as percentages, while precision, recall, and F1 values are formatted to four decimals. The server serves the saved evaluation results from [models/metrics.json](models/metrics.json).
4. **Class-wise F1 chart.** The code excludes `accuracy`, `macro avg`, and `weighted avg` from the list of crop keys, then reads the F1 for each crop into one dataset for `#c-cw`. The chart uses a focused y-axis, from 0.90 to 1.01. F1 combines precision and recall. The axis range is a display decision.
5. **Robustness chart and summary.** `robustnessData.single_feature` supplies the feature order. JavaScript maps the features to readable labels and charts the fraction of changed predictions for noise on one feature and for a feature replaced with its mean. It multiplies the fractions by 100. `#rb-all` displays the same type of percentage for noise applied to all features. The actual perturbation tests run in [predictor.py](src/crop_advisor/predictor.py).
6. **Decision rules.** `#rules` is a `pre` block. `textContent` inserts the backend rule text and preserves indentation inside the block. The rules describe an illustrative depth-four decision tree. Crop predictions use the saved Random Forest.
7. **Static plots.** The Model Comparison and Confusion Matrix panels have ordinary `img` elements fetching `/plots/model_comparison.png` and `/plots/confusion_matrix.png`. FastAPI serves them from [plots/](plots/). They still load when browser JavaScript is disabled. A JSON confusion matrix endpoint exists, although this page displays the PNG.

For a judge, the **confusion matrix** compares actual labels and predicted labels on the evaluation data. A cell off the diagonal represents a crop that the model confused with another one. The **comparison plot** puts performance measurements from the evaluated classifiers side by side.

## API and data-source reference

A path can serve HTML on GET and accept calculations on POST. For example, `GET /land-check` opens the page, and `POST /land-check` sends the form data to Python. The HTTP method tells FastAPI which handler to use.

| Request made by the browser | Used for | Where the returned data originates |
| --- | --- | --- |
| `GET /meta` | Home crop count | Model classes and stored evaluation metadata |
| `GET /crops` and `GET /crops/{crop}` | Dropdowns, Ideal Conditions, and Profit placeholders | `crop_data.py`, plus dataset-derived ranges for a single crop |
| `GET /states` | State pickers | The state and UT list in `crop_data.py`. The backend can also cross-check the list with Agmarknet when configured. |
| `GET /districts?state=...` | District picker | An external district catalog with a fallback built from the bundled groundwater CSV |
| `POST /predict` | Recommendation card, weather, groundwater, charts, and diagnostics | The saved model, agronomic data, district weather lookup, January 2026 groundwater CSV, and scheme lookup |
| `POST /what-if` | Compare current and modified inputs | Python applies the changes, reevaluates the two cases, and returns their summaries |
| `POST /what-if/sweep` | Sampled sensitivity curve | Python steps through one feature's range and reads classifier probabilities and tipping points |
| `POST /land-check` and `POST /fertilizer` | Land assessment and fertilizer plan | Weather and crop ranges for suitability, then crop nutrient requirements, soil class, and reference prices for fertilizer |
| `GET /market/{crop}` and `POST /profit` | Market-state autocomplete, prices, and profit scenarios | Agmarknet through `data.gov.in` when available, crop reference data, and the user's area and optional yield/cost values |
| `POST /rotation` | Suggested next crops | Crop rules and reference metadata, plus optional classifier probabilities |
| `GET /schemes?crop=...&state=...` | Scheme cards | MySQL scheme records or bundled seed data |
| `GET /db/health` and `GET /farmers` | Saved Plans database status and farmer list | MySQL |
| `GET /advisories` | Search and read saved plans | MySQL joined records, optionally filtered by farmer, state, or crop |
| `POST /advisories` | Create a plan from either form | Python resolves recommendation information and calculates fertilizer, then stores the plan in MySQL |
| `PUT /advisories/{id}` | Save changes to a plan | MySQL record combined with submitted fields, with recalculation when soil or acreage is submitted |
| `DELETE /advisories/{id}` and `DELETE /farmers/{id}` | Delete a plan or a farmer | MySQL. Deleting a farmer also deletes linked plans. |
| `GET /metrics`, `GET /metrics/classwise`, `GET /metrics/robustness`, `GET /metrics/decision-rules` | Interactive Model Performance content | Stored evaluation metrics, Python robustness tests, and a shallow example tree |
| `GET /plots/model_comparison.png` and `GET /plots/confusion_matrix.png` | Two static model performance images | PNGs written to `plots/` by the training code |

FastAPI also exposes `GET /advisories/{id}` and `GET /metrics/confusion-matrix`. The edit modal uses the list already in memory, and the Model Performance page uses the PNG, so those two JSON endpoints are not called by the current UI.

### Know the six distinct sources

1. **User input.** Soil values, location, crop, area, and optional notes or simulation values come from rendered HTML inputs. They are read at submit time.
2. **Reference data.** Crop attributes, example economics, and fertilizer prices are in [crop_data.py](src/crop_advisor/crop_data.py). Crop ranges and the trained model use [Crop_recommendation.csv](data/Crop_recommendation.csv), which contains 2,200 records across 22 crops.
3. **Stored ML artifacts.** [best_model.pkl](models/best_model.pkl) is loaded as the production classifier. [ood_detector.pkl](models/ood_detector.pkl) holds training statistics for unusual-input checks. [metrics.json](models/metrics.json) supplies the saved evaluation results.
4. **External services.** The server resolves districts and weather and can query Open-Meteo and Agmarknet. A data API key, when configured, stays on the server. State names, district catalog entries, and live weather or market records are separate kinds of data.
5. **Bundled groundwater data.** [groundwater_january_2026.csv](data/groundwater_january_2026.csv) is a fixed observation snapshot. The app summarizes monitored depth to water by district.
6. **Persistent versus local storage.** MySQL holds saved plans, farmers, and scheme records. Browser `localStorage` only remembers input feature values under `ca_last`. The in-page JavaScript caches are even shorter lived and disappear when the page reloads.

## How to explain the project to a judge

### A two-minute demonstration

1. **Start with Recommendation.** Open the page, click Use Example, and submit. Point out the HTML IDs and the matching controller in `script.js`. In the browser's Network tab, open the `/predict` POST request and show the four soil values and location.
2. **Trace the server response.** Show weather, the top three crops, and, where available, groundwater or schemes in the returned JSON. Explain which numbers Python calculated and how the UI turned them into cards and charts.
3. **Show interaction without saving.** Open What-If, add a small change, and compare. The Network tab will show `base` and `changes`. Explain that this asks a new question about the same conditions without writing a farm record.
4. **Demonstrate CRUD in a configured demo database.** Save the recommendation under a demo farmer and plot, find it on Saved Plans, edit acreage or a soil input, and show the changed plan. Show the confirmation on delete and explain the effect of deleting one advisory versus deleting its farmer.
5. **Show evidence for the model.** Open Model Performance and point out the benchmark, confusion matrix, feature robustness, and the illustrative rules. Explain that the saved evaluation measures performance on the project dataset, while the application also checks unusual inputs and shows fallbacks during use.

### Likely questions and short answers

**How does JavaScript connect to HTML?**

The page has IDs, classes, and a `data-page` value. JavaScript uses selectors to read those elements, sets up events, and writes outputs to containers such as `#result`. CSS styles the generated elements.

**Why use one shared JavaScript file?**

Multiple pages need the same form handling, request errors, autocomplete behavior, and chart setup. The common functions are defined once. Each controller describes the specific request and result for its page. The Model Performance script lives in its HTML because its data loading and presentation are specific to that page.

**Which part actually predicts a crop?**

FastAPI passes the seven numeric inputs into Python's predictor after adding weather. Python loads the saved Random Forest and checks unusual conditions. The recommendation engine combines the model scores with agronomic and regional logic. JavaScript displays the server response.

**Why are state and district in the POST body if the model uses seven numbers?**

They let the server select the climate data and help with geographic context. State is also used for regional rules and scheme matching, and district is used for groundwater lookup. The classifier itself uses N, P, K, temperature, humidity, pH, and rainfall.

**Where is the database used?**

The saved-plans and farmer endpoints read and write MySQL via Python. They do not use local browser storage as the database. Scheme lookup can fall back to seed data. A prediction can be generated without first creating a saved plan.

**How do we handle invalid input or missing services?**

The browser checks soil ranges and selected locations for immediate feedback. The server also validates requests because API callers can bypass the page. Weather and market have fallback data. Database-dependent UI sections display an error if MySQL is unavailable. An unusual input combination can result in no crop recommendation.

**Can the project guarantee crop yield?**

The project estimates suitability and displays model diagnostics, reference economics, and fallbacks. The model evaluation is based on the supplied dataset, and the planning calculations depend on the data and assumptions in the request.

**Why does a chart sometimes stay hidden?**

Recommendation charts need a valid recommendation. Profit's market chart needs returned live market records. The remaining profit estimate can still use the reference price. The two model performance PNGs only require the server to serve the image files.

**What happens if I click submit again?**

For wrapped form actions the button is disabled while a request runs, and a loading class gives feedback. When a new result draws on the same chart ID, the old Chart.js object is destroyed first.

### A practical way to trace any result

Open Developer Tools and use **Network** to see the method, request body or query string, status, and JSON response. Then inspect the result in **Elements**. Find its container ID or chart canvas, search for that ID in this repository, and follow the controller to its `fetchApi` call. Finally, open the matching `@app.get`, `@app.post`, `@app.put`, or `@app.delete` in [main.py](src/crop_advisor/main.py). This lets you demonstrate the complete path from browser event to calculation or database query and back to the page.
