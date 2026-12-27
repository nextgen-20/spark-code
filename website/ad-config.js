// Public AdSense placement configuration for the Spark Code marketing website.
// Keep disabled until Google approves the publisher account and the site is policy-ready.
// Never place secrets or private API keys in this file.
export const adConfig = Object.freeze({
  enabled: false,
  publisherClient: '', // Example format: ca-pub-0000000000000000
  placements: Object.freeze({
    'home-after-hero': Object.freeze({ enabled: false, slotId: '' }),
    'home-before-footer': Object.freeze({ enabled: false, slotId: '' }),
  }),
});
