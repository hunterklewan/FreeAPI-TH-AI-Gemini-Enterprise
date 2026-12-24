#!/usr/bin/env node
// Save Gemini Enterprise (TH-AI Passport) credentials for the local API server.
// Inputs: raw Cookie header, cURL command, JSON {cookies,csesidx,tenant_id}, or --cdp.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  parseCredentialInput,
  serializeAuthState,
  syncFromCDP,
  validateAuthState,
  verifyDiscoveryEngineAuth,
} from "./src/auth.mjs";

const AUTH_FILE =
  process.env.GE_AUTH_FILE ||
  path.join(os.homedir(), ".gemini_enterprise_auth.json");

function usage() {
  console.log(`Usage:
  node login.mjs --cookie "<Cookie: ...>"     Save from a Cookie header
  node login.mjs --curl "<curl ... -H ...>"  Save by parsing a cURL command
  node login.mjs --json '<json>'             Save from JSON {cookies,csesidx,tenant_id}
  node login.mjs --cdp [port]                Read cookies from a Chrome CDP endpoint
  node login.mjs                            Read credential text from stdin

Options:
  --no-verify   Skip the live Google getoxsrf verification (offline/testing)
  --force       Save even when verification fails or cookies look incomplete
  --help        Show this help

Auth file (mode 600): ${AUTH_FILE}
`);
}

const args = process.argv.slice(2);
let mode = "input";
let input = null;
let verify = true;
let force = false;
let cdpPort = Number(process.env.AIPASS_CDP_PORT || 9222);

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--help" || a === "-h") {
    usage();
    process.exit(0);
  } else if (a === "--cdp") {
    mode = "cdp";
    if (args[i + 1] && /^\d+$/.test(args[i + 1])) cdpPort = Number(args[++i]);
  } else if (a === "--no-verify") {
    verify = false;
  } else if (a === "--force") {
    force = true;
  } else if (
    a === "--cookie" ||
    a === "--curl" ||
    a === "--json" ||
    a === "--input"
  ) {
    const value = args[++i];
    if (value === undefined) {
      console.error(`Missing value after ${a}`);
      process.exit(1);
    }
    input = value;
  } else if (!input) {
    input = a;
  } else {
    input = input + " " + a;
  }
}

let state;
if (mode === "cdp") {
  console.log(`Reading Google cookies from CDP port ${cdpPort}...`);
  state = await syncFromCDP({
    port: cdpPort,
    host: "127.0.0.1",
    timeoutMs: 8000,
    fallbackKeychain: false,
  });
  if (!state) {
    console.error(
      `Could not read valid Google cookies from CDP port ${cdpPort}. ` +
        "Make sure the browser was launched with remote debugging enabled and is logged in to Gemini Enterprise / TH-AI Passport."
    );
    process.exit(1);
  }
} else {
  if (input === null) {
    if (process.stdin.isTTY) {
      usage();
      process.exit(1);
    }
    input = fs.readFileSync(0, "utf8").trim();
  }
  if (!input || !input.trim()) {
    console.error("No credential input provided.");
    usage();
    process.exit(1);
  }
  state = parseCredentialInput(input);
}

const localCheck = validateAuthState(state);
if (!localCheck.ok) {
  console.error(
    `Missing required Google session cookies: ${localCheck.missing.join(", ") || "none matched"}.`
  );
  if (!force) {
    console.error("Paste a full Cookie header from gemini.google.com / vertexaisearch.cloud.google, or use --force to save anyway.");
    process.exit(1);
  }
}

if (verify) {
  console.log("Verifying cookies against Google Discovery Engine...");
  const result = await verifyDiscoveryEngineAuth(state, { timeoutMs: 15000 });
  if (!result.ok) {
    console.error(`Verification failed: ${result.error}`);
    if (!force) {
      console.error("Use --no-verify (or --force) to save these cookies anyway.");
      process.exit(1);
    }
    console.error("Saving unverified credentials because --force was given.");
  } else {
    console.log("Verification OK.");
  }
}

try {
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
  fs.writeFileSync(AUTH_FILE, serializeAuthState(state) + "\n", {
    mode: 0o600,
  });
  try {
    fs.chmodSync(AUTH_FILE, 0o600);
  } catch {}
} catch (err) {
  console.error(`Cannot write ${AUTH_FILE}: ${err?.message || err}`);
  process.exit(1);
}

console.log(`Saved auth to ${AUTH_FILE} (mode 600)`);
console.log(`Cookies: ${Object.keys(state.cookies).join(", ") || "(none)"}`);
console.log(
  `csesidx=${state.csesidx} tenant_id=${state.tenant_id} expires_at=${state.expires_at || "unknown"}`
);
console.log("The API server reloads this file automatically on the next request.");
