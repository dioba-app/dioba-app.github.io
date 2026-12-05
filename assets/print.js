// "Print or save as PDF" buttons on Dioba Sync statement pages. A file, not inline code: the pages' CSP allows no
// inline scripts. The pages' print styles keep only the statement itself.
document.querySelectorAll('[data-print]').forEach(function (b) {
  b.addEventListener('click', function () { window.print(); });
});
