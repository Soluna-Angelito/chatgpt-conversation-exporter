/* Citation markers in message text. ChatGPT wraps them in private-use characters:
   U+E200 starts one, U+E202 separates its parts, U+E201 ends it. Bare markers
   without the wrapping have been seen too. */

const PUA = "\uE200-\uE202";
const CITATION = new RegExp(
    `[${PUA}]*cite[${PUA}]*turn[${PUA}\\d]*view[${PUA}\\d]+(?:[${PUA}]*turn[${PUA}\\d]*view[${PUA}\\d]+)*[${PUA}]*`, "g");

export function stripCitations(text) {
    return text.replace(CITATION, "");
}

/* Turns markers into numbered Markdown links. One numbering runs through the
   whole document: with a fresh one per message, every "[1]" would link to the
   first message's source, because Markdown keeps the first definition. */
export function createCitationLinks() {
    const numbers = new Map();          // url → number
    let unprinted = [];
    return {
        link(text, references) {
            for (const reference of Array.isArray(references) ? references : []) {
                const marker = reference?.matched_text;
                if (typeof marker !== "string" || !marker.trim()) continue;     // " " marks a source list, not a spot
                const source = reference.items?.[0];
                if (!source?.url) { text = text.replace(marker, ""); continue; }
                if (!text.includes(marker)) continue;
                if (!numbers.has(source.url)) {
                    numbers.set(source.url, numbers.size + 1);
                    unprinted.push(`[${numbers.size}]: ${source.url} "${source.title || source.url}"`);
                }
                text = text.replace(marker, () => ` ([${source.attribution || "Source"}][${numbers.get(source.url)}])`);
            }
            return stripCitations(text);
        },
        /* Link definitions not handed out yet. */
        takeDefinitions() {
            const taken = unprinted;
            unprinted = [];
            return taken;
        },
    };
}
