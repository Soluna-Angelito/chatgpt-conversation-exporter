import { createSettings, readLocalFlag } from "../../core/settings.js";
import { createLog } from "../../core/log.js";

export const exportSettings = createSettings("__cce_export__", raw => ({
    includeThinking: !!raw.includeThinking,
    debug: !!raw.debug,
}), () => ({
    includeThinking: readLocalFlag("__cce_think__"),        // where 2.x kept these
    debug: readLocalFlag("__cce_capdbg__"),
}));

export const captureLog = createLog("capture", () => exportSettings.value.debug);
