// All paths use the same 24-unit grid. Text labels stay on the buttons.
const paths = {
  back: 'M20 12H4m7-7-7 7 7 7',
  forward: 'M4 12h16m-7-7 7 7-7 7',
  left:'M15 5l-7 7 7 7', right:'M9 5l7 7-7 7',
  next: 'M20 5v8H4m6-6-6 6 6 6',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  speed: 'M6 4l6 6 6-6M6 13l6 6 6-6',
  pause: 'M8 5v14M16 5v14',
  moon: 'M20.8 14.2A9 9 0 0 1 9.8 3.2a9 9 0 1 0 11 11Z',
  sun:'M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4',
  focus: 'M3 9V5h4m10 0h4v4M3 15v4h4m10 0h4v-4M7 10h10M7 14h7',
  expand:'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  shrink:'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
  settings:'M9 5.2 10 2h4l1 3.2 1.8 1 3.1-.6 2 3.5-2.1 2.4v1.8l2.1 2.3-2 3.5-3.1-.7-1.8 1-1 2.6h-4l-1-2.6-1.8-1-3.1.7-2-3.5 2.1-2.3v-1.8L2.1 9.1l2-3.5 3.1.6ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z',
  plus:'M5 12h14M12 5v14', close:'M6 6l12 12M6 18 18 6',
  decrease:'M2 19 8 5l6 14m-9-5h6m5-2h6',
  increase:'M2 19 8 5l6 14m-9-5h6m5-2h6m-3-3v6',
  upload:'M4 15v5h16v-5M12 15V3m-5 5 5-5 5 5',
  download:'M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5',
  folder:'M2 7V5a1 1 0 0 1 1-1h6l3 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2ZM2 10h20',
  star:'m12 2.5 3 6.2 6.8 1-4.9 4.8 1.2 6.8-6.1-3.2-6.1 3.2 1.2-6.8-4.9-4.8 6.8-1Z',
  dots:'M5 12h.1m6.9 0h.1m6.9 0h.1',
  check:'m4 12 5 5L20 6',
  bookmark:'M6 3h12v18l-6-4-6 4Z',
  undo:'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3'
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  svg.setAttribute('class','icon icon-'+name);
  const path = document.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[name]);
  svg.append(path);
  return svg;
}

export function setIcon(button,name) {
  if (button.firstElementChild?.classList.contains('icon-'+name)) return;
  if (button.title && !button.hasAttribute('aria-label')) button.setAttribute('aria-label',button.title);
  button.replaceChildren(icon(name));
}

export function bindIcons() {
  const icons = {
    'jump-back':'back','jump-forward':'forward','search-next':'next',
    'font-down':'decrease','font-up':'increase','open-settings':'settings',
    'show-data':'folder','stats-prev':'left','stats-next':'right',
    'selection-close':'close','immersion':'focus','auto-scroll-toggle':'speed'
  };
  for (const [id,name] of Object.entries(icons)) setIcon(document.getElementById(id),name);
  for (const button of document.querySelectorAll('.modal-x')) {
    button.setAttribute('aria-label','Закрыть');
    setIcon(button,'close');
  }
  for (const [selector,name] of [
    ['#undo-delete span','undo'],['.search-box span','search'],['#export-backup span','upload'],['#import-backup span','download'],
    ['#add-book span','plus'],['#welcome-open span','forward'],['.selection-symbol','bookmark'],
    ['#settings-save span','forward'],['#bookmark-confirm span','forward']
  ]) setIcon(document.querySelector(selector),name);
  const fullscreen = () => setIcon(document.getElementById('fullscreen'),document.fullscreenElement ? 'shrink':'expand');
  fullscreen();
  document.addEventListener('fullscreenchange',fullscreen);
}
