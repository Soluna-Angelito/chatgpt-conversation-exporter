/* Puts the script together. A feature is an object with these parts, all but
   `id` and `panel` optional:

     start()     at document-start, before any of ChatGPT's code has run
     ready()     once the page has a <body>
     status()    { tone, line } for the corner button
     panel()     { el, update } one section of the panel; update() runs every second
     menu()      [[label, action], …] for the userscript manager's menu
     shortcuts   [[keys, what], …] shown at the bottom of the panel
     report()    facts for the diagnostics report — never conversation content
     api         what window.__cce__.<id> offers to the console and the tests

   To add a feature: write such an object and list it here. */

import { SCRIPT_NAME, VERSION, claimPage, copiesOnPage, w } from "./core/env.js";
import { reasonOf } from "./core/log.js";
import { whenBodyExists } from "./core/navigation.js";
import { startMenu } from "./ui/menu.js";
import { startPanel } from "./ui/panel.js";
import { toast } from "./ui/toast.js";
import { exporterFeature } from "./features/exporter/index.js";
import { pasteFeature } from "./features/paste/index.js";
import { storageFeature } from "./features/storage/index.js";

const FEATURES = [exporterFeature, pasteFeature, storageFeature];

/* One broken feature must not take the others down with it. */
function runEach(step) {
    for (const feature of FEATURES) {
        try { feature[step]?.(); } catch (error) { console.error(`[${SCRIPT_NAME}] ${feature.id}.${step}:`, reasonOf(error)); }
    }
}

function diagnose() {
    const report = { version: VERSION, copiesOnPage: copiesOnPage() };
    for (const feature of FEATURES) report[feature.id] = feature.report?.();
    console.log(`[${SCRIPT_NAME}] report`, report);
    return report;
}

function main() {
    if (!claimPage()) return;
    runEach("start");

    w.__cce__ = { version: VERSION, report: diagnose };
    for (const feature of FEATURES) w.__cce__[feature.id] = feature.api;

    startMenu(() => [
        ...FEATURES.flatMap(feature => feature.menu?.() ?? []),
        ["Diagnostics report…", () => { diagnose(); toast("Report written to the browser console (F12 → Console)."); }],
    ]);

    whenBodyExists(() => {
        startPanel(FEATURES);
        runEach("ready");
        if (copiesOnPage().length > 1) {
            toast("Two versions of this script are installed. Disable the older one in your userscript manager.", "error");
        }
    });
}

main();
