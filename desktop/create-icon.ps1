# Render the vector master using Playwright and the local Windows browser.
$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
  @'
const { chromium } = require('playwright');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

async function render() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 512, height: 512 } });
    await page.goto(pathToFileURL('icon.svg').href);
    await page.screenshot({ path: 'icon.png', omitBackground: true });
    fs.copyFileSync('icon.svg', '../public/favicon.svg');
  } finally {
    await browser.close();
  }
}
render().catch(error => { console.error(error); process.exitCode = 1; });
'@ | node -
  if ($LASTEXITCODE -ne 0) { throw 'Could not build persona icons' }
} finally {
  Pop-Location
}
