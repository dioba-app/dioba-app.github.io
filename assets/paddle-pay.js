// Dioba Sync's pay page (/studio/billing/pay): Paddle.js opens the checkout for the transaction in the address
// (?_ptxn=...) by itself. A file, not inline code: the page's CSP allows no inline scripts.
(function () {
  var el = document.getElementById('paddle');
  var again = document.getElementById('paddleOpen');
  if (!el || !window.Paddle) { if (again) again.disabled = true; return; }
  if (el.getAttribute('data-env') === 'sandbox') window.Paddle.Environment.set('sandbox');
  var success = el.getAttribute('data-success');
  window.Paddle.Initialize({
    token: el.getAttribute('data-token'),
    checkout: { settings: { displayMode: 'overlay', successUrl: success } },
    eventCallback: function (e) { if (e && e.name === 'checkout.completed') window.location.href = success; }
  });
  var txn = new URLSearchParams(window.location.search).get('_ptxn');
  if (again) {
    again.addEventListener('click', function () { if (txn) window.Paddle.Checkout.open({ transactionId: txn, settings: { successUrl: success } }); });
  }
})();
