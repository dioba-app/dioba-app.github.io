// Thanks page: shows the Google Sheet message when the form was the sheet one. Moved out of thanks.html for the CSP.
  if (/[?&]for=sheet\b/.test(location.search)) {
    document.getElementById('thanks-reserve').hidden = true;
    document.getElementById('thanks-sheet').hidden = false;
    document.title = 'Your Google Sheet | Dioba';
  }
