'use strict';
/*
 * Payouts and statements, per game. The numbers come from the same engine as the free calculator
 * (calculator/engine.js, copied next to this file on the server), run on the revenue the game brought in.
 *
 * A statement is a draft until the studio sends it: sending freezes the numbers as they were, emails the
 * person a private link, and from then on the studio can mark it paid. If the numbers change later
 * (a corrected Steam day, a new override, an import), the studio sees which sent statements differ and can send again.
 */
const { now } = require('./db');
const revenue = require('./revenue');
const team = require('./team');

let Engine;
try { Engine = require('./engine'); } catch (e) { Engine = require('../../calculator/engine'); }

const MONTH = revenue.MONTH;
const cents = (x) => Math.round(Number(x || 0) * 100);

/** Runs the engine on a game's revenue and team. */
function calc(db, game) {
  const settings = revenue.settings(db, game);
  const months = revenue.rows(db, game);
  const members = team.list(db, game.id);
  const result = Engine.compute({
    advance: settings.advance_cents / 100, recoupFlat: !!settings.recoup_flat,
    team: members.map((m) => ({ name: m.name, role: m.role, share: m.share_pct / 100, starts: m.starts,
      cap: m.cap_cents == null ? null : m.cap_cents / 100, flat: m.flat_cents == null ? null : m.flat_cents / 100, flatWhen: m.flat_when })),
    revenue: months.map((r) => r.receivedCents / 100)
  });
  return { game, settings, months, members, result };
}

/** One person's statement for one month, in whole cents. */
function statementFor(c, i, j) {
  const m = c.result.months[i], p = m.payouts[j], who = c.members[j];
  return {
    game: c.game.name, month: c.months[i].month, currency: c.settings.currency,
    name: who.name, role: who.role, sharePct: who.share_pct, starts: who.starts,
    revenue: cents(m.revenue), recouped: cents(m.recouped), leftToRecoup: cents(m.leftToRecoup),
    base: cents(p.base), share: cents(p.amount), flat: cents(p.flat), total: cents(p.total),
    upfront: i === 0 ? cents(c.result.upfront[j]) : 0,
    paidSoFar: cents(p.paidSoFar), cap: who.cap_cents, capLeft: p.capLeft == null ? null : cents(p.capLeft)
  };
}

/** Sent statements of a game's people, keyed "memberId|month". */
function sentFor(db, game, month) {
  const rows = db.prepare('SELECT s.* FROM statements s JOIN team_members m ON m.id = s.member_id WHERE m.game_id = ?' + (month ? ' AND s.month = ?' : ''))
    .all(...(month ? [game.id, month] : [game.id]));
  const out = {};
  for (const r of rows) out[r.member_id + '|' + r.month] = r;
  return out;
}

/** Everything the month page needs: each person's draft next to what was sent. */
function monthView(db, game, month) {
  if (!MONTH.test(String(month))) return null;
  const c = calc(db, game);
  const i = c.months.findIndex((r) => r.month === month);
  if (i < 0) return null;
  const sent = sentFor(db, game, month);
  const people = c.members.map((who, j) => {
    const st = statementFor(c, i, j);
    const s = sent[who.id + '|' + month] || null;
    return { member: who, statement: st, sent: s, changed: !!s && s.total_cents !== st.total };
  });
  return { calc: c, index: i, month, row: c.result.months[i], revenueRow: c.months[i], people };
}

/**
 * Sends the month's statements to everyone with an email whose statement wasn't sent yet or has changed.
 * Returns { sent, skipped (no email), failed, nothing (no share and nothing this month) }: lists of names.
 */
async function sendMonth(db, secret, game, month, { baseUrl, send, studio }) {
  const v = monthView(db, game, month);
  if (!v) throw new Error('There is no revenue for that month yet.');
  const out = { sent: [], skipped: [], failed: [], nothing: [] };
  for (const p of v.people) {
    if (p.sent && !p.changed) continue;
    // someone with no share and nothing this month (e.g. a one-time fee paid upfront) gets no email
    if (!p.sent && p.statement.total === 0 && !p.member.share_pct) { out.nothing.push(p.member.name); continue; }
    if (!p.member.email) { out.skipped.push(p.member.name); continue; }
    const token = team.linkToken(db, secret, p.member);
    const link = baseUrl + '/studio/s/' + token;
    const amount = money(p.statement.total, p.statement.currency);
    const label = game.name + ', ' + monthLabel(month);
    try {
      await send({
        to: p.member.email, replyTo: studio.email,
        subject: studio.name + ': your statement for ' + label,
        text: 'Hi ' + p.member.name + ',\n\n' + studio.name + ' sent your revenue-share statement for ' + label + ': ' + amount + '.' +
          (p.changed ? ' This replaces the statement sent earlier for that month.' : '') +
          '\n\nSee it, and all your statements, here:\n' + link + '\n\nThe link is private to you. Questions about the numbers? Reply to this email to reach ' + studio.name + '.\n\nSent with Dioba (dioba.app)',
        html: '<p>Hi ' + esc(p.member.name) + ',</p><p>' + esc(studio.name) + ' sent your revenue-share statement for ' + esc(label) + ': <b>' + esc(amount) + '</b>.' +
          (p.changed ? ' This replaces the statement sent earlier for that month.' : '') + '</p>' +
          '<p><a href="' + esc(link) + '">See your statements</a></p><p>The link is private to you. Questions about the numbers? Reply to this email to reach ' + esc(studio.name) + '.</p>' +
          '<p style="color:#5A6477;font-size:13px">Sent with Dioba (dioba.app)</p>'
      });
    } catch (e) { out.failed.push(p.member.name); continue; }
    db.prepare(`INSERT INTO statements (member_id, studio_id, month, total_cents, detail, sent_at, sent_to) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT(member_id, month) DO UPDATE SET total_cents = excluded.total_cents, detail = excluded.detail, sent_at = excluded.sent_at, sent_to = excluded.sent_to`)
      .run(p.member.id, game.studio_id, month, p.statement.total, JSON.stringify(p.statement), now(), p.member.email);
    out.sent.push(p.member.name + ' (' + amount + (p.changed ? ', corrected' : '') + ')');
  }
  return out;
}

/** Marks a sent statement paid (or not paid, with undo). The person must be on this game's team. */
function markPaid(db, game, memberId, month, f) {
  const member = db.prepare('SELECT * FROM team_members WHERE id = ? AND game_id = ? AND studio_id = ?').get(Number(memberId), game.id, game.studio_id);
  const st = member && db.prepare('SELECT 1 FROM statements WHERE member_id = ? AND month = ?').get(member.id, month);
  if (!st) throw new Error('Send the statement before marking it paid.');
  if (f.undo) {
    db.prepare('UPDATE statements SET paid_at = NULL, paid_method = NULL WHERE member_id = ? AND month = ?').run(member.id, month);
    return { member, text: 'not paid' };
  }
  const date = String(f.paid_at || '').trim() || new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) throw new Error('The date must look like 2026-09-05.');
  const method = String(f.method || '').trim().slice(0, 60);
  db.prepare('UPDATE statements SET paid_at = ?, paid_method = ? WHERE member_id = ? AND month = ?').run(date, method, member.id, month);
  return { member, text: 'paid ' + date + (method ? ' by ' + method : '') };
}

/** A collaborator's own sent statements, newest first. */
function collaboratorView(db, member) {
  const studio = db.prepare('SELECT name, email FROM studios WHERE id = ?').get(member.studio_id);
  const game = db.prepare('SELECT name FROM games WHERE id = ?').get(member.game_id);
  const rows = db.prepare('SELECT * FROM statements WHERE member_id = ? ORDER BY month DESC').all(member.id)
    .map((r) => Object.assign({}, r, { detail: JSON.parse(r.detail) }));
  return { studio, game, member, statements: rows };
}

// Small formatting helpers shared with the emails
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const money = (c, cur) => (c < 0 ? '-' : '') + cur + (Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = (ym) => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+ym.slice(5, 7) - 1] + ' ' + ym.slice(0, 4);

module.exports = { calc, statementFor, sentFor, monthView, sendMonth, markPaid, collaboratorView, monthLabel, MONTH };
