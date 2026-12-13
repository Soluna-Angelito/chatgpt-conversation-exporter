/* Cutting a text into pieces whose concatenation is exactly the original. */

/* Where the piece starting at `start` should end: at most `max` units long,
   after a newline or space if one is near, never inside a surrogate pair. */
export function chunkEnd(text, start, max) {
    let end = Math.min(start + max, text.length);
    if (end === text.length) return end;

    const lookback = Math.min(2048, Math.max(1, max >> 2));
    for (const separator of ["\n", " "]) {
        const at = text.lastIndexOf(separator, end - 1);
        if (at > start && end - at <= lookback) { end = at + 1; break; }
    }

    const splitsPair = /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end]);
    return splitsPair && end - 1 > start ? end - 1 : end;
}

export function splitText(text, max) {
    const chunks = [];
    for (let start = 0; start < text.length;) {
        const end = chunkEnd(text, start, max);
        chunks.push(text.slice(start, end));
        start = end;
    }
    return chunks;
}
