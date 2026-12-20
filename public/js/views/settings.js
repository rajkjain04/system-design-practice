// Settings: theme, round size, auto-advance, sync, sign out and reset.

import { h, segmented, toggleRow } from '../dom.js';
import { confirmAction, topBar } from './common.js';

export function settingsView(ctx) {
  const settings = ctx.settings();
  const auth = ctx.auth();
  const message = h('p', { class: 'form-error', role: 'alert' });

  const theme = segmented(
    'Theme',
    [
      { value: 'system', label: 'System' },
      { value: 'light', label: 'Light' },
      { value: 'dark', label: 'Dark' },
    ],
    settings.theme,
    (value) => {
      ctx.setSetting('theme', value);
      ctx.refresh();
    }
  );

  const roundSize = segmented(
    'Round size',
    [
      { value: 10, label: '10' },
      { value: 20, label: '20' },
      { value: 'all', label: 'All' },
    ],
    settings.roundSize,
    (value) => {
      ctx.setSetting('roundSize', value);
      ctx.refresh();
    }
  );

  // Sync line: what is waiting, and a way to try now.
  const syncText = h('span', { class: 'muted' });
  function showStatus(status) {
    if (status.state === 'synced') syncText.textContent = 'Everything is saved.';
    else if (status.state === 'syncing') syncText.textContent = 'Saving…';
    else syncText.textContent = status.waiting > 0 ? 'Offline · ' + status.waiting + ' waiting to save' : 'Offline';
  }
  showStatus(ctx.sync.status());
  ctx.watchStatus(showStatus);

  const signOutButton = h('button', { type: 'button', class: 'btn', text: 'Sign out' });
  signOutButton.addEventListener('click', async () => {
    const waiting = ctx.sync.status().waiting;
    const question = waiting > 0 ? 'Sign out? ' + waiting + ' unsaved answers may be lost.' : 'Sign out on this device?';
    if (!confirmAction(question)) return;
    signOutButton.disabled = true;
    message.textContent = '';
    const outcome = await ctx.signOut();
    if (!outcome.ok) {
      signOutButton.disabled = false;
      message.textContent = outcome.error;
    }
  });

  const resetButton = h('button', { type: 'button', class: 'btn danger', text: 'Reset all progress' });
  resetButton.addEventListener('click', async () => {
    if (!confirmAction('Erase ALL your progress? This cannot be undone.')) return;
    resetButton.disabled = true;
    message.textContent = '';
    const outcome = await ctx.resetProgress({ scope: 'all' });
    resetButton.disabled = false;
    if (outcome.ok) message.textContent = 'Progress erased.';
    else message.textContent = outcome.reason === 'offline' ? "Offline. Can't reset right now." : "Couldn't reset. Try again.";
  });

  return {
    live: false,
    onKey: (event) => {
      if (event.key === 'Escape') ctx.navigate('#/');
    },
    nodes: [
      topBar('#/', 'Home', 'Settings'),
      h(
        'div',
        { class: 'card settings-card' },
        h('div', { class: 'setting-row' }, h('span', { text: 'Theme' }), theme),
        h('div', { class: 'setting-row' }, h('span', { text: 'Round size' }), roundSize),
        toggleRow('Auto-advance when correct', settings.autoAdvance, (checked) => ctx.setSetting('autoAdvance', checked))
      ),
      h(
        'div',
        { class: 'card settings-card' },
        h(
          'div',
          { class: 'setting-row' },
          h('span', { class: 'setting-text' }, h('span', { text: 'Sync' }), syncText),
          h('button', { type: 'button', class: 'btn', text: 'Sync now', onclick: () => ctx.sync.syncNow() })
        )
      ),
      h(
        'div',
        { class: 'card settings-card' },
        auth && auth.required ? h('div', { class: 'setting-row' }, h('span', { text: 'This device' }), signOutButton) : null,
        h('div', { class: 'setting-row' }, h('span', { text: 'Start over' }), resetButton)
      ),
      message,
    ],
  };
}
