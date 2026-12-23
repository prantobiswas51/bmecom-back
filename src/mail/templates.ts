import { appName } from './app-name.js';
const BRAND = '#2a1458';
const ACCENT = '#ffb51f';
const MUTED = '#645a80';

const escape = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface ActionEmail {
  /** Where the logo and the shop links point, e.g. https://bongomaker.com */
  siteUrl: string;
  /** Big heading inside the card. */
  heading: string;
  /** What the email is about, one or two sentences. */
  intro: string;
  buttonLabel: string;
  link: string;
  /** Small print under the button, such as how long the link lasts. */
  note: string;
}

/** A branded "do this one thing" email: logo, heading, one button, small print. Tables and inline CSS only, so every mail app shows it. */
export function actionEmail(m: ActionEmail): { text: string; html: string } {
  const link = escape(m.link);
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(m.heading)}</title></head>
<body style="margin:0;padding:0;background:#f1f0f6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escape(m.intro)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f0f6;padding:24px 12px;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;">
      <tr><td align="center" style="padding:8px 0 18px;">
        <a href="${escape(m.siteUrl)}" style="text-decoration:none;"><img src="${escape(m.siteUrl)}/bongomaker.png" alt="${escape(appName())}" width="160" style="display:block;border:0;height:auto;max-width:160px;font:700 22px Arial,sans-serif;color:${BRAND};"></a>
      </td></tr>
      <tr><td style="background:#ffffff;border:1px solid #dedce8;border-radius:14px;overflow:hidden;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="height:5px;background:${ACCENT};line-height:5px;font-size:0;">&nbsp;</td></tr>
          <tr><td style="padding:30px 30px 8px;font-family:Outfit,'Century Gothic',Arial,sans-serif;">
            <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;color:${BRAND};">${escape(m.heading)}</h1>
            <p style="margin:0;font-size:15px;line-height:1.6;color:#1f1240;">${escape(m.intro)}</p>
          </td></tr>
          <tr><td align="center" style="padding:22px 30px 10px;">
            <a href="${link}" style="display:inline-block;background:${ACCENT};color:${BRAND};font:700 15px Outfit,'Century Gothic',Arial,sans-serif;text-decoration:none;padding:13px 30px;border-radius:999px;">${escape(m.buttonLabel)}</a>
          </td></tr>
          <tr><td style="padding:8px 30px 28px;font-family:Outfit,'Century Gothic',Arial,sans-serif;">
            <p style="margin:0 0 14px;font-size:13px;line-height:1.5;color:${MUTED};">${escape(m.note)}</p>
            <p style="margin:0;font-size:12px;line-height:1.5;color:${MUTED};border-top:1px solid #dedce8;padding-top:14px;">Button not working? Copy this address into your browser:<br><a href="${link}" style="color:${BRAND};word-break:break-all;">${link}</a></p>
          </td></tr>
        </table>
      </td></tr>
      <tr><td align="center" style="padding:18px 8px 0;font-family:Outfit,'Century Gothic',Arial,sans-serif;font-size:12px;line-height:1.6;color:${MUTED};">
        ${escape(appName())} &middot; IoT devices and creative hardware<br>
        <a href="${escape(m.siteUrl)}" style="color:${MUTED};">${escape(m.siteUrl.replace(/^https?:\/\//, ''))}</a>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  const text = `${m.heading}\n\n${m.intro}\n\n${m.buttonLabel}: ${m.link}\n\n${m.note}\n\n${appName()} - ${m.siteUrl}`;
  return { text, html };
}
