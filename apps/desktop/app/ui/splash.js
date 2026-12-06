// OpenPaper.exe calls showError() when the server can't start; "Try again" reloads this page, which starts it again.
window.showError = (message) => {
  document.body.classList.add('failed');
  document.querySelector('.message').textContent = message;
  document.querySelector('.error').hidden = false;
};
document.getElementById('retry').addEventListener('click', () => location.reload());

// The title bar's buttons. Closing hides the window to the tray, like the editor's.
const windowCommand = (command) => window.__TAURI_INTERNALS__?.invoke(`plugin:window|${command}`);
for (const [id, command] of [
  ['minimize', 'minimize'],
  ['maximize', 'toggle_maximize'],
  ['close', 'close'],
]) {
  const button = document.getElementById(id);
  // Clicking a window button shouldn't take the focus.
  button.addEventListener('mousedown', (e) => e.preventDefault());
  button.addEventListener('click', () => windowCommand(command));
}
// Restore instead of Maximize while the window fills the screen.
const maximize = document.getElementById('maximize');
const showMaximized = () => {
  const maximized = window.outerWidth >= screen.availWidth && window.outerHeight >= screen.availHeight;
  maximize.textContent = maximized ? '\uE923' : '\uE922';
  maximize.title = maximize.ariaLabel = maximized ? 'Restore' : 'Maximize';
};
window.addEventListener('resize', showMaximized);
showMaximized();
window.addEventListener('blur', () => document.body.classList.add('inactive'));
window.addEventListener('focus', () => document.body.classList.remove('inactive'));
