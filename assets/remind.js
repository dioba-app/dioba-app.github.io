/* Monthly payout reminder on the calculator: a Google Calendar link and an .ics file for any other calendar.
 * Built in the browser; nothing is sent to Dioba. A file, not inline code: the site's CSP allows no inline scripts. */
(function () {
  'use strict';
  var g = document.getElementById('remindGoogle'), ics = document.getElementById('remindIcs');
  if (!g || !ics) return;
  var TITLE = 'Rev-share payouts: send everyone their statement';
  var URL = 'https://dioba.app/calculator/';
  var DETAILS = 'Add last month\'s revenue and make each person\'s statement: ' + URL;

  function ymd(d) { return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); }
  var now = new Date(), first = new Date(now.getFullYear(), now.getMonth() + 1, 1), next = new Date(first.getFullYear(), first.getMonth(), 2);

  g.href = 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
    '&text=' + encodeURIComponent(TITLE) +
    '&dates=' + ymd(first) + '/' + ymd(next) +
    '&recur=' + encodeURIComponent('RRULE:FREQ=MONTHLY;BYMONTHDAY=1') +
    '&details=' + encodeURIComponent(DETAILS);

  ics.addEventListener('click', function () {
    var stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Dioba//Payout reminder//EN', 'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT', 'UID:payout-reminder-' + stamp + '@dioba.app', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + ymd(first), 'DTEND;VALUE=DATE:' + ymd(next), 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1',
      'SUMMARY:' + TITLE, 'DESCRIPTION:' + DETAILS.replace(/,/g, '\\,').replace(/;/g, '\\;'), 'URL:' + URL,
      'BEGIN:VALARM', 'TRIGGER:PT9H', 'ACTION:DISPLAY', 'DESCRIPTION:' + TITLE, 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR'];
    var blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
    var a = document.createElement('a');
    a.href = window.URL.createObjectURL(blob);
    a.download = 'dioba-payout-reminder.ics';
    document.body.appendChild(a); a.click();
    setTimeout(function () { window.URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  });
})();
