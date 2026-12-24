// Example config for the local-only cookie sync extension.
// Copy to config.js and set apiKey to the key in ~/.gemini_enterprise_api_key
// (or GE_API_KEY_FILE). Never commit config.js.
globalThis.GESYNC_CONFIG = {
  serverUrl: "http://127.0.0.1:8095",
  apiKey: "PUT_LOCAL_API_KEY_HERE",
  verify: true,
};
