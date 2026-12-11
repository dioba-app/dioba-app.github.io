'use strict';
/*
 * The emails Dioba sends: the login link and a collaborator's statement. Each has an HTML version in the site's
 * design and a plain-text version. Email apps ignore stylesheets and most layout, so the HTML uses tables and
 * inline styles, and the logo is a PNG (Gmail and Outlook don't show SVG). Everything a person typed goes through esc().
 */

const BASE = 'https://dioba.app';
const C = { paper: '#F6F7F9', surface: '#FFFFFF', ink: '#1A2740', soft: '#4A5670', line: '#DCE1E8', rule: '#ECEFF3', primary: '#22797A', tint: '#E6F1F1' };
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const money = (c, cur) => (c < 0 ? '-' : '') + cur + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n) => (Math.round(Number(n) * 100) / 100).toString() + '%';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (ym) => MONTHS[+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4);

const p = (html, extra = '') => '<p style="margin:0 0 16px;font:15px/1.55 ' + FONT + ';color:' + C.soft + ';' + extra + '">' + html + '</p>';

function button(url, label) {
  return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr>' +
    '<td style="border-radius:8px;background:' + C.primary + '"><a href="' + esc(url) + '" style="display:inline-block;padding:13px 24px;font:600 15px/1 ' + FONT +
    ';color:#FFFFFF;text-decoration:none;border-radius:8px">' + esc(label) + '</a></td></tr></table>';
}

/** The frame every email shares: logo, a white card, and a small footer. */
function frame({ title, preheader, body, footer }) {
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>' + esc(title) + '</title></head>' +
    '<body style="margin:0;padding:0;background:' + C.paper + '">' +
    '<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">' + esc(preheader) + '&#8199;&#65279;&#847;'.repeat(20) + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + C.paper + '"><tr><td align="center" style="padding:32px 16px">' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">' +
    '<tr><td style="padding:0 4px 20px"><a href="' + BASE + '/"><img src="' + BASE + '/assets/email-logo.png" width="110" height="32" alt="Dioba" style="display:block;border:0;width:110px;height:auto"></a></td></tr>' +
    '<tr><td style="background:' + C.surface + ';border:1px solid ' + C.line + ';border-radius:12px;padding:32px 28px">' + body + '</td></tr>' +
    '<tr><td style="padding:20px 4px 0;font:12px/1.6 ' + FONT + ';color:' + C.soft + '">' + footer + '</td></tr>' +
    '</table></td></tr></table></body></html>';
}

const h1 = (text) => '<h1 style="margin:0 0 16px;font:700 22px/1.3 ' + FONT + ';color:' + C.ink + '">' + text + '</h1>';
const fallback = (url) => p('Button not working? Paste this link into your browser:<br><a href="' + esc(url) + '" style="color:' + C.primary + ';word-break:break-all">' + esc(url) + '</a>', 'font-size:13px;margin:0');
const ownSplit = 'Sharing revenue on your own game? Work out your team\'s split with the free calculator: <a href="' + BASE + '/calculator/" style="color:' + C.soft + '">dioba.app/calculator</a>';
const ownSplitText = 'Sharing revenue on your own game? Work out your team\'s split with the free calculator: ' + BASE + '/calculator/';
const dioFooter = 'Dioba: revenue-share statements for indie game teams · <a href="' + BASE + '/" style="color:' + C.soft + '">dioba.app</a>';

/** The login link email. */
function login({ email, link }) {
  const subject = 'Your Dioba login link';
  const text = 'Log in to Dioba Sync\n\nOpen this link to log in as ' + email + ':\n' + link +
    '\n\nThe link works once, for 15 minutes. If you didn\'t ask for it, you can ignore this email: nobody can log in without the link.\n\nDioba · dioba.app';
  const html = frame({
    title: subject, preheader: 'Log in to Dioba Sync. The link works once, for 15 minutes.',
    body: h1('Log in to Dioba Sync') + p('Press the button to log in as <b style="color:' + C.ink + '">' + esc(email) + '</b>.') +
      button(link, 'Log in to Dioba') +
      p('The link works once, for 15 minutes. If you didn\'t ask for it, you can ignore this email: nobody can log in without the link.') + fallback(link),
    footer: 'You got this because someone asked to log in to Dioba Sync with this address.<br>' + dioFooter
  });
  return { subject, text, html };
}

/** The sign-up confirmation: the link creates the studio's account and logs them in. */
function signup({ email, studio, link }) {
  const subject = 'Confirm your Dioba Sync account';
  const text = 'Welcome to Dioba Sync\n\nOpen this link to create the account for ' + studio + ' (' + email + ') and log in:\n' + link +
    '\n\nThe link works once, for 60 minutes. If you didn\'t sign up, ignore this email: no account is made without the link.' +
    '\n\nDioba Sync is in an early beta: expect bugs, and check every amount yourself before you pay anyone. Found a problem? Reply to this email.\n\nDioba · dioba.app';
  const html = frame({
    title: subject, preheader: 'One click to create your Dioba Sync account. The link works once, for 60 minutes.',
    body: h1('Welcome to Dioba Sync') + p('Press the button to create the account for <b style="color:' + C.ink + '">' + esc(studio) + '</b> (' + esc(email) + ') and log in.') +
      button(link, 'Create my account') +
      p('The link works once, for 60 minutes. If you didn\'t sign up, ignore this email: no account is made without the link.') +
      p('<b style="color:' + C.ink + '">Early beta:</b> Dioba Sync is brand new, so expect bugs. Check every amount yourself before you pay anyone, and reply to this email if something looks wrong.') + fallback(link),
    footer: 'You got this because someone signed up for Dioba Sync with this address.<br>' + dioFooter
  });
  return { subject, text, html };
}

// The first three things to do in a new account, as plain text and as a numbered list
const STEPS = ['Add your revenue: type a month, import a store\'s sales report, or connect Steam.', 'Add the people you pay and their deal.', 'Check a month and send everyone their statement.'];
const stepsText = 'Getting started:\n' + STEPS.map((s, i) => (i + 1) + '. ' + s).join('\n');
const stepsHtml = '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px">' + STEPS.map((s, i) =>
  '<tr><td valign="top" style="padding:0 12px 10px 0"><div style="width:24px;height:24px;border-radius:12px;background:' + C.tint + ';color:' + C.primary + ';font:700 13px/24px ' + FONT + ';text-align:center">' + (i + 1) + '</div></td>' +
  '<td style="padding:2px 0 10px;font:15px/1.5 ' + FONT + ';color:' + C.soft + '">' + esc(s) + '</td></tr>').join('') + '</table>';

/** The welcome after someone signs up and their account is created (they're already logged in; no link token). */
function welcome({ email, studio }) {
  const subject = 'Welcome to Dioba Sync: your account is ready';
  const open = BASE + '/studio/', login = BASE + '/studio/login';
  const text = 'Welcome to Dioba Sync\n\nThe account for ' + studio + ' (' + email + ') is ready. Open it any time at:\n' + open +
    '\n\nThere\'s no password: to log in on another device, go to ' + login + ' and we\'ll email you a link.\n\n' + stepsText +
    '\n\nDioba Sync is in an early beta: expect bugs, and check every amount yourself before you pay anyone. Questions or something broken? Reply to this email.\n\nDioba · dioba.app';
  const html = frame({
    title: subject, preheader: 'The account for ' + studio + ' is ready. Here\'s how to get started.',
    body: h1('Welcome to Dioba Sync') +
      p('The account for <b style="color:' + C.ink + '">' + esc(studio) + '</b> (' + esc(email) + ') is ready.') +
      button(open, 'Open Dioba Sync') + stepsHtml +
      p('There\'s no password: to log in on another device, go to <a href="' + login + '" style="color:' + C.primary + '">dioba.app/studio/login</a> and we\'ll email you a link.') +
      p('<b style="color:' + C.ink + '">Early beta:</b> Dioba Sync is brand new, so expect bugs. Check every amount yourself before you pay anyone, and reply to this email if something looks wrong.'),
    footer: 'You got this because you created a Dioba Sync account with this address.<br>' + dioFooter
  });
  return { subject, text, html };
}

/** The beta invite an admin sends when adding an account. */
function invite({ studio, link, hours }) {
  const subject = 'You\'re in: your Dioba Sync beta account';
  const days = Math.round(hours / 24);
  const valid = days >= 2 ? days + ' days' : hours + ' hours';
  const text = 'Welcome to the Dioba Sync beta\n\nThere\'s an account for ' + studio.name + ' (' + studio.email + '). Open this link to log in:\n' + link +
    '\n\nThe link works once, for ' + valid + '. After that, log in any time at https://dioba.app/studio/login with this email; there\'s no password.\n\n' +
    stepsText +
    '\n\nQuestions or something broken? Reply to this email.\n\nDioba · dioba.app';
  const list = stepsHtml;
  const html = frame({
    title: subject, preheader: 'There\'s a Dioba Sync account for ' + studio.name + '. Log in with one click.',
    body: h1('Welcome to the Dioba Sync beta') +
      p('There\'s an account for <b style="color:' + C.ink + '">' + esc(studio.name) + '</b>. Press the button to log in as ' + esc(studio.email) + '.') +
      button(link, 'Open Dioba Sync') + list +
      p('The button works once, for ' + valid + '. After that, log in any time at <a href="' + BASE + '/studio/login" style="color:' + C.primary + '">dioba.app/studio/login</a> with this email; there\'s no password.') +
      p('Questions or something broken? Just reply to this email.') + fallback(link),
    footer: 'You got this because Dioba made a beta account for this address. Not expecting it? Ignore this email and nothing happens.<br>' + dioFooter
  });
  return { subject, text, html };
}

/** An invite from a studio's owner to log in as an editor or a viewer. */
function memberInvite({ studio, by, role, link, hours }) {
  const subject = by + ' invited you to ' + studio.name + ' on Dioba Sync';
  const days = Math.round(hours / 24);
  const valid = days >= 2 ? days + ' days' : hours + ' hours';
  const can = role === 'viewer' ? 'see its games, revenue, teams, payouts and statements (as a viewer, you can\'t change anything)'
    : 'see and change its revenue, teams, deals and statements (as an editor)';
  const text = by + ' invited you to ' + studio.name + ' on Dioba Sync, where you can ' + can + '.\n\nOpen this link to log in:\n' + link +
    '\n\nThe link works once, for ' + valid + '. After that, log in any time at https://dioba.app/studio/login with this email; there\'s no password.\n\n' +
    'Not expecting this? Ignore it, or reply to reach ' + by + '.\n\nDioba · dioba.app';
  const html = frame({
    title: subject, preheader: by + ' invited you to ' + studio.name + '. Log in with one click.',
    body: h1('You\'re invited to ' + esc(studio.name)) +
      p(esc(by) + ' invited you to <b style="color:' + C.ink + '">' + esc(studio.name) + '</b> on Dioba Sync, where you can ' + esc(can) + '.') +
      button(link, 'Open ' + studio.name) +
      p('The button works once, for ' + valid + '. After that, log in any time at <a href="' + BASE + '/studio/login" style="color:' + C.primary + '">dioba.app/studio/login</a> with this email; there\'s no password.') +
      p('Not expecting this? Ignore it, or reply to reach ' + esc(by) + '.') + fallback(link),
    footer: 'You got this because ' + esc(by) + ' invited this address to their studio on Dioba Sync.<br>' + dioFooter
  });
  return { subject, text, html };
}

/** A collaborator's statement email. s is the statement as sent (amounts in whole cents). */
function statement({ studio, member, game, month, s, link, changed }) {
  const cur = s.currency, label = game + ', ' + monthName(month), total = money(s.total, cur);
  const subject = studio.name + ': your statement for ' + label;
  const lines = [
    ['Revenue the studio received', money(s.revenue, cur)],
    s.recouped ? ['Recouped first', money(s.recouped, cur)] : null,
    ['Your share: ' + pct(s.sharePct) + ' of ' + (s.starts === 'after' ? 'revenue after recoupment' : 'all revenue received'), money(s.share, cur)],
    s.flat ? ['Flat pay', money(s.flat, cur)] : null,
    ['Paid to you so far, this month included', money(s.paidSoFar, cur)],
    s.cap != null ? ['Left before your cap of ' + money(s.cap, cur), money(s.capLeft || 0, cur)] : null
  ].filter(Boolean);
  const text = 'Hi ' + member.name + ',\n\n' + studio.name + ' sent your revenue-share statement for ' + label + ': ' + total + '.' +
    (changed ? ' This replaces the statement sent earlier for that month.' : '') + '\n\n' +
    lines.map((l) => l[0] + ': ' + l[1]).join('\n') +
    '\n\nSee it, and all your statements, here:\n' + link +
    '\n\nThe link is private to you. Questions about the numbers? Reply to this email to reach ' + studio.name + '.\n\nSent by ' + studio.name + ' with Dioba (dioba.app)\n' + ownSplitText;
  const rows = lines.map((l) => '<tr><td style="padding:9px 0;border-bottom:1px solid ' + C.rule + ';font:14px/1.45 ' + FONT + ';color:' + C.soft + '">' + esc(l[0]) + '</td>' +
    '<td align="right" style="padding:9px 0 9px 16px;border-bottom:1px solid ' + C.rule + ';font:600 14px/1.45 ' + FONT + ';color:' + C.ink + ';white-space:nowrap">' + esc(l[1]) + '</td></tr>').join('');
  const html = frame({
    title: subject, preheader: total + ' from ' + studio.name + ' for ' + label + '.',
    body: p('Hi ' + esc(member.name) + ',', 'color:' + C.ink) +
      p(esc(studio.name) + ' sent your revenue-share statement for <b style="color:' + C.ink + '">' + esc(label) + '</b>.' +
        (changed ? ' This replaces the statement sent earlier for that month.' : '')) +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + C.tint + ';border-radius:10px;margin:4px 0 20px"><tr><td style="padding:18px 20px">' +
      '<div style="font:13px/1.4 ' + FONT + ';color:' + C.soft + '">Your total for ' + esc(monthName(month)) + '</div>' +
      '<div style="font:700 30px/1.25 ' + FONT + ';color:' + C.ink + ';margin-top:4px">' + esc(total) + '</div></td></tr></table>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 24px">' + rows + '</table>' +
      button(link, 'See your statements') +
      p('The link is private to you, so please don\'t forward this email. Questions about the numbers? Reply to this email to reach ' + esc(studio.name) + '.') + fallback(link),
    footer: 'Sent by ' + esc(studio.name) + ' with Dioba. Statements are the studio\'s record of what it owes you, not financial advice.<br>' + ownSplit + '<br>' + dioFooter
  });
  return { subject, text, html };
}

/** "Your statement is paid": sent when the studio marks a statement paid (with "Tell them" ticked). */
function paid({ studio, member, game, month, total, currency, date, method, link }) {
  const label = game + ', ' + monthName(month), amount = money(total, currency);
  const subject = studio.name + ' paid your statement for ' + label;
  const how = date + (method ? ' (' + method + ')' : '');
  const text = 'Hi ' + member.name + ',\n\n' + studio.name + ' marked your revenue-share statement for ' + label + ' as paid: ' + amount + ', on ' + how + '.\n\n' +
    'All your statements, with a yearly summary:\n' + link + '\n\nThe link is private to you. Didn\'t receive the money? Reply to this email to reach ' + studio.name + '.\n\nSent by ' + studio.name + ' with Dioba (dioba.app)\n' + ownSplitText;
  const html = frame({
    title: subject, preheader: amount + ' for ' + label + ', paid ' + date + '.',
    body: p('Hi ' + esc(member.name) + ',', 'color:' + C.ink) +
      p(esc(studio.name) + ' marked your statement for <b style="color:' + C.ink + '">' + esc(label) + '</b> as paid.') +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + C.tint + ';border-radius:10px;margin:4px 0 20px"><tr><td style="padding:18px 20px">' +
      '<div style="font:13px/1.4 ' + FONT + ';color:' + C.soft + '">Paid on ' + esc(how) + '</div>' +
      '<div style="font:700 30px/1.25 ' + FONT + ';color:' + C.ink + ';margin-top:4px">' + esc(amount) + '</div></td></tr></table>' +
      button(link, 'See your statements') +
      p('Didn\'t receive the money? Reply to this email to reach ' + esc(studio.name) + '.') + fallback(link),
    footer: 'Sent by ' + esc(studio.name) + ' with Dioba.<br>' + ownSplit + '<br>' + dioFooter
  });
  return { subject, text, html };
}

module.exports = { login, signup, welcome, invite, memberInvite, statement, paid, frame };
