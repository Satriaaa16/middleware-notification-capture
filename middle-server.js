import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { Connection, Client } from '@temporalio/client';
import db from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBHOOK_PORT = process.env.WEBHOOK_PORT || 3000;
const DASHBOARD_PORT = process.env.DASHBOARD_PORT || 8080;
const TEMPORAL_ADDRESS = process.env.TEMPORAL_ADDRESS || 'localhost:7233';

// Koneksi Temporal Client sekali saat start
const connection = await Connection.connect({ address: TEMPORAL_ADDRESS });
const temporalClient = new Client({ connection });

const insertLogStmt = db.prepare(`
  INSERT INTO logs (webhook_id, workflow_id, monitor_name, site_url, status)
  VALUES (@webhook_id, @workflow_id, @monitor_name, @site_url, @status)
`);

// --- Shared function untuk queue payload ke Temporal ---
async function queueWebhook(webhook, payload) {
  const timestamp = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' }) + ' WIB';
  const monitorId = payload.monitor?.id || 'test';
  const workflowId = `${webhook.slug}-${monitorId}-${Date.now()}`;
  const googleChatUrls = JSON.parse(webhook.google_chat_urls || '[]');

  insertLogStmt.run({
    webhook_id: webhook.id,
    workflow_id: workflowId,
    monitor_name: payload.monitor?.name || 'Test',
    site_url: payload.monitor?.url || null,
    status: 'QUEUED'
  });

  await temporalClient.workflow.start('uptimeAlertWorkflow', {
    taskQueue: 'uptime-kuma-sre-queue',
    workflowId,
    args: [{
      payload,
      engineerMention: webhook.engineer_mention || '<users/all>',
      timestamp,
      googleChatUrls,
      imgbbApiKey: webhook.imgbb_api_key || '',
      workflowId
    }],
  });

  return workflowId;
}

// ==================================================
// SERVER 1: WEBHOOK RECEIVER (Port 3000)
// ==================================================
const receiverApp = express();
receiverApp.use(express.json());

receiverApp.post('/webhook/:slug', async (req, res) => {
  const webhook = db.prepare('SELECT * FROM webhooks WHERE slug = ? AND enabled = 1').get(req.params.slug);
  if (!webhook) {
    return res.status(404).json({ status: 'NOT_FOUND', error: `Webhook '${req.params.slug}' not found or disabled` });
  }

  try {
    const workflowId = await queueWebhook(webhook, req.body);
    console.log(`[QUEUED] (${webhook.slug}) WorkflowId: ${workflowId}`);
    res.status(200).json({ status: 'SUCCESS_QUEUED', workflowId, route: webhook.slug });
  } catch (err) {
    console.error('[QUEUE ERROR]', err);
    res.status(500).json({ status: 'FAILED_TO_QUEUE', error: err.message });
  }
});

receiverApp.listen(WEBHOOK_PORT, '0.0.0.0', () => {
  console.log(`SRE Webhook Receiver active on port ${WEBHOOK_PORT} (/webhook/:slug)`);
});

// ==================================================
// SERVER 2: WEB DASHBOARD & REST API (Port 8080)
// ==================================================
const dashboardApp = express();
dashboardApp.use(express.json());
dashboardApp.use(express.static(path.join(__dirname, 'public')));

dashboardApp.get('/', (_req, res) => res.redirect('/webhooks'));
dashboardApp.get('/webhooks', (_req, res) => res.sendFile(path.join(__dirname, 'public/webhooks.html')));
dashboardApp.get('/tester', (_req, res) => res.sendFile(path.join(__dirname, 'public/tester.html')));
dashboardApp.get('/logs', (_req, res) => res.sendFile(path.join(__dirname, 'public/logs.html')));

// API CRUD Webhooks
dashboardApp.get('/api/webhooks', (_req, res) => {
  const rows = db.prepare('SELECT * FROM webhooks ORDER BY id DESC').all();
  res.json(rows);
});

dashboardApp.post('/api/webhooks', (req, res) => {
  const { name, slug, google_chat_urls, imgbb_api_key, engineer_mention } = req.body;
  if (!name || !slug || !Array.isArray(google_chat_urls) || !google_chat_urls.length) {
    return res.status(400).json({ error: 'name, slug, and at least one Google Chat URL are required' });
  }
  try {
    const info = db.prepare(`
      INSERT INTO webhooks (name, slug, google_chat_urls, imgbb_api_key, engineer_mention)
      VALUES (?, ?, ?, ?, ?)
    `).run(name, slug, JSON.stringify(google_chat_urls), imgbb_api_key || '', engineer_mention || '<users/all>');
    res.status(201).json({ id: info.lastInsertRowid, slug });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

dashboardApp.patch('/api/webhooks/:id', (req, res) => {
  const enabled = req.body.enabled ? 1 : 0;
  db.prepare('UPDATE webhooks SET enabled = ? WHERE id = ?').run(enabled, req.params.id);
  res.json({ ok: true });
});

dashboardApp.delete('/api/webhooks/:id', (req, res) => {
  db.prepare('DELETE FROM webhooks WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// API Tester (Proxy ke queueWebhook)
dashboardApp.post('/api/test/:slug', async (req, res) => {
  const webhook = db.prepare('SELECT * FROM webhooks WHERE slug = ? AND enabled = 1').get(req.params.slug);
  if (!webhook) {
    return res.status(404).json({ error: `Webhook '${req.params.slug}' not found or disabled` });
  }
  try {
    const workflowId = await queueWebhook(webhook, req.body);
    res.json({ status: 'SUCCESS_QUEUED', workflowId, route: webhook.slug });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// API Isolated Logs
dashboardApp.get('/api/logs', (req, res) => {
  const { slug } = req.query;
  const rows = slug
    ? db.prepare(`
        SELECT l.*, w.slug, w.name AS webhook_name
        FROM logs l
        JOIN webhooks w ON l.webhook_id = w.id
        WHERE w.slug = ?
        ORDER BY l.id DESC LIMIT 100
      `).all(slug)
    : db.prepare(`
        SELECT l.*, w.slug, w.name AS webhook_name
        FROM logs l
        LEFT JOIN webhooks w ON l.webhook_id = w.id
        ORDER BY l.id DESC LIMIT 100
      `).all();
  res.json(rows);
});

dashboardApp.listen(DASHBOARD_PORT, '0.0.0.0', () => {
  console.log(`SRE Web Dashboard active on http://localhost:${DASHBOARD_PORT}`);
});

// Auto-flush execution logs older than 10 days (runs on startup & every 24 hours)
const RETENTION_DAYS = parseInt(process.env.LOG_RETENTION_DAYS || '10', 10);
function flushOldLogs() {
  try {
    const info = db.prepare(`DELETE FROM logs WHERE created_at < datetime('now', ?)`).run(`-${RETENTION_DAYS} days`);
    if (info.changes > 0) {
      console.log(`[LOG FLUSH] Deleted ${info.changes} log(s) older than ${RETENTION_DAYS} days.`);
    }
  } catch (err) {
    console.error('[LOG FLUSH ERROR]', err.message);
  }
}
flushOldLogs();
setInterval(flushOldLogs, 24 * 60 * 60 * 1000);

// Graceful shutdown
const shutdown = (signal) => {
  console.log(`[middle-server] Received ${signal}, closing servers...`);
  try {
    if (typeof webhookServer !== 'undefined' && webhookServer?.close) {
      webhookServer.close();
    }
    if (typeof dashboardServer !== 'undefined' && dashboardServer?.close) {
      dashboardServer.close();
    }
    if (typeof db !== 'undefined' && db?.close) {
      db.close();
    }
  } finally {
    process.exit(0);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
