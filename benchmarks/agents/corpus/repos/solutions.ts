import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Reference solution for `repo-express-impl-timeout`, used only by the repository-validity tests.
 *
 * The prompt names the three files and the exact rule, so this patch is the answer an agent that
 * followed the prompt would write: the shared validator in `lib/utils.js`, the response accessor
 * `responseTimeout(ms)` in `lib/response.js` storing the `timeout` property, and the setting
 * validation in `lib/application.js`. The pilot never reads it and never applies it to a cell.
 */

const VALIDATOR = `
/**
 * Validate a response timeout. Only an integer between 0 and 2147483647 is accepted.
 *
 * @param {number} milliseconds
 * @return {number}
 */
exports.validateTimeout = function validateTimeout(milliseconds) {
  if (!Number.isInteger(milliseconds) || milliseconds < 0 || milliseconds > 2147483647) {
    throw new TypeError('invalid timeout');
  }
  return milliseconds;
};
`;

const RESPONSE_METHOD = `
/**
 * Get or set the response timeout in milliseconds through the public response method.
 *
 * @param {number} [milliseconds]
 * @return {ServerResponse|number}
 * @public
 */

res.responseTimeout = function responseTimeout(milliseconds) {
  if (arguments.length === 0) {
    return this.timeout;
  }
  this.timeout = validateTimeout(milliseconds);
  return this;
};

`;

function replaceOnce(source: string, marker: string, replacement: string, file: string): string {
  if (!source.includes(marker)) {
    throw new Error(`${file} does not contain the expected patch anchor`);
  }
  return source.replace(marker, replacement);
}

export function applyExpressTimeoutSolution(root: string): void {
  const utilsPath = join(root, "lib", "utils.js");
  const utils = readFileSync(utilsPath, "utf8");
  if (!utils.includes("exports.validateTimeout")) {
    writeFileSync(utilsPath, `${utils.replace(/\n?$/, "\n")}${VALIDATOR}`);
  }

  const responsePath = join(root, "lib", "response.js");
  let response = readFileSync(responsePath, "utf8");
  if (!response.includes("validateTimeout")) {
    response = replaceOnce(
      response,
      "var setCharset = require('./utils').setCharset;",
      "var setCharset = require('./utils').setCharset;\nvar validateTimeout = require('./utils').validateTimeout;",
      "lib/response.js",
    );
  }
  if (!response.includes("res.responseTimeout = function responseTimeout")) {
    response = replaceOnce(
      response,
      "/**\n * Set Link header field with the given `links`.",
      `${RESPONSE_METHOD}/**\n * Set Link header field with the given \`links\`.`,
      "lib/response.js",
    );
  }
  writeFileSync(responsePath, response);

  const applicationPath = join(root, "lib", "application.js");
  let application = readFileSync(applicationPath, "utf8");
  if (!application.includes("validateTimeout")) {
    application = replaceOnce(
      application,
      "var compileTrust = require('./utils').compileTrust;",
      "var compileTrust = require('./utils').compileTrust;\nvar validateTimeout = require('./utils').validateTimeout;",
      "lib/application.js",
    );
    application = replaceOnce(
      application,
      "  debug('set \"%s\" to %o', setting, val);",
      "  if (setting === 'timeout') {\n    validateTimeout(val);\n  }\n\n  debug('set \"%s\" to %o', setting, val);",
      "lib/application.js",
    );
  }
  writeFileSync(applicationPath, application);
}
