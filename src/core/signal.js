/* "Something the user can see may have changed." Features emit it, the UI
   redraws. Neither side needs to know about the other. */

const listeners = new Set();

export const changed = {
    on(listener) { listeners.add(listener); },
    emit() { for (const listener of listeners) listener(); },
};
