// Veil landing page. Runs in <head> so the store/download switch applies before first paint.
// Config comes from the JSON block above it, which the Worker fills from STORE_URL and CONTACT_EMAIL.
(() => {
  let config = { storeUrl: '', contact: '' };
  try {
    config = { ...config, ...JSON.parse(document.getElementById('veil-config').textContent) };
  } catch {}
  window.VEIL = config;
  const root = document.documentElement;
  if (config.storeUrl) root.dataset.store = '';
  if (config.contact) root.dataset.contact = '';

  document.addEventListener('DOMContentLoaded', () => {
    const store = document.getElementById('store-link');
    if (config.storeUrl) store.href = config.storeUrl;
    const contact = document.getElementById('contact');
    if (config.contact) contact.href = `mailto:${config.contact}`;

    // Copy buttons (browsers block links to chrome:// pages).
    for (const btn of document.querySelectorAll('[data-copy]')) {
      let timer;
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.copy);
        } catch {
          const field = Object.assign(document.createElement('textarea'), { value: btn.dataset.copy });
          document.body.append(field);
          field.select();
          document.execCommand('copy');
          field.remove();
        }
        btn.dataset.copied = '';
        btn.setAttribute('aria-label', 'Copied');
        clearTimeout(timer);
        timer = setTimeout(() => {
          delete btn.dataset.copied;
          btn.setAttribute('aria-label', `Copy ${btn.dataset.copy}`);
        }, 1600);
      });
    }

    // Signup forms (notify on store launch, Veil Unlimited): idle → sending → done | error.
    for (const form of document.querySelectorAll('form[data-list]')) {
      const base = form.id.replace(/-form$/, '');
      const done = document.getElementById(`${base}-done`);
      const status = document.getElementById(`${base}-status`);
      const button = form.querySelector('button');
      const setStatus = (text, kind = '') => {
        status.textContent = text;
        status.dataset.kind = kind;
      };
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = form.email.value.trim();
        if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          setStatus("That doesn't look like an email address.", 'error');
          form.email.focus();
          return;
        }
        button.disabled = true;
        button.textContent = 'Sending';
        setStatus('');
        try {
          const res = await fetch('/v1/subscribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, website: form.website.value, list: form.dataset.list }),
          });
          if (res.ok) {
            form.hidden = true;
            done.hidden = false;
            return;
          }
          setStatus(
            res.status === 400
              ? "That doesn't look like an email address."
              : res.status === 429
                ? 'Too many tries. Wait a moment and try again.'
                : res.status === 503
                  ? "Signups aren't open right now. Try again later."
                  : "Couldn't sign you up. Try again in a moment.",
            'error',
          );
        } catch {
          setStatus("Couldn't reach the server. Check your connection and try again.", 'error');
        }
        button.disabled = false;
        button.textContent = 'Notify me';
      });
    }
  });
})();
