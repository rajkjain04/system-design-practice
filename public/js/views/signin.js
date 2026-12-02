// Sign in: one passcode field. Shown only when the server says a passcode is needed.

import { h } from '../dom.js';

export function signInView(ctx) {
  const input = h('input', {
    type: 'password',
    id: 'passcode',
    name: 'passcode',
    class: 'input',
    autocomplete: 'current-password',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    required: true,
    'aria-describedby': 'signin-error',
  });
  const error = h('p', { class: 'form-error', id: 'signin-error', role: 'alert' });
  const button = h('button', { type: 'submit', class: 'btn primary big', text: 'Sign in' });

  const form = h(
    'form',
    { class: 'card signin', novalidate: true },
    h('h1', { text: 'System Design Drill' }),
    h('label', { for: 'passcode', text: 'Passcode' }),
    input,
    error,
    button
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    if (input.value === '') {
      error.textContent = 'Enter your passcode.';
      return;
    }
    button.disabled = true;
    button.textContent = 'Signing in…';
    error.textContent = '';
    const outcome = await ctx.signIn(input.value);
    if (outcome.ok) return; // the app has already drawn the next screen
    button.disabled = false;
    button.textContent = 'Sign in';
    error.textContent = outcome.error;
    input.select();
  });

  return { nodes: [form] };
}
