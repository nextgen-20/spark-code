// Public AdSense placement configuration for the Spark Code browser workspace.
// Keep disabled until the browser app is ready, Google approves the publisher account,
// and the site is policy-ready. Never put secrets or private API keys here.
export const adConfig = Object.freeze({
  enabled: false,
  publisherClient: '', // Example format: ca-pub-0000000000000000
  placements: Object.freeze({
    'web-workspace-top': Object.freeze({ enabled: false, slotId: '' }),
    'web-workspace-sidebar': Object.freeze({ enabled: false, slotId: '' }),
  }),
});
