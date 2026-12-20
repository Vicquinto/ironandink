(function () {
  const sidebar  = document.getElementById('sidebar');
  const toggle   = document.getElementById('sidebarToggle');
  const menuBtn  = document.getElementById('mobileMenuBtn');
  const backdrop = document.getElementById('sidebarBackdrop');

  if (!sidebar || !toggle) return;

  // Narrow screens (must match the @media rule in styles.css): the menu starts
  // hidden and slides over the page from the top bar's Menu button. A menu
  // someone folded on a computer stays folded there; on a phone the folded
  // state is set aside so the menu always shows its words.
  const narrow = window.matchMedia('(max-width: 768px)');

  function applyFolded() {
    const folded = localStorage.getItem('sidebarCollapsed') === 'true';
    sidebar.classList.toggle('collapsed', folded && !narrow.matches);
  }

  function setOpen(open) {
    sidebar.classList.toggle('open', open);
    document.body.classList.toggle('menu-open', open);
    if (backdrop) backdrop.hidden = !open;
    if (menuBtn) menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  applyFolded();

  const onChange = function () {
    applyFolded();
    if (!narrow.matches) setOpen(false);
  };
  if (narrow.addEventListener) narrow.addEventListener('change', onChange);
  else if (narrow.addListener) narrow.addListener(onChange);

  toggle.addEventListener('click', function () {
    // On a phone the button inside the open menu closes it.
    if (narrow.matches) { setOpen(false); return; }
    sidebar.classList.toggle('collapsed');
    localStorage.setItem('sidebarCollapsed', sidebar.classList.contains('collapsed'));
  });

  if (menuBtn) {
    menuBtn.addEventListener('click', function () {
      setOpen(!sidebar.classList.contains('open'));
    });
  }
  if (backdrop) backdrop.addEventListener('click', function () { setOpen(false); });

  // Choosing an item closes the menu (a page that asks first, such as an
  // unsaved study, then shows its question over the page, not under the menu).
  sidebar.addEventListener('click', function (e) {
    if (narrow.matches && e.target.closest && e.target.closest('a')) setOpen(false);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && sidebar.classList.contains('open')) {
      setOpen(false);
      if (menuBtn) menuBtn.focus();
    }
  });

  // Coming back to a page from the browser's cache: start closed.
  window.addEventListener('pageshow', function () { setOpen(false); });
})();
