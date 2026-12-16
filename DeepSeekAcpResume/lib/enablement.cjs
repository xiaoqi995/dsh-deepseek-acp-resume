'use strict';

/**
 * Reads the persisted switch of the visible DSH desktop plugin row.
 *
 * The DSH Plugins page controls desktop-profile rows. Toggling a row persists
 * either:
 *   - bundle selection in profiles/desktop/package.json (dsh.profile.bundles), or
 *   - a literal `disabled: true` override in profiles/desktop/cordis.patch.yml.
 *
 * The ACP stdio process is a separate profile/process, so it reads that same
 * persisted desktop state on demand. No desktop process needs to be running
 * when UE launches `dsh --profile acp`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PACKAGE_NAME = 'dsh-plugin-deepseek-acp-resume';
const ROW_IDS = new Set(['deepseek-acp-resume']);

function resolveDshHome(env = process.env) {
  return path.resolve(env.DSH_HOME || path.join(os.homedir(), '.dsh'));
}

function unquoteYamlScalar(value) {
  let text = String(value).trim();
  // A plain YAML scalar cannot contain " #" as data here; strip trailing comments.
  const comment = text.search(/\s+#/);
  if (comment !== -1) text = text.slice(0, comment).trim();
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1);
  }
  return text;
}

/**
 * Return the last explicit `disabled` value for one of our top-level profile
 * patch rows. DSH's plugin manager emits ordinary block mappings such as:
 *
 *   - id: deepseek-acp-resume
 *     disabled: true
 *
 * Inserted rows and nested fields are ignored. This intentionally reads only
 * the simple top-level boolean override that DSH itself persists.
 */
function readRowDisabledOverride(patchText) {
  let currentId = null;
  let currentDisabled = null;
  let lastForRow;
  const flush = () => {
    if (currentId !== null && ROW_IDS.has(currentId) && currentDisabled !== null) {
      lastForRow = currentDisabled;
    }
  };
  for (const rawLine of String(patchText).split(/\r?\n/)) {
    const line = rawLine.replace(/^\uFEFF/, '');
    if (/^-\s+/.test(line)) {
      flush();
      currentId = null;
      currentDisabled = null;
      const rest = line.replace(/^-\s+/, '').trim();
      const idMatch = /^id\s*:\s*(.+)$/.exec(rest);
      if (idMatch) currentId = unquoteYamlScalar(idMatch[1]);
      continue;
    }
    if (currentId === null) continue;
    const disabledMatch = /^\s+disabled\s*:\s*(.+?)\s*$/.exec(line);
    if (disabledMatch) {
      const value = unquoteYamlScalar(disabledMatch[1]).toLowerCase();
      if (value === 'true') currentDisabled = true;
      else if (value === 'false') currentDisabled = false;
    }
  }
  flush();
  return lastForRow;
}

/**
 * Decide whether the ACP-side relay should act as enabled.
 *
 * Returns true/false when the desktop switch is available. If no desktop
 * profile exists on this machine (headless DSH), the feature defaults to on so
 * the ACP package remains usable without the management surface.
 */
function isDeepSeekAcpResumeEnabled(options = {}) {
  const env = options.env || process.env;
  const desktopProfile = options.desktopProfile || path.join(resolveDshHome(env), 'profiles', 'desktop');
  const manifestFile = path.join(desktopProfile, 'package.json');
  let manifestText;
  try {
    manifestText = fs.readFileSync(manifestFile, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return true;
    return false;
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    return false;
  }
  const bundles = manifest && manifest.dsh && manifest.dsh.profile && manifest.dsh.profile.bundles;
  if (!Array.isArray(bundles) || !bundles.includes(PACKAGE_NAME)) return false;

  let patchText = '';
  try {
    patchText = fs.readFileSync(path.join(desktopProfile, 'cordis.patch.yml'), 'utf8');
  } catch (error) {
    if (!error || error.code !== 'ENOENT') return false;
  }
  return readRowDisabledOverride(patchText) !== true;
}

module.exports = {
  PACKAGE_NAME,
  ROW_IDS,
  resolveDshHome,
  readRowDisabledOverride,
  isDeepSeekAcpResumeEnabled,
};
