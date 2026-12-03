// Dev-time default. In a container nginx answers /config.js from its own
// environment and never reaches this file — `location = /config.js` is an
// exact match and wins over the static root.
window.VEYSO_SITE_CONFIG = { appUrl: "http://localhost:8080", interestEndpoint: "" };
