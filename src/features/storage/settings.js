import { createSettings } from "../../core/settings.js";
import { createLog } from "../../core/log.js";

export const storageSettings = createSettings("__cce_storage__", raw => ({
    dropSearchCache: raw.dropSearchCache ?? true,
    batchDrafts: raw.batchDrafts ?? true,
    debug: !!raw.debug,
}));

export const storageLog = createLog("storage", () => storageSettings.value.debug);
