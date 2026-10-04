const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await page.goto('http://localhost:8080', { waitUntil: 'domcontentloaded', timeout: 5000 });
  } catch (e) {
    console.log("Nav timeout, but let's try reading anyway.");
  }

  // get localStorage
  const localStorage = await page.evaluate(() => {
    return JSON.stringify(window.localStorage);
  });

  console.log('LOCAL_STORAGE_OUTPUT:', localStorage);

  await browser.close();
})();
