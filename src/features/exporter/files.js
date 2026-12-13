/* Handing text to the person: a download or the clipboard. */

export function safeFileName(title) {
    return String(title || "conversation").replace(/[\\/:*?"<>|]+/g, "_").replace(/\s+/g, " ").trim().slice(0, 120);
}

export function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const link = Object.assign(document.createElement("a"), { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
}

export async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* older route below */ }
    const field = Object.assign(document.createElement("textarea"), { value: text });
    field.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    document.body.appendChild(field);
    field.select();
    try { return document.execCommand("copy"); } catch { return false; } finally { field.remove(); }
}
