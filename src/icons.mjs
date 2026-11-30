const shapes={
  play:'<path d="m8 5 11 7-11 7z"/>',
  code:'<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/>',
  folder:'<path d="M3 6h7l2 3h9v10H3z"/>',
  db:'<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 4 14 4 14 0V6M5 12c0 4 14 4 14 0"/>',
  lock:'<rect x="5" y="10" width="14" height="10" rx="1"/><path d="M8 10V7a4 4 0 118 0v3m-4 4v2"/>',
  wire:'<path d="M3 7h16m-4-4 4 4-4 4M21 17H5m4 4-4-4 4-4"/>',
  restart:'<path d="M3 12a9 9 0 1 1 3 6M3 6v6h6m3-4v4l2 2"/>',
  stop:'<path d="m9 3-6 6v6l6 6h6l6-6V9l-6-6zM12 7v6m0 3v1"/>',
  check:'<path d="m4 13 5 5L20 6"/>',
  left:'<path d="m15 6-6 6 6 6"/>',
  right:'<path d="m9 6 6 6-6 6"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M4 16v4h16v-4"/>',
};
export function icon(name){return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${shapes[name]||''}</svg>`;}
for(const node of document.querySelectorAll('[data-icon]')) node.innerHTML=icon(node.dataset.icon);
