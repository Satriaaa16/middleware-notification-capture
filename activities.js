import puppeteer from 'puppeteer';
import FormData from 'form-data';
import fetch from 'node-fetch';
import fs from 'fs';
import db from './db.js';

const updateLogStmt = db.prepare(`
  UPDATE logs
  SET status = @status,
      site_url = COALESCE(@site_url, site_url),
      image_url = COALESCE(@image_url, image_url),
      error_message = @error_message,
      updated_at = datetime('now', 'localtime')
  WHERE workflow_id = @workflow_id
`);

// Activity 1: Capture Screenshot & Upload ke ImgBB
export async function captureAndUpload({ siteUrl, imgbbApiKey, workflowId }) {
  const fileName = `/tmp/screenshot_${Date.now()}_${Math.random().toString(36).substring(7)}.png`;
  let pageStatusCode = 200;
  let browser;

  try {
    const launchOptions = {
      headless: 'new',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--ignore-certificate-errors',
        '--window-size=1366,768',
        '--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
      ]
    };

    // Jika ada env CHROME_PATH (Docker / custom), pakai itu; jika tidak, fallback ke Chrome lokal
    if (process.env.CHROME_PATH) {
      launchOptions.executablePath = process.env.CHROME_PATH;
    } else if (fs.existsSync('/home/alaneee/.cache/puppeteer/chrome/linux-127.0.6533.88/chrome-linux64/chrome')) {
      launchOptions.executablePath = '/home/alaneee/.cache/puppeteer/chrome/linux-127.0.6533.88/chrome-linux64/chrome';
    }

    browser = await puppeteer.launch(launchOptions);
    const page = await browser.newPage();
    await page.setViewport({ width: 1366, height: 768 });

    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url().toLowerCase();
      if (url.includes('onetrust') || url.includes('cookielaw') || url.includes('cookiebot') || url.includes('google-analytics')) {
        req.abort();
      } else {
        req.continue();
      }
    });

    try {
      const response = await page.goto(siteUrl, { waitUntil: 'networkidle2', timeout: 25000 });
      if (response) pageStatusCode = response.status();
      // Jeda ekstra agar SPA/JS selesai render sebelum screenshot
      await new Promise((r) => setTimeout(r, 2000));
    } catch (e) {
      console.log(`[WARN] Screenshot capture fallback: ${e.message}`);
    }

    await page.evaluate(() => {
      const selectors = ['#onetrust-banner-sdk', '#onetrust-consent-sdk', '#cybotcookiebotdialog', '[id*="cookie"]', '[class*="cookie"]'];
      selectors.forEach(s => document.querySelectorAll(s).forEach(el => el.remove()));
    });

    await page.screenshot({ path: fileName, type: 'png', fullPage: false });
  } finally {
    if (browser) await browser.close();
  }

  let imageUrl = null;
  if (imgbbApiKey) {
    try {
      const form = new FormData();
      form.append('image', fs.createReadStream(fileName));
      const imgbbRes = await fetch(`https://api.imgbb.com/1/upload?key=${imgbbApiKey}`, { method: 'POST', body: form });
      const imgbbData = await imgbbRes.json();
      imageUrl = imgbbData?.data?.display_url || imgbbData?.data?.url || null;
    } catch (uploadErr) {
      console.error('[ERROR Upload ImgBB]', uploadErr.message);
    }
  }

  if (fs.existsSync(fileName)) fs.unlinkSync(fileName);

  if (workflowId) {
    updateLogStmt.run({
      workflow_id: workflowId,
      status: 'DISPATCHING',
      site_url: siteUrl,
      image_url: imageUrl,
      error_message: null
    });
  }

  return { imageUrl, pageStatusCode };
}

// Activity 2: Kirim Payload SRE Card ke semua Google Chat Webhook milik route ini
export async function dispatchGoogleChat({ googleChatPayload, googleChatUrls, workflowId }) {
  const urls = Array.isArray(googleChatUrls) ? googleChatUrls.filter(Boolean) : [googleChatUrls].filter(Boolean);

  if (urls.length === 0) {
    const err = 'No Google Chat webhook URLs configured for this route';
    if (workflowId) {
      updateLogStmt.run({ workflow_id: workflowId, status: 'FAILED', site_url: null, image_url: null, error_message: err });
    }
    throw new Error(err);
  }

  try {
    await Promise.all(
      urls.map(async (url) => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(googleChatPayload)
        });

        if (!res.ok) {
          const errBody = await res.text();
          throw new Error(`Google Chat API error (${res.status}): ${errBody}`);
        }
      })
    );

    if (workflowId) {
      updateLogStmt.run({
        workflow_id: workflowId,
        status: 'COMPLETED',
        site_url: null,
        image_url: null,
        error_message: null
      });
    }
  } catch (err) {
    if (workflowId) {
      updateLogStmt.run({
        workflow_id: workflowId,
        status: 'FAILED',
        site_url: null,
        image_url: null,
        error_message: err.message
      });
    }
    throw err;
  }
}
