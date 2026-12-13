/* All of the script's CSS. It lives in a shadow root: ChatGPT's styles cannot
   reach in and these cannot leak out, so class names can be plain words. */

export const STYLES = `
:host {
    --bg: #fff; --surface: #f7f7f8; --text: #1a1a1a; --dim: #666; --border: #e5e5e5;
    --button: #f0f0f0; --button-hover: #e0e0e0;
    color-scheme: light;
    --green: #10a37f; --amber: #d97706; --red: #ef4444; --blue: #3b82f6;
    font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
:host([data-theme="dark"]) {
    --bg: #2f2f2f; --surface: #383838; --text: #e8e8e8; --dim: #9a9a9a; --border: #4a4a4a;
    --button: #424242; --button-hover: #4f4f4f;
    color-scheme: dark;
}
* { box-sizing: border-box; margin: 0; }
button { font: inherit; color: inherit; border: 0; padding: 0; background: none; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--blue); outline-offset: 1px; }
svg { display: block; width: 100%; height: 100%; }
p { margin: 0; }

.fab {
    position: fixed; right: 40px; bottom: 30px; z-index: 2147483646;
    width: 40px; height: 40px; padding: 11px; border-radius: 50%;
    color: #fff; background: #6e6e80; box-shadow: 0 2px 10px rgba(0,0,0,.35);
    transition: transform .25s, background .25s;
}
.fab:hover { transform: scale(1.08); }
.fab.ready { background: var(--green); }
.fab.partial { background: var(--amber); }

.panel {
    position: fixed; right: 40px; bottom: 90px; z-index: 2147483646;
    width: 360px; max-width: calc(100vw - 24px); max-height: calc(100vh - 130px);
    overflow: hidden auto; scrollbar-width: thin; color: var(--text); background: var(--bg);
    border: 1px solid var(--border); border-radius: 14px; box-shadow: 0 8px 32px rgba(0,0,0,.35);
    animation: rise .2s ease-out;
}
@keyframes rise { from { opacity: 0; transform: translateY(10px); } }

header { display: flex; align-items: center; gap: 8px; padding: 14px 16px; }
header b { font-size: 15px; }
header .version { flex: 1; font-size: 11px; color: var(--dim); }
header button { width: 20px; height: 20px; opacity: .5; }
header button:hover { opacity: 1; }

section { padding: 12px 16px; border-top: 1px solid var(--border); }
section > .heading { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; font-weight: 600; }
.icon { flex: none; width: 16px; height: 16px; }

.title { margin-bottom: 8px; font-size: 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; margin-bottom: 8px; font-size: 12px; }
dt, .hint, .footnote, .empty { color: var(--dim); }
dd { margin: 0; }
.empty { padding: 4px 0 8px; text-align: center; }
.notice { margin: 4px 0 8px; padding: 8px 10px; font-size: 11.5px; border-radius: 8px;
          background: rgba(217,119,6,.12); border: 1px solid rgba(217,119,6,.45); }
.notice b { color: var(--amber); }

.row { display: flex; align-items: center; gap: 8px; min-height: 32px; }
.row > .label { flex: 1; font-weight: 500; }
.row + .row { border-top: 1px solid var(--border); }
.hint, .row-hint { font-size: 11.5px; color: var(--dim); }
.hint { margin: 6px 0 4px; }
.row-hint { margin: -5px 44px 4px 0; line-height: 1.35; }

.icon-button { flex: none; width: 30px; height: 30px; padding: 7px; border-radius: 6px; background: var(--button); }
.icon-button:hover { background: var(--button-hover); }
.footnote { display: flex; align-items: center; justify-content: space-between; margin-top: 4px; font-size: 11px; }
.footnote .icon-button { width: 22px; height: 22px; padding: 5px; }

.switch { flex: none; position: relative; width: 36px; height: 20px; border-radius: 10px; background: var(--button-hover); transition: background .2s; }
.switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%;
                 background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.3); transition: left .2s; }
.switch[aria-checked="true"] { background: var(--green); }
.switch[aria-checked="true"]::after { left: 18px; }

.segmented { display: flex; gap: 2px; padding: 3px; border: 1px solid var(--border); border-radius: 9px; background: var(--surface); }
.segmented button { flex: 1; padding: 5px 2px; border-radius: 7px; font-size: 11.5px; font-weight: 500; color: var(--dim); white-space: nowrap; }
.segmented button:hover { background: var(--button); }
.segmented button[aria-pressed="true"] { color: #fff; background: var(--green); font-weight: 600; }

.stats { display: flex; gap: 4px; }
.stats div { flex: 1; padding: 6px 2px; text-align: center; font-size: 11px; color: var(--dim); background: var(--surface); border-radius: 8px; }
.stats b { display: block; font-size: 15px; line-height: 1.3; color: var(--text); font-variant-numeric: tabular-nums; }

footer { padding: 8px 16px; text-align: center; font-size: 11px; color: var(--dim);
         background: var(--surface); border-top: 1px solid var(--border); }
kbd { padding: 1px 4px; font: inherit; font-size: 10px; border: 1px solid var(--border); border-radius: 3px; }

.toasts { position: fixed; top: 50px; right: 16px; z-index: 2147483647; display: flex; flex-direction: column; gap: 8px; pointer-events: none; }
.toast { max-width: 340px; padding: 10px 16px; border-radius: 8px; color: #fff; background: var(--blue);
         box-shadow: 0 4px 12px rgba(0,0,0,.3); overflow-wrap: anywhere; transition: opacity .3s, transform .3s; animation: rise .25s ease-out; }
.toast.success { background: var(--green); }
.toast.error { background: var(--red); }
.toast.leaving { opacity: 0; transform: translateX(20px); }
`;
