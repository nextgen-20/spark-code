import { siteConfig } from './site-config.js';
import { adConfig } from './ad-config.js';

function httpsUrl(value, host) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || (host && url.hostname !== host)) return '';
    return url.href;
  } catch {
    return '';
  }
}

const githubUrl = httpsUrl(siteConfig.githubUrl, 'github.com');
document.querySelectorAll('[data-github]').forEach((link) => {
  if (!githubUrl) return;
  link.href = githubUrl;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.hidden = false;
});

const downloadUrl = httpsUrl(siteConfig.windowsDownloadUrl);
const downloadButton = document.querySelector('[data-download]');
const downloadMeta = document.querySelector('#download-meta');
const releaseNote = document.querySelector('#hero-release-note');
if (downloadUrl && downloadButton) {
  const link = document.createElement('a');
  link.className = downloadButton.className;
  link.href = downloadUrl;
  link.textContent = 'Download for Windows';
  const arrow = document.createElement('span');
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '↓';
  link.append(' ', arrow);
  downloadButton.replaceWith(link);

  const details = [siteConfig.windowsVersion, siteConfig.windowsArchitecture]
    .filter(Boolean)
    .join(' · ');
  if (downloadMeta) downloadMeta.textContent = details || 'Windows installer · GitHub Releases';
  if (releaseNote) releaseNote.textContent = details || 'Latest Windows installer from GitHub Releases.';
}

const year = document.querySelector('#year');
if (year) year.textContent = String(new Date().getFullYear());

const menuButton = document.querySelector('.menu-toggle');
const mobileNav = document.querySelector('#mobile-nav');
if (menuButton && mobileNav) {
  menuButton.addEventListener('click', () => {
    const isOpen = menuButton.getAttribute('aria-expanded') === 'true';
    menuButton.setAttribute('aria-expanded', String(!isOpen));
    menuButton.setAttribute('aria-label', isOpen ? 'Open navigation' : 'Close navigation');
    mobileNav.hidden = isOpen;
  });
  mobileNav.addEventListener('click', (event) => {
    if (event.target instanceof HTMLAnchorElement) {
      mobileNav.hidden = true;
      menuButton.setAttribute('aria-expanded', 'false');
      menuButton.setAttribute('aria-label', 'Open navigation');
    }
  });
}

// Ads are restricted to explicit placements rendered by the browser workspace.
// The marketing homepage contains no ad slots. Google Auto ads remain disabled.
function mountConfiguredAds() {
  const client = adConfig.enabled ? String(adConfig.publisherClient || '') : '';
  if (!/^ca-pub-\\d{8,20}$/.test(client)) return;
  const configured = Object.entries(adConfig.placements || {}).filter(([, slot]) =>
    slot && slot.enabled === true && /^\\d{8,20}$/.test(String(slot.slotId || ''))
  );
  if (!configured.length) return;
  const script = document.createElement('script');
  script.async = true;
  script.crossOrigin = 'anonymous';
  script.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(client)}`;
  script.onload = () => {
    for (const [placement, slot] of configured) {
      const wrapper = document.querySelector(`[data-ad-placement="${CSS.escape(placement)}"]`);
      const unit = wrapper?.querySelector('.adsbygoogle');
      if (!wrapper || !unit) continue;
      unit.setAttribute('data-ad-client', client);
      unit.setAttribute('data-ad-slot', String(slot.slotId));
      wrapper.hidden = false;
      try { (window.adsbygoogle = window.adsbygoogle || []).push({}); }
      catch (error) { console.warn('Spark Code ad slot could not be initialized.', error); }
    }
  };
  script.onerror = () => console.warn('Spark Code ads could not load.');
  document.head.append(script);
}
mountConfiguredAds();
