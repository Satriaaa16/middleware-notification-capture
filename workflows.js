import { proxyActivities } from '@temporalio/workflow';

const { captureAndUpload, dispatchGoogleChat } = proxyActivities({
  startToCloseTimeout: '45 seconds',
  retry: {
    initialInterval: '3s',
    backoffCoefficient: 2,
    maximumAttempts: 4,
  },
});

export async function uptimeAlertWorkflow({ payload, engineerMention, timestamp, googleChatUrls, imgbbApiKey, workflowId }) {
  const heartbeatStatus = payload.heartbeat?.status;
  const msgText = (payload.msg || payload.heartbeat?.msg || '').toLowerCase();

  const isDown = heartbeatStatus === 0 || msgText.includes('down') || msgText.includes('fail') || msgText.includes('expire');
  const isTest = msgText.includes('testing') || (!payload.heartbeat && !msgText.includes('up'));

  const rawErrorMsg = payload.heartbeat?.msg || payload.msg || (isDown ? 'Service Down / Timeout' : 'HTTP 200 OK');

  const domainMatch = rawErrorMsg.match(/([a-zA-Z0-9-]+\.[a-zA-Z]{2,}(?:\.[a-zA-Z]{2,})?)/);
  const extractedDomain = domainMatch ? domainMatch[1] : null;

  const siteUrl = payload.monitor?.url
    || (extractedDomain ? `https://${extractedDomain}` : 'https://google.com');

  const monitorName = payload.monitor?.name
    || (extractedDomain ? `Domain/SSL Alert (${extractedDomain})` : 'Production Service');

  const { imageUrl, pageStatusCode } = await captureAndUpload({
    siteUrl,
    imgbbApiKey,
    workflowId
  });

  const displayErrorMsg = (isDown || isTest)
    ? (pageStatusCode >= 400 ? `${rawErrorMsg} (HTTP ${pageStatusCode})` : rawErrorMsg)
    : 'HTTP 200 OK / Service Operational';

  let googleChatPayload;

  if (isDown || isTest) {
    googleChatPayload = {
      text: `🚨 *[INCIDENT ALERT]* ${monitorName} is DOWN!`,
      cardsV2: [
        {
          cardId: 'sreIncidentDownCard',
          card: {
            header: {
              title: `🔴 INCIDENT: ${monitorName}`,
              subtitle: `Severity: HIGH | Service Unavailable`,
              imageUrl: 'https://fonts.gstatic.com/s/i/short-term/release/googlesymbols/error/default/48px.svg',
              imageType: 'CIRCLE'
            },
            sections: [
              {
                widgets: [
                  ...(imageUrl ? [{
                    image: {
                      imageUrl: imageUrl,
                      altText: `Visual Evidence for ${siteUrl}`
                    }
                  }] : []),
                  {
                    textParagraph: {
                      text: `<b>Target URL:</b> <a href="${siteUrl}">${siteUrl}</a><br>` +
                            `<b>Error Detail:</b> <code>${displayErrorMsg}</code><br>` +
                            `<b>Timestamp:</b> ${timestamp}<br>` +
                            `<b>Message:</b> Tolong di cek ${engineerMention}.`
                    }
                  }
                ]
              }
            ]
          }
        }
      ]
    };
  } else {
    googleChatPayload = {
      text: `✅ *[RESOLVED]* ${monitorName} is BACK ONLINE`,
      cardsV2: [
        {
          cardId: 'sreIncidentRecoveryCard',
          card: {
            header: {
              title: `🟢 RESOLVED: ${monitorName}`,
              subtitle: `Status: Operational | Health Check Passed`,
              imageUrl: 'https://fonts.gstatic.com/s/i/short-term/release/googlesymbols/check_circle/default/48px.svg',
              imageType: 'CIRCLE'
            },
            sections: [
              {
                widgets: [
                  ...(imageUrl ? [{
                    image: {
                      imageUrl: imageUrl,
                      altText: `Recovery State for ${siteUrl}`
                    }
                  }] : []),
                  {
                    textParagraph: {
                      text: `<b>Target URL:</b> <a href="${siteUrl}">${siteUrl}</a><br>` +
                            `<b>Status:</b> Service normal & responding correctly.<br>` +
                            `<b>Resolved At:</b> ${timestamp}`
                    }
                  }
                ]
              }
            ]
          }
        }
      ]
    };
  }

  await dispatchGoogleChat({ googleChatPayload, googleChatUrls, workflowId });
}
